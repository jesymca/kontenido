"use server";

import { auth } from "@/auth";
import { db } from "@/lib/db";
import {
  profiles,
  paymentMethods,
  posts,
  mediaAssets,
  auditLog,
  creatorSubscriptionPlans,
  users,
  banks,
} from "@/lib/db/schema";
import { eq, and, ne, inArray } from "drizzle-orm";
import { copyObjectInR2, BUCKETS } from "@/lib/r2";
import { revalidatePath } from "next/cache";
import { validateUsernameNoExternalContact } from "@/lib/contentFilter";
import {
  enforceNoExternalContact,
  enforceUsernameNoExternalContact,
} from "@/lib/contentModerationAudit";
import { resolveCreatorTarget } from "@/lib/creatorTarget";
import { ensureChatSchema } from "@/lib/db/initChat";
import { ensureKomestibleSchema } from "@/lib/db/initKomestible";
import { isVenezuelanUser, normalizeGenderValue, serializeInterestedIn } from "@/lib/countries";
import { createPostForCreator } from "@/lib/posts";
import { sendPayoutRequestedEmail, formatPaymentMethodLabel } from "@/lib/email";
import { requestCreatorPayout, roundKoin } from "@/lib/ledger";
import { normalizeSafeMediaKey, isForbiddenPrivateKey } from "@/lib/mediaAuth";

const RESERVED_USERNAMES = new Set([
  "admin",
  "panel",
  "cuenta",
  "login",
  "registro",
  "agencia",
  "suspendido",
  "api",
  "img",
  "mensajes",
  "settings",
  "soporte",
  "kontenido",
  "root",
  "support",
  "komestible",
  "koinciden",
]);

const ALLOWED_USDT_NETWORKS = new Set(["TRC20", "BEP20", "ERC20", "POLYGON", "SOLANA"]);

/**
 * Valida en tiempo real si un nombre de usuario (enlace de perfil) está disponible
 * y, en caso de estar ocupado, sugiere nombres alternativos disponibles basados en la propuesta.
 */
export async function checkUsernameAvailabilityAction(
  rawProposed: string,
  currentUsername?: string,
  displayNameHint?: string
) {
  const clean = (rawProposed || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 30);

  if (clean.length < 3) {
    return {
      available: false,
      isCurrent: false,
      cleanUsername: clean,
      reason: "Debe tener al menos 3 caracteres (letras, números o guion bajo).",
      suggestions: [] as string[],
    };
  }

  const usernamePolicy = validateUsernameNoExternalContact(clean);
  if (!usernamePolicy.valid) {
    return {
      available: false,
      isCurrent: false,
      cleanUsername: clean,
      reason: usernamePolicy.error || "Este enlace de perfil no está permitido.",
      suggestions: [] as string[],
    };
  }

  if (currentUsername && clean === currentUsername.toLowerCase().trim()) {
    return {
      available: true,
      isCurrent: true,
      cleanUsername: clean,
      reason: "Es tu nombre de usuario actual.",
      suggestions: [] as string[],
    };
  }

  let isTaken = RESERVED_USERNAMES.has(clean);

  if (!isTaken) {
    const existing = await db.query.users.findFirst({
      where: eq(users.username, clean),
      columns: { id: true },
    });
    if (existing) {
      isTaken = true;
    }
  }

  if (!isTaken) {
    return {
      available: true,
      isCurrent: false,
      cleanUsername: clean,
      reason: "Perfil Disponible",
      suggestions: [] as string[],
    };
  }

  const base = clean.replace(/_+$/, "").slice(0, 20) || "creadora";
  const hintClean = (displayNameHint || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 22);

  const rand1 = Math.floor(10 + Math.random() * 89);
  const rand2 = Math.floor(100 + Math.random() * 899);

  const rawCandidates = [
    `${base}_ve`,
    `${base}_vip`,
    `${base}_oficial`,
    `soy_${base}`,
    `${base}_vzla`,
    `${base}_exclusive`,
    ...(hintClean && hintClean.length >= 3 && hintClean !== base
      ? [hintClean, `${hintClean}_ve`, `${hintClean}_vip`]
      : []),
    `${base}_${rand1}`,
    `${base}_ve${rand1}`,
    `${base}_${rand2}`,
  ]
    .map((c) => c.slice(0, 30))
    .filter((c) => c.length >= 3 && !RESERVED_USERNAMES.has(c));

  const uniqueCandidates = Array.from(new Set(rawCandidates));

  const takenRows =
    uniqueCandidates.length > 0
      ? await db
          .select({ username: users.username })
          .from(users)
          .where(inArray(users.username, uniqueCandidates))
      : [];

  const takenSet = new Set(takenRows.map((r) => r.username));
  const availableSuggestions = uniqueCandidates.filter((c) => !takenSet.has(c)).slice(0, 5);

  return {
    available: false,
    isCurrent: false,
    cleanUsername: clean,
    reason: "Este enlace de perfil ya está ocupado. Elige una sugerencia disponible:",
    suggestions: availableSuggestions,
  };
}

