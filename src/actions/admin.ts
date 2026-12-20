"use server";

import { auth } from "@/auth";
import { db } from "@/lib/db";
import {
  users,
  userLevels,
  vipMemberships,
  kycDocuments,
  posts,
  mediaAssets,
  settings,
  paymentMethods,
  auditLog,
  agencies,
} from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import {
  sendAccountApprovedEmail,
  sendAccountRejectedEmail,
  sendPayoutApprovedEmail,
  formatPaymentMethodLabel,
} from "@/lib/email";
import {
  confirmTopup,
  rejectTopup,
  processPayout,
  rejectPayout,
  roundKoin,
} from "@/lib/ledger";

/**
 * Middleware interno para verificar privilegios activos de SUPER_ADMIN directamente contra Turso DB.
 */
async function requireSuperAdmin() {
  const session = await auth();
  if (!session?.user || session.user.role !== "SUPER_ADMIN") {
    throw new Error("Acceso denegado: Se requieren permisos de SUPER_ADMIN.");
  }
  const dbAdmin = await db.query.users.findFirst({
    where: eq(users.id, session.user.id),
  });
  if (!dbAdmin || dbAdmin.role !== "SUPER_ADMIN" || dbAdmin.status !== "ACTIVE") {
    throw new Error("Acceso denegado: Tu cuenta administrativa no está activa.");
  }
  return dbAdmin;
}

/**
 * Confirmar recarga USDT de forma atómica (Acredita saldo KOIN y recalcula nivel 0 a 100)
 */
export async function confirmTopupAction(txId: string) {
  const admin = await requireSuperAdmin();

  const result = await confirmTopup({
    txId,
    adminId: admin.id,
  });

  if ("error" in result) {
    return { error: result.error };
  }

  revalidatePath("/admin/recargas");
  revalidatePath("/admin/usuarios");
  revalidatePath("/cuenta");
  return { success: true };
}

/**
 * Rechazar recarga USDT de forma atómica (solo PENDING -> REJECTED)
 */
export async function rejectTopupAction(txId: string, notes: string) {
  const admin = await requireSuperAdmin();

  const result = await rejectTopup({
    txId,
    adminId: admin.id,
    notes,
  });

  if ("error" in result) {
    return { error: result.error };
  }

  revalidatePath("/admin/recargas");
  revalidatePath("/cuenta");
  return { success: true };
}

/**
 * CRUD Usuarios: Actualizar rol, estado, nivel manual, permiso de descarga VIP
 * y VALIDACIÓN DIRECTA DE IDENTIDAD Y MAYORÍA DE EDAD (KYC) para SUPER_ADMIN
 */
