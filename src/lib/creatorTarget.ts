import { db } from "@/lib/db";
import { users, agencies, agencyCreators } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";

interface SessionUser {
  id: string;
  username: string;
  role: string;
}

/**
 * Resuelve el ID y username de la creadora objetivo validando estado y rol actual en BD.
 * Permite que:
 * - Una CREATOR o SUPER_ADMIN activa opere sobre su propio perfil.
 * - Una AGENCY activa (o SUPER_ADMIN) opere sobre cualquier perfil de creadora afiliado (ACCEPTED) y no suspendido.
 */
export async function resolveCreatorTarget(
  sessionUser: SessionUser,
  managedCreatorId?: string | null
): Promise<
  | {
      ok: true;
      creatorId: string;
      username: string;
      isAgencyManaged: boolean;
      creatorKycStatus: string;
      actorRole: string;
    }
  | { ok: false; error: string }
> {
  const actor = await db.query.users.findFirst({
    where: eq(users.id, sessionUser.id),
  });

  if (!actor) {
    return { ok: false, error: "Usuario no encontrado." };
  }
  if (actor.status === "SUSPENDED") {
    return { ok: false, error: "Tu cuenta está suspendida." };
  }

  const targetId = managedCreatorId?.trim();

  // Caso 1: La creadora (o admin) opera sobre su propio perfil
  if (!targetId || targetId === actor.id) {
    if (actor.role !== "CREATOR" && actor.role !== "SUPER_ADMIN") {
      return { ok: false, error: "No autorizado" };
    }
    return {
      ok: true,
      creatorId: actor.id,
      username: actor.username,
      isAgencyManaged: false,
      creatorKycStatus: actor.kycStatus,
      actorRole: actor.role,
    };
  }

  // Caso 2: SUPER_ADMIN gestionando cualquier creadora
  if (actor.role === "SUPER_ADMIN") {
    const targetUser = await db.query.users.findFirst({
      where: eq(users.id, targetId),
    });
    if (!targetUser) return { ok: false, error: "Perfil de creadora no encontrado." };
    return {
      ok: true,
      creatorId: targetUser.id,
      username: targetUser.username,
      isAgencyManaged: true,
      creatorKycStatus: targetUser.kycStatus,
      actorRole: actor.role,
    };
  }

  // Caso 3: AGENCY activa gestionando un perfil afiliado a su agencia
  if (actor.role === "AGENCY") {
    const agency = await db.query.agencies.findFirst({
      where: and(
        eq(agencies.ownerUserId, actor.id),
        eq(agencies.status, "ACTIVE")
      ),
    });
    if (!agency) {
      return { ok: false, error: "No se encontró una agencia activa asociada a tu cuenta." };
    }

    const link = await db.query.agencyCreators.findFirst({
      where: and(
        eq(agencyCreators.agencyId, agency.id),
        eq(agencyCreators.creatorId, targetId),
        eq(agencyCreators.status, "ACCEPTED")
      ),
    });

    if (!link) {
      return { ok: false, error: "Este perfil no pertenece a tu agencia." };
    }

    const targetUser = await db.query.users.findFirst({
      where: eq(users.id, targetId),
    });
    if (!targetUser || targetUser.status === "SUSPENDED") {
      return { ok: false, error: "Perfil de creadora no encontrado o suspendido." };
    }

    return {
      ok: true,
      creatorId: targetUser.id,
      username: targetUser.username,
      isAgencyManaged: true,
      creatorKycStatus: targetUser.kycStatus,
      actorRole: actor.role,
    };
  }

  return { ok: false, error: "No autorizado para gestionar este perfil." };
}