/**
 * Actualizar perfil público de la Creadora (incluyendo edición del enlace / username)
 */
export async function updateProfileAction(formData: FormData) {
  await Promise.all([ensureChatSchema(), ensureKomestibleSchema()]);
  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  const target = await resolveCreatorTarget(
    session.user,
    formData.get("managedCreatorId") as string | null
  );
  if (!target.ok) {
    return { error: target.error };
  }

  const userId = target.creatorId;
  const targetCurrentUsername = target.username;
  const displayName = (formData.get("displayName") as string)?.trim();
  const rawUsername = (formData.get("username") as string)
    ?.toLowerCase()
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
  const bio = (formData.get("bio") as string)?.trim();
  const priceRaw = formData.get("subscriptionPriceKoin") as string;
  const parsedSubPrice = priceRaw !== null && priceRaw !== undefined && String(priceRaw).trim() !== ""
    ? parseFloat(priceRaw)
    : 10.0;
  if (!Number.isFinite(parsedSubPrice) || parsedSubPrice <= 0 || parsedSubPrice > 100_000) {
    return { error: "El precio de suscripción debe ser mayor a 0 y hasta 100,000 KOIN." };
  }
  const subscriptionPriceKoin = roundKoin(parsedSubPrice);

  const rawCategory = (formData.get("creatorCategory") as string) || "";
  const normalizedIdentity = normalizeGenderValue(rawCategory);
  if (!normalizedIdentity) {
    return {
      error: "Debes indicar si eres Hombre, Mujer, Pareja o Transgénero.",
    };
  }
  const creatorCategory = normalizedIdentity;

  const rawInterestedValues = formData.getAll("interestedIn").map(String);
  const serializedInterestedIn = serializeInterestedIn(rawInterestedValues);
  if (!target.isAgencyManaged && !serializedInterestedIn) {
    return {
      error:
        "Debes seleccionar al menos una opción de a quién estás interesado/a en conocer (Hombre, Mujer, Pareja o Transgénero) para KOMESTIBLE.",
    };
  }

  const isPublished = formData.get("isPublished") === "on" || formData.get("isPublished") === "1" ? 1 : 0;
  const isAiGenerated = formData.get("isAiGenerated") === "on" || formData.get("isAiGenerated") === "1" ? 1 : 0;

  const rawAvatarKey = (formData.get("avatarKey") as string) || undefined;
  const rawBannerKey = (formData.get("bannerKey") as string) || undefined;

  const validateProfileImageKey = (rawKey?: string): string | undefined | null => {
    if (!rawKey) return undefined;
    const safe = normalizeSafeMediaKey(rawKey);
    if (
      !safe ||
      isForbiddenPrivateKey(safe) ||
      (!safe.startsWith(`creators/${userId}/`) &&
        !safe.startsWith(`creators/${session.user.id}/`) &&
        !safe.startsWith(`komestible/${userId}/`))
    ) {
      return null;
    }
    return safe;
  };

  const avatarKey = validateProfileImageKey(rawAvatarKey);
  if (avatarKey === null) {
    return { error: "Clave de imagen de avatar no autorizada." };
  }
  const bannerKey = validateProfileImageKey(rawBannerKey);
  if (bannerKey === null) {
    return { error: "Clave de imagen de portada no autorizada." };
  }

  const countryRaw = (formData.get("country") as string)?.trim().toUpperCase();
  const country = countryRaw && /^[A-Z]{2,5}$/.test(countryRaw) ? countryRaw : undefined;

  if (!displayName) {
    return { error: "El nombre para mostrar es obligatorio." };
  }

  const nameFilter = await enforceNoExternalContact({
    text: displayName,
    fieldLabel: "El nombre para mostrar",
    source: "CREATOR_PROFILE",
    userId: session.user.id,
    targetId: userId,
  });
  if (!nameFilter.valid) {
    return { error: nameFilter.error };
  }
  const bioFilter = await enforceNoExternalContact({
    text: bio,
    fieldLabel: "La biografía / texto de bienvenida",
    source: "CREATOR_PROFILE",
    userId: session.user.id,
    targetId: userId,
  });
  if (!bioFilter.valid) {
    return { error: bioFilter.error };
  }

  const now = new Date().toISOString();
  let finalUsername = targetCurrentUsername;

  if (rawUsername && rawUsername !== targetCurrentUsername) {
    if (rawUsername.length < 3 || rawUsername.length > 30 || !/^[a-z0-9_]+$/.test(rawUsername)) {
      return {
        error: "El nombre de usuario debe tener entre 3 y 30 caracteres (solo letras minúsculas, números y guion bajo).",
      };
    }

    if (RESERVED_USERNAMES.has(rawUsername)) {
      return { error: "Ese nombre de usuario está reservado por el sistema. Elige otro." };
    }

    const usernameFilter = await enforceUsernameNoExternalContact({
      username: rawUsername,
      source: "CREATOR_USERNAME",
      userId: session.user.id,
      targetId: userId,
    });
    if (!usernameFilter.valid) {
      return { error: usernameFilter.error };
    }

    const existingUser = await db.query.users.findFirst({
      where: and(eq(users.username, rawUsername), ne(users.id, userId)),
      columns: { id: true },
    });

    if (existingUser) {
      return {
        error: "Ese nombre de usuario ya está ocupado. Selecciona una de las sugerencias disponibles.",
      };
    }

    await db
      .update(users)
      .set({
        username: rawUsername,
        updatedAt: now,
      })
      .where(eq(users.id, userId));

    finalUsername = rawUsername;
  }

  await db
    .update(profiles)
    .set({
      displayName,
      bio,
      subscriptionPriceKoin,
      creatorCategory,
      isPublished,
      isAiGenerated,
      ...(avatarKey ? { avatarKey } : {}),
      ...(bannerKey ? { bannerKey } : {}),
      updatedAt: now,
    })
    .where(eq(profiles.userId, userId));

  if (country || !target.isAgencyManaged) {
    await db
      .update(users)
      .set({
        ...(country ? { country } : {}),
        gender: creatorCategory,
        ...(serializedInterestedIn ? { interestedIn: serializedInterestedIn } : {}),
        updatedAt: now,
      })
      .where(eq(users.id, userId));
  }

  revalidatePath("/", "layout");
  revalidatePath(`/${targetCurrentUsername}`);
  revalidatePath(`/${finalUsername}`);
  revalidatePath("/panel");
  revalidatePath("/panel/perfil");
  revalidatePath("/komestible");
  revalidatePath("/agencia");
  revalidatePath(`/agencia/creadoras/${userId}`);

  return { success: true, username: finalUsername };
}