export async function updateAdminUserAction(formData: FormData): Promise<{ success?: boolean; error?: string }> {
  try {
    const admin = await requireSuperAdmin();

    const userId = formData.get("userId") as string;
    const role = formData.get("role") as "SUPER_ADMIN" | "CREATOR" | "CONSUMER" | "AGENCY";
    const status = formData.get("status") as "PENDING" | "ACTIVE" | "SUSPENDED";
    const level = parseInt(formData.get("level") as string) || 0;
    const allowDownload = formData.get("allowDownload") === "1" ? 1 : 0;
    const vipMembershipId = (formData.get("vipMembershipId") as string) || null;
    const suspensionReason = (formData.get("suspensionReason") as string) || null;
    const kycStatus = (formData.get("kycStatus") as "NONE" | "PENDING" | "APPROVED" | "REJECTED") || null;
    const birthDate = (formData.get("birthDate") as string)?.trim() || null;
    const country = (formData.get("country") as string)?.trim().toUpperCase() || null;
    const gender = (formData.get("gender") as string)?.trim().toUpperCase() || null;

    const now = new Date().toISOString();

    const prevUser = await db.query.users.findFirst({
      where: eq(users.id, userId),
    });
    if (!prevUser) {
      return { error: "Usuario no encontrado." };
    }

    const finalStatus = kycStatus === "APPROVED" && status === "PENDING" ? "ACTIVE" : status;
    const updatePayload: any = {
      role,
      status: finalStatus,
      level: Math.min(100, Math.max(0, level)),
      allowDownload,
      vipMembershipId,
      suspensionReason: status === "SUSPENDED" ? suspensionReason : null,
      updatedAt: now,
    };

    if (kycStatus) {
      updatePayload.kycStatus = kycStatus;
    }
    if (birthDate !== undefined) {
      updatePayload.birthDate = birthDate;
    }
    if (country) {
      updatePayload.country = country;
    }
    if (gender && ["MUJER", "HOMBRE", "PAREJA", "TRANSGENERO", "TRANSEXUAL", "OTRO"].includes(gender)) {
      updatePayload.gender = gender === "TRANSEXUAL" ? "TRANSGENERO" : gender;
    }

    await db
      .update(users)
      .set(updatePayload)
      .where(eq(users.id, userId));

    if (role === "AGENCY") {
      const existingAgency = await db.query.agencies.findFirst({
        where: eq(agencies.ownerUserId, userId),
      });
      if (!existingAgency) {
        const agencyName = prevUser.username ? `Agencia ${prevUser.username}` : "Nueva Agencia";
        await db.insert(agencies).values({
          id: crypto.randomUUID(),
          ownerUserId: userId,
          name: agencyName,
          description: `Agencia oficial de talentos administrada por @${prevUser.username || "agencia"}.`,
          badgeText: prevUser.username ? `${prevUser.username.toUpperCase()} VIP` : "AGENCIA VIP",
          badgeColor: "from-indigo-500 via-purple-500 to-rose-500",
          showBadge: 1,
          commissionPct: 10.0,
          status: "ACTIVE",
          createdAt: now,
        });
      }
    }

    if (kycStatus === "APPROVED") {
      const existingDocs = await db.query.kycDocuments.findMany({
        where: eq(kycDocuments.userId, userId),
      });

      if (existingDocs.length > 0) {
        await db
          .update(kycDocuments)
          .set({
            status: "APPROVED",
            ageVerified: 1,
            reviewerId: admin.id,
            reviewedAt: now,
            extractedBirthDate: birthDate || undefined,
          })
          .where(eq(kycDocuments.userId, userId));
      } else {
        await db.insert(kycDocuments).values({
          id: crypto.randomUUID(),
          userId,
          documentType: "CEDULA_VE",
          frontKey: "admin_direct_verification",
          backKey: "admin_direct_verification",
          selfieKey: "admin_direct_verification",
          extractedCedula: "VALIDADO_DIRECTO_SUPER_ADMIN",
          extractedBirthDate: birthDate,
          ageVerified: 1,
          status: "APPROVED",
          reviewerId: admin.id,
          reviewedAt: now,
          createdAt: now,
        });
      }

      await db.insert(auditLog).values({
        id: crypto.randomUUID(),
        actorId: admin.id,
        action: "SUPER_ADMIN_DIRECT_KYC_APPROVAL",
        entity: "users",
        entityId: userId,
        meta: JSON.stringify({
          role,
          kycStatus: "APPROVED",
          birthDate,
          validatedDirectlyInUserEditor: true,
        }),
        ipAddress: "127.0.0.1",
        createdAt: now,
      });
    } else if (kycStatus === "REJECTED") {
      await db
        .update(kycDocuments)
        .set({
          status: "REJECTED",
          rejectionReason: "Rechazado directamente por SUPER_ADMIN en edición de usuario",
          reviewerId: admin.id,
          reviewedAt: now,
        })
        .where(eq(kycDocuments.userId, userId));
    }

    const kycBecameApproved = kycStatus === "APPROVED" && prevUser.kycStatus !== "APPROVED";
    const accountBecameActive = finalStatus === "ACTIVE" && prevUser.status !== "ACTIVE";
    const kycBecameRejected = kycStatus === "REJECTED" && prevUser.kycStatus !== "REJECTED";

    if (prevUser.email && (kycBecameApproved || accountBecameActive)) {
      await sendAccountApprovedEmail({
        to: prevUser.email,
        username: prevUser.username,
        role,
        detail: kycBecameApproved
          ? "Tu validación de identidad y mayoría de edad (+18) fue aprobada por el administrador y tu cuenta ya está activa."
          : "Tu acceso a la plataforma KONTENIDO ha sido aprobado y activado por el administrador.",
      }).catch((err) => console.error("Aviso correo aprobación en editor admin:", err));
    } else if (prevUser.email && kycBecameRejected) {
      await sendAccountRejectedEmail({
        to: prevUser.email,
        username: prevUser.username,
        reason: "Rechazado por el administrador. Por favor vuelve a subir tu documentación.",
      }).catch((err) => console.error("Aviso correo rechazo en editor admin:", err));
    }

    revalidatePath("/admin/usuarios");
    revalidatePath("/admin/kyc");
    revalidatePath("/panel");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "Error al actualizar usuario." };
  }
}

