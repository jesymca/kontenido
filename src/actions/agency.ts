"use server";

import { auth } from "@/auth";
import { db } from "@/lib/db";
import {
  agencies,
  agencyCreators,
  users,
  profiles,
  wallets,
  auditLog,
} from "@/lib/db/schema";
import { ensureChatSchema } from "@/lib/db/initChat";
import {
  enforceNoExternalContact,
  enforceUsernameNoExternalContact,
} from "@/lib/contentModerationAudit";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { normalizeGenderValue } from "@/lib/countries";
import { runAtomicTx, roundKoin } from "@/lib/ledger";

const RESERVED_USERNAMES = new Set([
  "admin",
  "panel",
  "cuenta",
  "agencia",
  "api",
  "login",
  "registro",
  "suspendido",
  "mensajes",
  "komestible",
  "koinciden",
]);

/**
 * Inicializar registro de agencia únicamente para un usuario con rol AGENCY o SUPER_ADMIN activo.
 * Bloquea auto-promoción de usuarios CONSUMER o CREATOR.
 */
export async function createAgencyForUserAction(formData: FormData) {
  await ensureChatSchema();
  const session = await auth();
  if (!session?.user) {
    return { error: "Debes iniciar sesión para activar una agencia." };
  }

  const dbUser = await db.query.users.findFirst({
    where: eq(users.id, session.user.id),
  });
  if (!dbUser || dbUser.status === "SUSPENDED") {
    return { error: "Cuenta no autorizada o suspendida." };
  }
  if (dbUser.role !== "AGENCY" && dbUser.role !== "SUPER_ADMIN") {
    return { error: "Acceso denegado: solo cuentas con rol de Agencia o Super Admin pueden crear agencias." };
  }

  const name = (formData.get("name") as string)?.trim();
  const description = (formData.get("description") as string)?.trim();
  if (!name || name.length < 2) {
    return { error: "El nombre de la agencia es obligatorio (mínimo 2 caracteres)." };
  }

  const nameCheck = await enforceNoExternalContact({
    text: name,
    fieldLabel: "El nombre de la agencia",
    source: "AGENCY_PROFILE",
    userId: dbUser.id,
    targetId: dbUser.id,
  });
  if (!nameCheck.valid) return { error: nameCheck.error };
  if (description) {
    const descCheck = await enforceNoExternalContact({
      text: description,
      fieldLabel: "La descripción de la agencia",
      source: "AGENCY_PROFILE",
      userId: dbUser.id,
      targetId: dbUser.id,
    });
    if (!descCheck.valid) return { error: descCheck.error };
  }

  const existing = await db.query.agencies.findFirst({
    where: eq(agencies.ownerUserId, dbUser.id),
  });
  if (existing) {
    return { error: "Ya tienes una agencia registrada." };
  }

  const now = new Date().toISOString();
  const agencyId = crypto.randomUUID();

  await runAtomicTx(async (tx) => {
    await tx.insert(agencies).values({
      id: agencyId,
      ownerUserId: dbUser.id,
      name,
      description: description || `Agencia oficial de talentos ${name} en KONTENIDO.`,
      badgeText: name,
      badgeColor: "from-indigo-500 via-purple-500 to-rose-500",
      showBadge: 1,
      commissionPct: 10.0,
      status: dbUser.role === "SUPER_ADMIN" || dbUser.status === "ACTIVE" ? "ACTIVE" : "PENDING",
      createdAt: now,
    });

    await tx.insert(auditLog).values({
      id: crypto.randomUUID(),
      actorId: dbUser.id,
      action: "AGENCY_INITIALIZED",
      entity: "agencies",
      entityId: agencyId,
      meta: JSON.stringify({ name }),
      createdAt: now,
    });
  });

  revalidatePath("/agencia");
  revalidatePath("/", "layout");
  return { success: true, agencyId };
}

/**
 * Actualizar datos de la Agencia y configuración del Badge llamativo mostrado en sus perfiles
 */