/**
 * Guardar o actualizar un método de pago del creador
 * - Venezuela: Transferencia bancaria, PagoMóvil, Binance USDT o Wallet USDT
 * - Internacional: Binance USDT o Wallet USDT (sin Bolívares)
 */
export async function savePaymentMethodAction(formData: FormData) {
  await ensureKomestibleSchema();
  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  const userId = session.user.id;
  const currentUser = await db.query.users.findFirst({
    where: eq(users.id, userId),
  });
  if (!currentUser || currentUser.status === "SUSPENDED") {
    return { error: "Tu cuenta está suspendida." };
  }
  if (currentUser.role !== "CREATOR" && currentUser.role !== "SUPER_ADMIN") {
    return { error: "Solo cuentas de creadora pueden configurar métodos de cobro." };
  }

  const isVenezuela = isVenezuelanUser(currentUser.country);
  const type = formData.get("type") as "BANK_TRANSFER" | "PAGOMOVIL" | "BINANCE" | "USDT_WALLET";

  if (!["BANK_TRANSFER", "PAGOMOVIL", "BINANCE", "USDT_WALLET"].includes(type)) {
    return { error: "Tipo de método de pago no admitido." };
  }

  if (!isVenezuela && (type === "BANK_TRANSFER" || type === "PAGOMOVIL")) {
    return { error: "Los usuarios fuera de Venezuela solo pueden configurar métodos de cobro en USDT." };
  }

  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  if (type === "BANK_TRANSFER") {
    const bankId = parseInt(formData.get("bankId") as string, 10);
    const accountNumber = (formData.get("accountNumber") as string)?.trim();
    const accountHolder = (formData.get("accountHolder") as string)?.trim();
    const idDocument = (formData.get("idDocument") as string)?.trim();

    if (!bankId || !accountNumber || !accountHolder || !idDocument) {
      return { error: "Todos los campos de la cuenta bancaria son requeridos." };
    }
    const bankExists = await db.query.banks.findFirst({ where: eq(banks.id, bankId) });
    if (!bankExists) {
      return { error: "El banco seleccionado no es válido." };
    }

    await db.insert(paymentMethods).values({
      id,
      creatorId: userId,
      type,
      bankId,
      accountNumber: accountNumber.slice(0, 40),
      accountHolder: accountHolder.slice(0, 120),
      idDocument: idDocument.slice(0, 40),
      isActive: 1,
      createdAt: now,
    });
  } else if (type === "PAGOMOVIL") {
    const bankId = parseInt(formData.get("bankId") as string, 10);
    const phone = (formData.get("phone") as string)?.trim();
    const idDocument = (formData.get("idDocument") as string)?.trim();

    if (!bankId || !phone || !idDocument) {
      return { error: "Todos los datos de PagoMóvil son requeridos." };
    }
    const bankExists = await db.query.banks.findFirst({ where: eq(banks.id, bankId) });
    if (!bankExists) {
      return { error: "El banco seleccionado no es válido." };
    }

    await db.insert(paymentMethods).values({
      id,
      creatorId: userId,
      type,
      bankId,
      phone: phone.slice(0, 30),
      idDocument: idDocument.slice(0, 40),
      isActive: 1,
      createdAt: now,
    });
  } else if (type === "BINANCE") {
    const binanceEmail = (formData.get("binanceEmail") as string)?.trim();
    if (!binanceEmail || binanceEmail.length > 150) {
      return { error: "Ingresa el correo, Pay ID o billetera USDT de Binance." };
    }

    await db.insert(paymentMethods).values({
      id,
      creatorId: userId,
      type,
      binanceEmail,
      isActive: 1,
      createdAt: now,
    });
  } else if (type === "USDT_WALLET") {
    const walletAddress = (formData.get("binanceEmail") as string)?.trim();
    const rawNet = (formData.get("usdtNetwork") as string)?.trim().toUpperCase() || "TRC20";
    const usdtNetwork = ALLOWED_USDT_NETWORKS.has(rawNet) ? rawNet : null;
    if (!usdtNetwork) {
      return { error: "Red USDT no permitida. Usa TRC20, BEP20, ERC20, POLYGON o SOLANA." };
    }
    if (!walletAddress || walletAddress.length < 10 || walletAddress.length > 150) {
      return { error: "Ingresa una dirección de wallet USDT válida." };
    }

    await db.insert(paymentMethods).values({
      id,
      creatorId: userId,
      type,
      binanceEmail: walletAddress,
      usdtNetwork,
      isActive: 1,
      createdAt: now,
    });
  }

  revalidatePath("/panel/pagos");
  return { success: true };
}

