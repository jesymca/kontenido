import { db } from "@/lib/db";
import { auditLog } from "@/lib/db/schema";
import {
  validateNoExternalContact,
  validateUsernameNoExternalContact,
  type ContentValidationOptions,
  type ContentValidationResult,
} from "@/lib/contentFilter";

export type ExternalContactSource =
  | "CREATOR_PROFILE"
  | "CREATOR_USERNAME"
  | "POST_CONTENT"
  | "SUBSCRIPTION_PLAN"
  | "CHAT_1A1"
  | "KOINCIDEN_CHAT"
  | "KOMESTIBLE_PROFILE"
  | "KOMESTIBLE_CAPTION"
  | "AGENCY_PROFILE"
  | "AGENCY_CREATOR"
  | "REGISTRATION";

async function recordOffPlatformBlock(params: {
  source: ExternalContactSource;
  fieldLabel?: string;
  userId?: string | null;
  targetId?: string | null;
  text: string;
  result: ContentValidationResult;
}) {
  try {
    await db.insert(auditLog).values({
      id: crypto.randomUUID(),
      actorId: params.userId || null,
      action: "OFF_PLATFORM_CONTACT_BLOCKED",
      entity: params.source,
      entityId: params.targetId || params.userId || "anonymous",
      meta: JSON.stringify({
        fieldLabel: params.fieldLabel || null,
        detectedType: params.result.detectedType || "UNKNOWN",
        matchedRule: params.result.matchedRule || null,
        preview: params.text.trim().slice(0, 140),
      }),
      ipAddress: "server-action",
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn("Aviso registrando intento de fuga en audit_log:", err);
  }
}

/**
 * Ejecuta el filtro anti-fuga en servidor y registra en audit_log
 * cualquier intento de publicar redes sociales, teléfonos o contacto fuera de KONTENIDO.
 */
export async function enforceNoExternalContact(params: {
  text: string | null | undefined;
  fieldLabel?: string;
  source: ExternalContactSource;
  userId?: string | null;
  targetId?: string | null;
  options?: ContentValidationOptions;
}): Promise<ContentValidationResult> {
  const result = validateNoExternalContact(
    params.text,
    params.fieldLabel,
    params.options
  );

  if (!result.valid && params.text) {
    await recordOffPlatformBlock({
      source: params.source,
      fieldLabel: params.fieldLabel,
      userId: params.userId,
      targetId: params.targetId,
      text: params.text,
      result,
    });
  }

  return result;
}

/**
 * Ejecuta el filtro anti-fuga sobre @usernames y registra intentos bloqueados.
 */
export async function enforceUsernameNoExternalContact(params: {
  username: string | null | undefined;
  fieldLabel?: string;
  source: ExternalContactSource;
  userId?: string | null;
  targetId?: string | null;
}): Promise<ContentValidationResult> {
  const result = validateUsernameNoExternalContact(
    params.username,
    params.fieldLabel
  );

  if (!result.valid && params.username) {
    await recordOffPlatformBlock({
      source: params.source,
      fieldLabel: params.fieldLabel || "Nombre de usuario",
      userId: params.userId,
      targetId: params.targetId,
      text: params.username,
      result,
    });
  }

  return result;
}