export async function updateAgencySettingsAction(formData: FormData) {
  await ensureChatSchema();
  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  const dbUser = await db.query.users.findFirst({
    where: eq(users.id, session.user.id),
  });
  if (!dbUser || dbUser.status === "SUSPENDED") {
    return { error: "Cuenta no autorizada o suspendida." };
  }
  if (dbUser.role !== "AGENCY" && dbUser.role !== "SUPER_ADMIN") {
    return { error: "No autorizado" };
  }

  const targetAgencyId = (formData.get("agencyId") as string)?.trim();
  const agency =
    dbUser.role === "SUPER_ADMIN" && targetAgencyId
      ? await db.query.agencies.findFirst({ where: eq(agencies.id, targetAgencyId) })
      : await db.query.agencies.findFirst({ where: eq(agencies.ownerUserId, dbUser.id) });

  if (!agency) {
    return { error: "Agencia no encontrada." };
  }
  if (dbUser.role !== "SUPER_ADMIN" && agency.status !== "ACTIVE") {
    return { error: "Tu agencia no se encuentra activa." };
  }

  const name = (formData.get("name") as string)?.trim();
  const description = (formData.get("description") as string)?.trim();
  const badgeText = (formData.get("badgeText") as string)?.trim();
  const badgeColor =
    (formData.get("badgeColor") as string)?.trim() ||
    "from-indigo-500 via-purple-500 to-rose-500";
  const showBadge =
    formData.get("showBadge") === "on" || formData.get("showBadge") === "1" ? 1 : 0;

  if (!name || name.length < 2) {
    return { error: "El nombre de la agencia es obligatorio." };
  }

  const nameCheck = await enforceNoExternalContact({
    text: name,
    fieldLabel: "El nombre de la agencia",
    source: "AGENCY_PROFILE",
    userId: dbUser.id,
    targetId: agency.id,
  });
  if (!nameCheck.valid) return { error: nameCheck.error };
  if (description) {
    const descCheck = await enforceNoExternalContact({
      text: description,
      fieldLabel: "La descripción de la agencia",
      source: "AGENCY_PROFILE",
      userId: dbUser.id,
      targetId: agency.id,
    });
    if (!descCheck.valid) return { error: descCheck.error };
  }
  if (badgeText) {
    const badgeCheck = await enforceNoExternalContact({
      text: badgeText,
      fieldLabel: "El texto del badge",
      source: "AGENCY_PROFILE",
      userId: dbUser.id,
      targetId: agency.id,
    });
    if (!badgeCheck.valid) return { error: badgeCheck.error };
  }

  await db
    .update(agencies)
    .set({
      name,
      description: description || null,
      badgeText: badgeText || name,
      badgeColor,
      showBadge,
    })
    .where(eq(agencies.id, agency.id));

  revalidatePath("/agencia");
  revalidatePath("/");
  revalidatePath("/[username]", "page");
  revalidatePath("/", "layout");

  return { success: true };
}

/**
 * Crear un nuevo perfil de Creadora perteneciente a la Agencia.
 * Siempre inicia en estado PENDING y kycStatus NONE hasta completar verificación KYC (+18) y aprobación.
 */