/**
 * Validación y aprobación directa de Identidad y Mayoría de Edad (1-click) desde SUPER_ADMIN
 */
export async function directValidateKycAction(
  userId: string,
  kycStatus: "APPROVED" | "REJECTED",
  birthDate?: string
): Promise<{ success?: boolean; error?: string }> {
  try {
    const admin = await requireSuperAdmin();
    const now = new Date().toISOString();

    const targetUser = await db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    await db
      .update(users)
      .set({
        kycStatus,
        status: kycStatus === "APPROVED" ? "ACTIVE" : undefined,
        birthDate: birthDate || undefined,
        updatedAt: now,
      })
      .where(eq(users.id, userId));

    if (kycStatus === "APPROVED") {
      const existingDocs = await db.query.kycDocuments.findMany({
        where: eq(kycDocuments.userId, userId),
      });

      if (existingDocs.length > 0) {
        await db
          .update(kycDocuments)
          .set({
            status: "APPROVED",
            ageVerified: 1,
            reviewerId: admin.id,
            reviewedAt: now,
            extractedBirthDate: birthDate || undefined,
          })
          .where(eq(kycDocuments.userId, userId));
      } else {
        await db.insert(kycDocuments).values({
          id: crypto.randomUUID(),
          userId,
          documentType: "CEDULA_VE",
          frontKey: "admin_direct_verification",
          backKey: "admin_direct_verification",
          selfieKey: "admin_direct_verification",
          extractedCedula: "VALIDADO_DIRECTO_SUPER_ADMIN",
          extractedBirthDate: birthDate,
          ageVerified: 1,
          status: "APPROVED",
          reviewerId: admin.id,
          reviewedAt: now,
          createdAt: now,
        });
      }

      await db.insert(auditLog).values({
        id: crypto.randomUUID(),
        actorId: admin.id,
        action: "SUPER_ADMIN_DIRECT_KYC_APPROVAL",
        entity: "users",
        entityId: userId,
        meta: JSON.stringify({ kycStatus: "APPROVED", birthDate }),
        ipAddress: "127.0.0.1",
        createdAt: now,
      });
    } else {
      await db
        .update(kycDocuments)
        .set({
          status: "REJECTED",
          rejectionReason: "Rechazado directamente por SUPER_ADMIN",
          reviewerId: admin.id,
          reviewedAt: now,
        })
        .where(eq(kycDocuments.userId, userId));
    }

    if (targetUser?.email) {
      if (kycStatus === "APPROVED") {
        await sendAccountApprovedEmail({
          to: targetUser.email,
          username: targetUser.username,
          role: targetUser.role,
          detail:
            "Tu validación de identidad y mayoría de edad (+18) fue aprobada directamente por el administrador.",
        }).catch((err) => console.error("Aviso correo validación directa:", err));
      } else {
        await sendAccountRejectedEmail({
          to: targetUser.email,
          username: targetUser.username,
          reason: "Rechazado directamente por el administrador. Por favor vuelve a enviar tus fotos.",
        }).catch((err) => console.error("Aviso correo rechazo directo:", err));
      }
    }

    revalidatePath("/admin/usuarios");
    revalidatePath("/admin/kyc");
    revalidatePath("/panel");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "Error al validar KYC directamente." };
  }
}