/**
 * Eliminar un método de pago
 */
export async function deletePaymentMethodAction(paymentMethodId: string) {
  const session = await auth();
  if (!session?.user) return { error: "No autorizado" };

  const currentUser = await db.query.users.findFirst({ where: eq(users.id, session.user.id) });
  if (!currentUser || currentUser.status === "SUSPENDED") {
    return { error: "Cuenta no autorizada o suspendida." };
  }

  await db
    .delete(paymentMethods)
    .where(
      and(
        eq(paymentMethods.id, paymentMethodId),
        eq(paymentMethods.creatorId, session.user.id)
      )
    );

  revalidatePath("/panel/pagos");
  return { success: true };
}

/**
 * Publicar un nuevo post de contenido multimedia
 */
export async function createPostAction(formData: FormData) {
  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  return createPostForCreator(session.user, {
    title: (formData.get("title") as string) || "",
    description: (formData.get("description") as string) || "",
    priceKoin: (formData.get("priceKoin") as string) || "0",
    isPublicTeaser: (formData.get("isPublicTeaser") as string) || "0",
    mediaItems: (formData.get("mediaKeys") as string) || "",
    managedCreatorId: (formData.get("managedCreatorId") as string | null) || null,
  });
}

/**
 * Eliminar contenido por parte del Creador conservando respaldo permanente.
 */