export async function createAgencyCreatorAction(formData: FormData) {
  await ensureChatSchema();
  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  const dbUser = await db.query.users.findFirst({
    where: eq(users.id, session.user.id),
  });
  if (!dbUser || dbUser.status === "SUSPENDED") {
    return { error: "Cuenta no autorizada o suspendida." };
  }
  if (dbUser.role !== "AGENCY" && dbUser.role !== "SUPER_ADMIN") {
    return { error: "No autorizado" };
  }

  const targetAgencyId = (formData.get("agencyId") as string)?.trim();
  const agency =
    dbUser.role === "SUPER_ADMIN" && targetAgencyId
      ? await db.query.agencies.findFirst({ where: eq(agencies.id, targetAgencyId) })
      : await db.query.agencies.findFirst({ where: eq(agencies.ownerUserId, dbUser.id) });

  if (!agency) {
    return { error: "No se encontró tu agencia." };
  }
  if (agency.status !== "ACTIVE") {
    return { error: "La agencia debe estar activa para registrar nuevas creadoras." };
  }

  const displayName = (formData.get("displayName") as string)?.trim();
  const rawUsername = (formData.get("username") as string)
    ?.toLowerCase()
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
  const bio = (formData.get("bio") as string)?.trim();
  const rawCategory = (formData.get("creatorCategory") as string) || "MUJER";
  const creatorCategory = normalizeGenderValue(rawCategory) || "MUJER";

  const parsedSubPrice = parseFloat((formData.get("subscriptionPriceKoin") as string) || "10");
  if (!Number.isFinite(parsedSubPrice) || parsedSubPrice <= 0 || parsedSubPrice > 100_000) {
    return { error: "El precio de suscripción debe ser mayor a 0 y hasta 100,000 KOIN." };
  }
  const subscriptionPriceKoin = roundKoin(parsedSubPrice);

  const parsedChatPrice = parseFloat((formData.get("chatPriceKoin") as string) || "5");
  if (!Number.isFinite(parsedChatPrice) || parsedChatPrice <= 0 || parsedChatPrice > 100_000) {
    return { error: "La tarifa de chat debe ser mayor a 0 y hasta 100,000 KOIN." };
  }
  const chatPriceKoin = roundKoin(parsedChatPrice);

  const chatDurationHours = Math.min(
    24 * 365,
    Math.max(1, parseInt((formData.get("chatDurationHours") as string) || "168", 10) || 168)
  );

  if (!displayName) {
    return { error: "El nombre artístico del perfil es obligatorio." };
  }
  if (!rawUsername || rawUsername.length < 3 || rawUsername.length > 30 || !/^[a-z0-9_]+$/.test(rawUsername)) {
    return {
      error: "El nombre de usuario debe tener entre 3 y 30 caracteres (solo minúsculas, números y _).",
    };
  }
  if (RESERVED_USERNAMES.has(rawUsername)) {
    return { error: "Ese nombre de usuario está reservado." };
  }

  const usernameCheck = await enforceUsernameNoExternalContact({
    username: rawUsername,
    source: "AGENCY_CREATOR",
    userId: dbUser.id,
    targetId: agency.id,
  });
  if (!usernameCheck.valid) return { error: usernameCheck.error };

  const nameCheck = await enforceNoExternalContact({
    text: displayName,
    fieldLabel: "El nombre artístico",
    source: "AGENCY_CREATOR",
    userId: dbUser.id,
    targetId: agency.id,
  });
  if (!nameCheck.valid) return { error: nameCheck.error };
  if (bio) {
    const bioCheck = await enforceNoExternalContact({
      text: bio,
      fieldLabel: "La biografía",
      source: "AGENCY_CREATOR",
      userId: dbUser.id,
      targetId: agency.id,
    });
    if (!bioCheck.valid) return { error: bioCheck.error };
  }

  const existingUser = await db.query.users.findFirst({
    where: eq(users.username, rawUsername),
    columns: { id: true },
  });
  if (existingUser) {
    return { error: "Ese nombre de usuario ya está en uso. Elige otro." };
  }

  const creatorId = crypto.randomUUID();
  const now = new Date().toISOString();
  const internalEmail = `${rawUsername}.${creatorId.slice(0, 6)}@agency.kontenido.local`;

  await runAtomicTx(async (tx) => {
    await tx.insert(users).values({
      id: creatorId,
      username: rawUsername,
      email: internalEmail,
      passwordHash: null,
      role: "CREATOR",
      status: "PENDING",
      kycStatus: "NONE",
      country: dbUser.country || "VE",
      gender: creatorCategory,
      level: 0,
      allowDownload: 0,
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(profiles).values({
      userId: creatorId,
      displayName,
      bio: bio || `Perfil exclusivo representado por ${agency.name}.`,
      subscriptionPriceKoin,
      chatPriceKoin,
      chatDurationHours,
      creatorCategory,
      isPublished: 0,
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(wallets).values({
      userId: creatorId,
      balanceKoin: 0.0,
      totalSpentUsd: 0.0,
      totalEarnedKoin: 0.0,
      updatedAt: now,
    });

    await tx.insert(agencyCreators).values({
      id: crypto.randomUUID(),
      agencyId: agency.id,
      creatorId,
      status: "ACCEPTED",
      joinedAt: now,
    });

    await tx.insert(auditLog).values({
      id: crypto.randomUUID(),
      actorId: dbUser.id,
      action: "AGENCY_CREATOR_CREATED",
      entity: "users",
      entityId: creatorId,
      meta: JSON.stringify({ agencyId: agency.id, username: rawUsername, kycStatus: "NONE" }),
      createdAt: now,
    });
  });

  revalidatePath("/agencia");
  revalidatePath("/");

  return { success: true, creatorId, username: rawUsername };
}