/**
 * Suspender o reactivar usuario de forma inmediata
 */
export async function toggleUserSuspensionAction(userId: string, reason?: string) {
  const admin = await requireSuperAdmin();

  const target = await db.query.users.findFirst({
    where: eq(users.id, userId),
  });

  if (!target) return { error: "Usuario no encontrado" };

  const isCurrentlySuspended = target.status === "SUSPENDED";
  const newStatus = isCurrentlySuspended ? "ACTIVE" : "SUSPENDED";
  const suspensionReason = isCurrentlySuspended ? null : (reason || "Suspensión administrativa");
  const now = new Date().toISOString();

  await db
    .update(users)
    .set({
      status: newStatus,
      suspensionReason,
      updatedAt: now,
    })
    .where(eq(users.id, userId));

  await db.insert(auditLog).values({
    id: crypto.randomUUID(),
    actorId: admin.id,
    action: newStatus === "SUSPENDED" ? "USER_SUSPENDED" : "USER_REACTIVATED",
    entity: "users",
    entityId: userId,
    meta: JSON.stringify({ newStatus, reason: suspensionReason }),
    ipAddress: "127.0.0.1",
    createdAt: now,
  });

  if (newStatus === "ACTIVE" && target.email) {
    await sendAccountApprovedEmail({
      to: target.email,
      username: target.username,
      role: target.role,
      detail: "Tu cuenta en KONTENIDO ha sido reactivada y ya tienes acceso completo nuevamente.",
    }).catch((err) => console.error("Aviso correo reactivación cuenta:", err));
  }

  revalidatePath("/admin/usuarios");
  return { success: true, newStatus };
}

/**
 * CRUD Niveles de Inversión: Editar rango de inversión, títulos, marco y permiso de descarga
 */
export async function saveUserLevelConfigAction(formData: FormData): Promise<{ success?: boolean; error?: string }> {
  try {
    await requireSuperAdmin();

    const levelNumber = parseInt(formData.get("levelNumber") as string);
    const minSpentUsd = parseFloat(formData.get("minSpentUsd") as string);
    const maxSpentUsd = parseFloat(formData.get("maxSpentUsd") as string);
    const title = (formData.get("title") as string)?.trim();
    const badgeFrame = (formData.get("badgeFrame") as string)?.trim() || "default";
    const badgeColor = (formData.get("badgeColor") as string)?.trim() || "#3b82f6";
    const canDownload = formData.get("canDownload") === "1" ? 1 : 0;

    const now = new Date().toISOString();

    await db
      .insert(userLevels)
      .values({
        levelNumber,
        minSpentUsd,
        maxSpentUsd,
        title,
        badgeFrame,
        badgeColor,
        canDownload,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: userLevels.levelNumber,
        set: {
          minSpentUsd,
          maxSpentUsd,
          title,
          badgeFrame,
          badgeColor,
          canDownload,
        },
      });

    revalidatePath("/admin/niveles");
    revalidatePath("/cuenta");
    revalidatePath("/", "layout");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "Error al guardar nivel." };
  }
}

/**
 * CRUD Membresías VIP: Crear o actualizar membresías con frases cortas (Ultra, Pro, etc.)
 */