export async function deletePostWithBackupAction(postId: string) {
  const session = await auth();
  if (!session?.user) return { error: "No autorizado" };

  const post = await db.query.posts.findFirst({
    where: eq(posts.id, postId),
  });

  if (!post) {
    return { error: "Contenido no encontrado." };
  }

  const target = await resolveCreatorTarget(session.user, post.creatorId);
  if (!target.ok) {
    return { error: "Contenido no encontrado o no autorizado." };
  }

  if (post.isDeleted === 1) {
    return {
      success: true,
      message: "El contenido ya había sido retirado de la plataforma.",
    };
  }

  const userId = target.creatorId;
  const now = new Date().toISOString();
  const backupArchiveKey = `backups/${userId}/posts/${postId}_deleted_${Date.now()}`;

  const assets = await db.query.mediaAssets.findMany({
    where: eq(mediaAssets.postId, postId),
  });

  for (const asset of assets) {
    const targetKey = `backups/${userId}/media/${asset.id}_${Date.now()}`;
    try {
      await copyObjectInR2(BUCKETS.MEDIA, asset.originalKey, BUCKETS.PRIVATE, targetKey);
    } catch (err) {
      console.warn("No se pudo copiar en R2 (puede que no exista el archivo real):", err);
    }

    await db
      .update(mediaAssets)
      .set({ isDeleted: 1, backupKey: targetKey })
      .where(eq(mediaAssets.id, asset.id));
  }

  await db
    .update(posts)
    .set({
      isDeleted: 1,
      deletedAt: now,
      backupArchiveKey,
      updatedAt: now,
    })
    .where(eq(posts.id, postId));

  await db.insert(auditLog).values({
    id: crypto.randomUUID(),
    actorId: session.user.id,
    action: "POST_DELETED_WITH_BACKUP",
    entity: "posts",
    entityId: postId,
    meta: JSON.stringify({
      postId,
      creatorId: userId,
      title: post.title,
      backupArchiveKey,
      mediaCount: assets.length,
    }),
    ipAddress: "127.0.0.1",
    createdAt: now,
  });

  revalidatePath(`/${target.username}`);
  revalidatePath("/panel");
  revalidatePath("/admin/contenido");
  revalidatePath("/");

  return {
    success: true,
    message: "El contenido ha sido retirado de la plataforma. Se ha guardado un respaldo seguro permanente.",
  };
}

/**
 * Solicitar retiro de fondos (VES para Venezuela / USDT para Internacional)
 * Ejecución atómica con protección TOCTOU contra doble retiro.
 */
export async function requestPayoutAction(formData: FormData) {
  await ensureKomestibleSchema();
  const session = await auth();
  if (!session?.user || (session.user.role !== "CREATOR" && session.user.role !== "SUPER_ADMIN")) {
    return { error: "No autorizado. Solo creadoras de contenido pueden solicitar retiros." };
  }

  const amountKoinRaw = (formData.get("amountKoin") as string) ?? "";
  const paymentMethodId = (formData.get("paymentMethodId") as string) ?? "";

  const result = await requestCreatorPayout({
    userId: session.user.id,
    amountKoinRaw,
    paymentMethodId,
  });

  if ("error" in result) {
    return { error: result.error };
  }

  if (result.creatorEmail) {
    await sendPayoutRequestedEmail({
      to: result.creatorEmail,
      username: result.creatorUsername,
      payoutId: result.payoutId,
      grossKoin: Number(amountKoinRaw),
      feeKoin: result.feeKoin,
      feePct: result.feePct,
      netKoin: result.netKoin,
      amountVes: result.amountVes,
      usdRateVes: result.tasaParalelo,
      paymentMethodLabel: formatPaymentMethodLabel(result.method),
    }).catch((err) => console.error("Aviso correo solicitud de retiro:", err));
  }

  revalidatePath("/panel/pagos");
  revalidatePath("/cuenta");
  revalidatePath("/admin/payouts");

  return {
    success: true,
    message: result.message,
    payoutId: result.payoutId,
    amountVes: result.amountVes,
    netKoin: result.netKoin,
    tasaParalelo: result.tasaParalelo,
  };
}

/**
 * Guardar o actualizar un Plan de Suscripción de la Creadora (Hasta 3 planes)
 * Valida propiedad de `planId` para prevenir IDOR entre creadoras.
 */