export async function saveVipMembershipAction(formData: FormData): Promise<{ success?: boolean; error?: string }> {
  try {
    await requireSuperAdmin();

    const id = (formData.get("id") as string) || crypto.randomUUID();
    const name = (formData.get("name") as string)?.trim();
    const slug = (formData.get("slug") as string)?.trim().toLowerCase();
    const badgeText = (formData.get("badgeText") as string)?.trim().toUpperCase();
    const badgeColor = (formData.get("badgeColor") as string)?.trim() || "from-amber-400 to-amber-600";
    const parsedPrice = parseFloat(formData.get("priceKoin") as string);
    const parsedDuration = parseInt(formData.get("durationDays") as string, 10) || 30;
    const allowDownload = formData.get("allowDownload") === "1" ? 1 : 0;
    const description = (formData.get("description") as string)?.trim();
    const isActive = formData.get("isActive") === "1" ? 1 : 0;

    if (!name || !slug || !badgeText) {
      return { error: "Nombre, slug y texto de badge son obligatorios." };
    }
    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0 || parsedPrice > 1_000_000) {
      return { error: "El precio en KOIN debe ser mayor a 0." };
    }
    const priceKoin = roundKoin(parsedPrice);
    const durationDays = Math.max(1, Math.min(3650, parsedDuration));

    const now = new Date().toISOString();

    await db
      .insert(vipMemberships)
      .values({
        id,
        name,
        slug,
        badgeText,
        badgeColor,
        priceKoin,
        durationDays,
        allowDownload,
        description,
        isActive,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: vipMemberships.id,
        set: {
          name,
          slug,
          badgeText,
          badgeColor,
          priceKoin,
          durationDays,
          allowDownload,
          description,
          isActive,
        },
      });

    revalidatePath("/admin/membresias");
    revalidatePath("/cuenta");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "Error al guardar membresía." };
  }
}

/**
 * CRUD Membresías VIP: Eliminar membresía
 */
export async function deleteVipMembershipAction(membershipId: string) {
  await requireSuperAdmin();

  await db.delete(vipMemberships).where(eq(vipMemberships.id, membershipId));
  revalidatePath("/admin/membresias");
  revalidatePath("/cuenta");
  return { success: true };
}

/**
 * Revisión y Aprobación de KYC de Creadoras
 */
export async function reviewKycAction(kycDocId: string, status: "APPROVED" | "REJECTED", reason?: string) {
  const admin = await requireSuperAdmin();
  const now = new Date().toISOString();

  const doc = await db.query.kycDocuments.findFirst({
    where: eq(kycDocuments.id, kycDocId),
  });

  if (!doc) return { error: "Documento KYC no encontrado." };

  await db
    .update(kycDocuments)
    .set({
      status,
      verificationMode: "MANUAL",
      rejectionReason: status === "REJECTED" ? reason : null,
      reviewerId: admin.id,
      reviewedAt: now,
    })
    .where(eq(kycDocuments.id, kycDocId));

  const targetUser = await db.query.users.findFirst({
    where: eq(users.id, doc.userId),
  });

  if (status === "APPROVED") {
    await db
      .update(users)
      .set({
        kycStatus: "APPROVED",
        status: "ACTIVE",
        updatedAt: now,
      })
      .where(eq(users.id, doc.userId));

    if (targetUser?.email) {
      await sendAccountApprovedEmail({
        to: targetUser.email,
        username: targetUser.username,
        role: targetUser.role,
        detail:
          "Tu verificación de identidad y mayoría de edad (+18) fue aprobada por el administrador. ¡Ya puedes usar todas las funciones de KONTENIDO!",
      }).catch((err) => console.error("Aviso correo aprobación KYC:", err));
    }
  } else {
    await db
      .update(users)
      .set({
        kycStatus: "REJECTED",
        updatedAt: now,
      })
      .where(eq(users.id, doc.userId));

    if (targetUser?.email) {
      await sendAccountRejectedEmail({
        to: targetUser.email,
        username: targetUser.username,
        reason: reason || "Documentación rechazada por revisión administrativa.",
      }).catch((err) => console.error("Aviso correo rechazo KYC:", err));
    }
  }

  revalidatePath("/admin/kyc");
  revalidatePath("/admin/usuarios");
  revalidatePath("/panel");
  revalidatePath("/");
  return { success: true };
}

/**
 * Activa o desactiva la aprobación automática de mayoría de edad (+18) en KYC
 */
export async function toggleKycAutoApproveAction(enabled: boolean) {
  const admin = await requireSuperAdmin();
  const now = new Date().toISOString();
  const value = enabled ? "1" : "0";

  await db
    .insert(settings)
    .values({
      key: "kyc_auto_approve_enabled",
      value,
      description:
        "Habilita (1) o deshabilita (0) la aprobación automática de mayoría de edad (+18) al subir archivos KYC",
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: now },
    });

  await db.insert(auditLog).values({
    id: crypto.randomUUID(),
    actorId: admin.id,
    action: "KYC_AUTO_APPROVE_TOGGLED",
    entity: "settings",
    entityId: "kyc_auto_approve_enabled",
    meta: JSON.stringify({ enabled }),
    ipAddress: "127.0.0.1",
    createdAt: now,
  });

  revalidatePath("/admin/kyc");
  return { success: true, enabled };
}

/**
 * Moderación de contenido (Aprobar o Bloquear post)
 */
export async function moderatePostAction(
  postId: string,
  status: "APPROVED" | "REJECTED",
  reason?: string
) {
  try {
    const admin = await requireSuperAdmin();
    const now = new Date().toISOString();

    const existingPost = await db.query.posts.findFirst({
      where: eq(posts.id, postId),
      with: { creator: true },
    });

    if (!existingPost) {
      return { error: "Publicación no encontrada." };
    }

    const cleanReason =
      status === "REJECTED"
        ? reason?.trim() || "Incumplimiento de normas de contenido"
        : null;

    await Promise.all([
      db
        .update(posts)
        .set({
          status,
          reviewedBy: admin.id,
          reviewedAt: now,
          rejectionReason: cleanReason,
          updatedAt: now,
        })
        .where(eq(posts.id, postId)),
      db
        .update(mediaAssets)
        .set({
          moderationStatus: status === "APPROVED" ? "OK" : "BLOCKED",
        })
        .where(eq(mediaAssets.postId, postId)),
      db.insert(auditLog).values({
        id: crypto.randomUUID(),
        actorId: admin.id,
        action: status === "APPROVED" ? "POST_APPROVED" : "POST_BLOCKED",
        entity: "posts",
        entityId: postId,
        meta: JSON.stringify({
          title: existingPost.title,
          creatorId: existingPost.creatorId,
          status,
          reason: cleanReason,
        }),
        ipAddress: "127.0.0.1",
        createdAt: now,
      }),
    ]);

    revalidatePath("/admin/contenido");
    revalidatePath("/panel");
    revalidatePath("/");
    if (existingPost.creator?.username) {
      revalidatePath(`/${existingPost.creator.username}`);
    }

    return { success: true, status, rejectionReason: cleanReason };
  } catch (err: any) {
    console.error("Error en moderatePostAction:", err);
    return { error: err?.message || "No se pudo actualizar el estado del contenido." };
  }
}

/**
 * Actualizar configuraciones globales de la plataforma (CRUD SUPER_ADMIN)
 */