export async function saveSubscriptionPlanAction(formData: FormData) {
  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  const target = await resolveCreatorTarget(
    session.user,
    formData.get("managedCreatorId") as string | null
  );
  if (!target.ok) {
    return { error: target.error };
  }

  const userId = target.creatorId;
  const rawPlanId = (formData.get("planId") as string)?.trim();
  const planId = rawPlanId || crypto.randomUUID();
  const name = (formData.get("name") as string)?.trim();
  const priceRaw = formData.get("priceKoin") as string;
  const parsedPrice = parseFloat(priceRaw);
  const durationRaw = formData.get("durationDays") as string;
  const durationDays = parseInt(durationRaw, 10) || 30;
  const description = (formData.get("description") as string)?.trim();
  const orderIndex = parseInt((formData.get("orderIndex") as string) || "1", 10);

  if (!name || !Number.isFinite(parsedPrice) || parsedPrice <= 0 || parsedPrice > 100_000) {
    return { error: "El nombre y un precio válido en KOIN (> 0 y <= 100,000) son requeridos." };
  }
  const priceKoin = roundKoin(parsedPrice);

  const planNameFilter = await enforceNoExternalContact({
    text: name,
    fieldLabel: "El nombre del plan",
    source: "SUBSCRIPTION_PLAN",
    userId: session.user.id,
    targetId: userId,
  });
  if (!planNameFilter.valid) {
    return { error: planNameFilter.error };
  }
  const planDescFilter = await enforceNoExternalContact({
    text: description,
    fieldLabel: "La descripción del plan",
    source: "SUBSCRIPTION_PLAN",
    userId: session.user.id,
    targetId: userId,
  });
  if (!planDescFilter.valid) {
    return { error: planDescFilter.error };
  }

  if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
    return { error: "La duración debe estar entre 1 y 3650 días." };
  }

  if (rawPlanId) {
    const existingPlan = await db.query.creatorSubscriptionPlans.findFirst({
      where: eq(creatorSubscriptionPlans.id, rawPlanId),
    });
    if (existingPlan && existingPlan.creatorId !== userId) {
      return { error: "No tienes permiso para modificar este plan de suscripción." };
    }
  }

  const now = new Date().toISOString();

  await db
    .insert(creatorSubscriptionPlans)
    .values({
      id: planId,
      creatorId: userId,
      name,
      durationDays,
      priceKoin,
      description: description || null,
      orderIndex: Math.min(3, Math.max(1, orderIndex)),
      isActive: 1,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: creatorSubscriptionPlans.id,
      set: {
        name,
        durationDays,
        priceKoin,
        description: description || null,
        orderIndex: Math.min(3, Math.max(1, orderIndex)),
        updatedAt: now,
      },
    });

  revalidatePath("/panel/suscripciones");
  revalidatePath("/panel/perfil");
  revalidatePath(`/${target.username}`);
  revalidatePath(`/agencia/creadoras/${userId}`);

  return { success: true };
}

/**
 * Eliminar un Plan de Suscripción
 */
export async function deleteSubscriptionPlanAction(planId: string) {
  const session = await auth();
  if (!session?.user) return { error: "No autorizado" };

  const plan = await db.query.creatorSubscriptionPlans.findFirst({
    where: eq(creatorSubscriptionPlans.id, planId),
  });
  if (!plan) return { error: "Plan no encontrado" };

  const target = await resolveCreatorTarget(session.user, plan.creatorId);
  if (!target.ok) return { error: target.error };

  await db
    .delete(creatorSubscriptionPlans)
    .where(
      and(
        eq(creatorSubscriptionPlans.id, planId),
        eq(creatorSubscriptionPlans.creatorId, target.creatorId)
      )
    );

  revalidatePath("/panel/suscripciones");
  revalidatePath("/panel/perfil");
  revalidatePath(`/${target.username}`);
  revalidatePath(`/agencia/creadoras/${target.creatorId}`);

  return { success: true };
}

/**
 * Enviar mensaje 1 a 1 estilo OnlyFans (delega a sendChatMessageAction para validar pases de chat y multimedia)
 */
export async function sendMessageAction(formData: FormData) {
  const { sendChatMessageAction } = await import("@/actions/chat");
  const receiverId = (formData.get("receiverId") as string)?.trim();
  const content = (formData.get("content") as string)?.trim();
  const priceRaw = formData.get("priceKoin") as string;
  const priceKoin = parseFloat(priceRaw) || 0.0;
  const mediaKey = (formData.get("mediaKey") as string) || null;
  const mediaType = (formData.get("mediaType") as "IMAGE" | "VIDEO") || null;

  return sendChatMessageAction({
    receiverId,
    content,
    priceKoin,
    mediaItems: mediaKey && mediaType ? [{ mediaKey, mediaType }] : [],
  });
}