export async function updatePlatformSettingsAction(formData: FormData) {
  await requireSuperAdmin();

  const platformFee = formData.get("platform_fee_pct") as string;
  const feeTier1Max = formData.get("fee_tier1_max") as string;
  const feeTier1Pct = formData.get("fee_tier1_pct") as string;
  const feeTier2Max = formData.get("fee_tier2_max") as string;
  const feeTier2Pct = formData.get("fee_tier2_pct") as string;
  const feeTier3Pct = formData.get("fee_tier3_pct") as string;
  const fallbackUsdVes = formData.get("fallback_usd_ves_rate") as string;
  const parity = formData.get("koin_usd_parity") as string;
  const trc20 = formData.get("usdt_trc20_address") as string;
  const bep20 = formData.get("usdt_bep20_address") as string;
  const binancePayId = formData.get("binance_pay_id") as string;
  const vipDownloadMin = formData.get("vip_download_min_spent") as string;

  const now = new Date().toISOString();

  const updates = [
    { key: "platform_fee_pct", value: platformFee },
    { key: "fee_tier1_max", value: feeTier1Max },
    { key: "fee_tier1_pct", value: feeTier1Pct },
    { key: "fee_tier2_max", value: feeTier2Max },
    { key: "fee_tier2_pct", value: feeTier2Pct },
    { key: "fee_tier3_pct", value: feeTier3Pct },
    { key: "fallback_usd_ves_rate", value: fallbackUsdVes },
    { key: "koin_usd_parity", value: parity },
    { key: "usdt_trc20_address", value: trc20 },
    { key: "usdt_bep20_address", value: bep20 },
    { key: "binance_pay_id", value: binancePayId },
    { key: "vip_download_min_spent", value: vipDownloadMin },
  ];

  for (const u of updates) {
    if (u.value !== undefined && u.value !== null && u.value.trim() !== "") {
      await db
        .insert(settings)
        .values({ key: u.key, value: u.value.trim(), updatedAt: now })
        .onConflictDoUpdate({
          target: settings.key,
          set: { value: u.value.trim(), updatedAt: now },
        });
    }
  }

  revalidatePath("/admin/settings");
  revalidatePath("/cuenta");
  revalidatePath("/panel/pagos");
  return { success: true };
}

/**
 * Procesar corte semanal / solicitud de retiro de pago a Creadora (PENDING/PROCESSING -> PAID)
 * Transición atómica con registro obligatorio en auditLog.
 */
export async function processPayoutAction(formData: FormData) {
  const admin = await requireSuperAdmin();

  const payoutId = (formData.get("payoutId") as string) ?? "";
  const paymentMethodId = (formData.get("paymentMethodId") as string) ?? "";
  const transactionRef = (formData.get("transactionRef") as string) ?? "";
  const proofKey = (formData.get("proofKey") as string) || "proof_confirmed";

  const result = await processPayout({
    payoutId,
    adminId: admin.id,
    paymentMethodId,
    transactionRef,
    proofKey,
  });

  if ("error" in result) {
    return { error: result.error };
  }

  const [creatorUser, methodUsed] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, result.payout.creatorId) }),
    result.finalPaymentMethodId
      ? db.query.paymentMethods.findFirst({
          where: eq(paymentMethods.id, result.finalPaymentMethodId),
          with: { bank: true },
        })
      : Promise.resolve(null),
  ]);

  if (creatorUser?.email) {
    await sendPayoutApprovedEmail({
      to: creatorUser.email,
      username: creatorUser.username,
      payoutId: result.payout.id,
      netKoin: result.payout.netKoin,
      amountVes: result.payout.amountVes,
      transactionRef: transactionRef.trim(),
      paymentMethodLabel: formatPaymentMethodLabel(methodUsed),
      paidAt: result.paidAt,
    }).catch((err) => console.error("Aviso correo retiro aprobado:", err));
  }

  revalidatePath("/admin/payouts");
  revalidatePath("/panel/pagos");
  return { success: true };
}

/**
 * Rechazar o marcar como fallida una liquidación de pago (PENDING/PROCESSING -> FAILED),
 * reembolsando atómicamente el grossKoin a la billetera de la creadora.
 */
export async function rejectPayoutAction(payoutId: string, reason?: string) {
  const admin = await requireSuperAdmin();

  const result = await rejectPayout({
    payoutId,
    adminId: admin.id,
    reason,
  });

  if ("error" in result) {
    return { error: result.error };
  }

  revalidatePath("/admin/payouts");
  revalidatePath("/panel/pagos");
  revalidatePath("/cuenta");
  return { success: true, refundedKoin: result.refundedKoin };
}

/**
 * CRUD de Comisiones para Creadoras por Rango de Nivel (Crear o Editar tramo)
 */
export async function saveCreatorCommissionRuleAction(formData: FormData) {
  await requireSuperAdmin();

  const id = (formData.get("id") as string)?.trim() || `rule-${crypto.randomUUID().slice(0, 8)}`;
  const minLevel = Math.max(0, Math.min(100, parseInt(formData.get("minLevel") as string) || 0));
  const maxLevel = Math.max(minLevel, Math.min(100, parseInt(formData.get("maxLevel") as string) || 100));
  const feePct = Math.max(0, Math.min(90, parseFloat(formData.get("feePct") as string) || 20));
  const name = (formData.get("name") as string)?.trim() || `Nivel ${minLevel} a ${maxLevel}`;
  const description =
    (formData.get("description") as string)?.trim() ||
    `Comisión del ${feePct}% para creadoras entre Nivel ${minLevel} y Nivel ${maxLevel}.`;

  const allSettings = await db.query.settings.findMany();
  const settingsMap = new Map(allSettings.map((s) => [s.key, s.value]));

  const { parseCreatorCommissionRules } = await import("@/lib/commissions");
  const currentRules = parseCreatorCommissionRules(settingsMap);

  const existingIdx = currentRules.findIndex((r) => r.id === id);
  const newRule = { id, minLevel, maxLevel, feePct, name, description };

  if (existingIdx >= 0) {
    currentRules[existingIdx] = newRule;
  } else {
    currentRules.push(newRule);
  }

  currentRules.sort((a, b) => a.minLevel - b.minLevel);

  const now = new Date().toISOString();
  const serialized = JSON.stringify(currentRules);

  await db
    .insert(settings)
    .values({ key: "creator_commission_rules_json", value: serialized, updatedAt: now })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: serialized, updatedAt: now },
    });

  revalidatePath("/admin/comisiones");
  revalidatePath("/admin/settings");
  revalidatePath("/panel/pagos");
  revalidatePath("/panel");
  return { success: true };
}

/**
 * CRUD de Comisiones para Creadoras: Eliminar un tramo de comisión
 */
export async function deleteCreatorCommissionRuleAction(ruleId: string) {
  await requireSuperAdmin();

  const allSettings = await db.query.settings.findMany();
  const settingsMap = new Map(allSettings.map((s) => [s.key, s.value]));

  const { parseCreatorCommissionRules } = await import("@/lib/commissions");
  const currentRules = parseCreatorCommissionRules(settingsMap);

  if (currentRules.length <= 1) {
    return { error: "Debe existir al menos un tramo de comisión activo en el sistema." };
  }

  const filtered = currentRules.filter((r) => r.id !== ruleId);
  const now = new Date().toISOString();
  const serialized = JSON.stringify(filtered);

  await db
    .insert(settings)
    .values({ key: "creator_commission_rules_json", value: serialized, updatedAt: now })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: serialized, updatedAt: now },
    });

  revalidatePath("/admin/comisiones");
  revalidatePath("/panel/pagos");
  return { success: true };
}

/**
 * Actualizar directamente el Nivel (0 al 100) de una Creadora desde la sección de Comisiones
 */
export async function updateCreatorLevelDirectAction(formData: FormData) {
  await requireSuperAdmin();

  const creatorId = formData.get("creatorId") as string;
  const level = Math.max(0, Math.min(100, parseInt(formData.get("level") as string) || 0));
  const now = new Date().toISOString();

  await db
    .update(users)
    .set({ level, updatedAt: now })
    .where(eq(users.id, creatorId));

  revalidatePath("/admin/comisiones");
  revalidatePath("/admin/usuarios");
  revalidatePath("/panel/pagos");
  revalidatePath("/panel");
  return { success: true };
}
