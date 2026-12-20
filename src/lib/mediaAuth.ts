import { and, desc, eq, gt, inArray, or } from "drizzle-orm";
import { db as defaultDb } from "@/lib/db";
import type { AppDb } from "@/lib/ledger";
import {
  agencies,
  agencyCreators,
  komestiblePhotos,
  mediaAssets,
  messageMedia,
  messages,
  packageItems,
  posts,
  profiles,
  purchases,
  subscriptions,
  users,
} from "@/lib/db/schema";

export interface MediaViewer {
  id: string;
  username: string;
  role: string;
  status: string;
}

export type MediaAuthResult =
  | { allowed: true; isPublic: boolean }
  | { allowed: false; status: 400 | 401 | 403 | 404; error: string };

/**
 * Valida y normaliza una clave R2 evitando path traversal, barras invertidas y caracteres de control.
 */
export function normalizeSafeMediaKey(rawKey: string): string | null {
  if (!rawKey) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawKey);
  } catch {
    return null;
  }

  if (
    !decoded ||
    decoded.startsWith("/") ||
    decoded.includes("\\") ||
    decoded.includes("//") ||
    /[\x00-\x1f\x7f]/.test(decoded)
  ) {
    return null;
  }

  const segments = decoded.split("/");
  if (segments.some((s) => !s || s === "." || s === "..")) {
    return null;
  }

  return decoded;
}

/**
 * Bloquea rutas privadas que jamás deben servirse por /api/media/[...path].
 */
export function isForbiddenPrivateKey(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    lower.startsWith("backups/") ||
    lower.startsWith("temp_chunks/") ||
    /^creators\/[^/]+\/(kyc|contracts)\//.test(lower)
  );
}

async function isAgencyManagingCreator(
  database: AppDb,
  agencyOwnerId: string,
  creatorId: string
): Promise<boolean> {
  const agency = await database.query.agencies.findFirst({
    where: and(
      eq(agencies.ownerUserId, agencyOwnerId),
      eq(agencies.status, "ACTIVE")
    ),
  });
  if (!agency) return false;

  const link = await database.query.agencyCreators.findFirst({
    where: and(
      eq(agencyCreators.agencyId, agency.id),
      eq(agencyCreators.creatorId, creatorId),
      eq(agencyCreators.status, "ACCEPTED")
    ),
  });
  return Boolean(link);
}

/**
 * Evalúa si un espectador (autenticado o anónimo) está autorizado a leer un objeto de BUCKETS.MEDIA.
 */
export async function authorizeMediaAccess(
  params: {
    rawKey: string;
    viewer: MediaViewer | null;
    nowIso?: string;
  },
  database: AppDb = defaultDb
): Promise<MediaAuthResult> {
  const key = normalizeSafeMediaKey(params.rawKey);
  if (!key) {
    return { allowed: false, status: 400, error: "Clave de archivo inválida." };
  }

  if (isForbiddenPrivateKey(key)) {
    return { allowed: false, status: 403, error: "Acceso denegado a archivo privado." };
  }

  const viewer = params.viewer;
  if (viewer && viewer.status === "SUSPENDED") {
    return { allowed: false, status: 403, error: "Cuenta suspendida." };
  }

  const nowIso = params.nowIso ?? new Date().toISOString();

  // 1. Verificar si pertenece a una publicación (media_assets)
  const matchedAssets = await database.query.mediaAssets.findMany({
    where: or(eq(mediaAssets.originalKey, key), eq(mediaAssets.previewKey, key)),
    orderBy: [desc(mediaAssets.createdAt)],
  });

  if (matchedAssets.length > 0) {
    const activeAsset =
      matchedAssets.find((a) => a.isDeleted === 0) ||
      (viewer?.role === "SUPER_ADMIN" ? matchedAssets[0] : null);

    if (!activeAsset) {
      return { allowed: false, status: 404, error: "Archivo no encontrado." };
    }

    const post = activeAsset.postId
      ? await database.query.posts.findFirst({
          where: eq(posts.id, activeAsset.postId),
        })
      : null;

    if (!post || post.isDeleted === 1) {
      if (viewer?.role === "SUPER_ADMIN") {
        return { allowed: true, isPublic: false };
      }
      return { allowed: false, status: 404, error: "Publicación no encontrada." };
    }

    const isOwnerOrAdmin =
      viewer !== null &&
      (viewer.role === "SUPER_ADMIN" ||
        viewer.id === activeAsset.creatorId ||
        (viewer.role === "AGENCY" &&
          (await isAgencyManagingCreator(database, viewer.id, activeAsset.creatorId))));

    if (post.status !== "APPROVED" || activeAsset.moderationStatus === "BLOCKED") {
      return isOwnerOrAdmin
        ? { allowed: true, isPublic: false }
        : { allowed: false, status: 403, error: "Contenido no disponible." };
    }

    // Teaser público aprobado y activo
    if (post.isPublicTeaser === 1) {
      return { allowed: true, isPublic: true };
    }

    // Solo si existe un previewKey distinto al originalKey puede ser vista previa pública
    if (key === activeAsset.previewKey && activeAsset.previewKey !== activeAsset.originalKey) {
      return { allowed: true, isPublic: true };
    }

    if (!viewer) {
      return { allowed: false, status: 401, error: "Debes iniciar sesión para ver este contenido." };
    }

    if (isOwnerOrAdmin) {
      return { allowed: true, isPublic: false };
    }

    // Post PPV (precio > 0): requiere compra COMPLETED del post o de un paquete que lo incluya
    if (post.priceKoin > 0) {
      const directPurchase = await database.query.purchases.findFirst({
        where: and(
          eq(purchases.buyerId, viewer.id),
          eq(purchases.itemType, "POST"),
          eq(purchases.itemId, post.id),
          eq(purchases.status, "COMPLETED")
        ),
      });
      if (directPurchase) {
        return { allowed: true, isPublic: false };
      }

      const pkgItems = await database.query.packageItems.findMany({
        where: eq(packageItems.postId, post.id),
      });
      if (pkgItems.length > 0) {
        const pkgIds = pkgItems.map((i) => i.packageId);
        const pkgPurchase = await database.query.purchases.findFirst({
          where: and(
            eq(purchases.buyerId, viewer.id),
            eq(purchases.itemType, "PACKAGE"),
            inArray(purchases.itemId, pkgIds),
            eq(purchases.status, "COMPLETED")
          ),
        });
        if (pkgPurchase) {
          return { allowed: true, isPublic: false };
        }
      }

      return { allowed: false, status: 403, error: "Debes adquirir este contenido para verlo." };
    }

    // Post exclusivo de suscriptores (priceKoin === 0 y no teaser)
    const activeSub = await database.query.subscriptions.findFirst({
      where: and(
        eq(subscriptions.subscriberId, viewer.id),
        eq(subscriptions.creatorId, post.creatorId),
        eq(subscriptions.status, "ACTIVE"),
        gt(subscriptions.endsAt, nowIso)
      ),
    });

    if (activeSub) {
      return { allowed: true, isPublic: false };
    }

    return {
      allowed: false,
      status: 403,
      error: "Contenido exclusivo para suscriptores activos.",
    };
  }

  // 2. Verificar si pertenece a un mensaje privado o PPV de chat (message_media / messages)
  const [chatMediaRows, legacyMsgRows] = await Promise.all([
    database.query.messageMedia.findMany({
      where: eq(messageMedia.mediaKey, key),
    }),
    database.query.messages.findMany({
      where: eq(messages.mediaKey, key),
    }),
  ]);

  const msgIds = Array.from(
    new Set([
      ...chatMediaRows.map((m) => m.messageId),
      ...legacyMsgRows.map((m) => m.id),
    ])
  );

  if (msgIds.length > 0) {
    if (!viewer) {
      return { allowed: false, status: 401, error: "No autorizado para ver multimedia del chat." };
    }

    if (viewer.role === "SUPER_ADMIN") {
      return { allowed: true, isPublic: false };
    }

    const chatMessages = await database.query.messages.findMany({
      where: inArray(messages.id, msgIds),
    });

    for (const msg of chatMessages) {
      if (msg.senderId === viewer.id) {
        return { allowed: true, isPublic: false };
      }
      if (msg.receiverId === viewer.id && (msg.priceKoin <= 0 || msg.isUnlocked === 1)) {
        return { allowed: true, isPublic: false };
      }
      if (viewer.role === "AGENCY") {
        const managesSender = await isAgencyManagingCreator(database, viewer.id, msg.senderId);
        const managesReceiver =
          managesSender || (await isAgencyManagingCreator(database, viewer.id, msg.receiverId));
        if (managesReceiver) {
          return { allowed: true, isPublic: false };
        }
      }
    }

    return {
      allowed: false,
      status: 403,
      error: "Debes desbloquear este mensaje PPV o ser participante autorizado.",
    };
  }

  // 3. Verificar si es avatar o banner público de algún perfil no suspendido
  const matchedProfiles = await database.query.profiles.findMany({
    where: or(eq(profiles.avatarKey, key), eq(profiles.bannerKey, key)),
    with: { user: true },
  });

  if (matchedProfiles.length > 0) {
    const hasActiveOwner = matchedProfiles.some((p) => p.user && p.user.status !== "SUSPENDED");
    if (hasActiveOwner || viewer?.role === "SUPER_ADMIN") {
      return { allowed: true, isPublic: true };
    }
    return { allowed: false, status: 403, error: "Perfil no disponible." };
  }

  // 4. Verificar si pertenece a KOMESTIBLE
  const komestiblePhoto = await database.query.komestiblePhotos.findFirst({
    where: eq(komestiblePhotos.mediaKey, key),
  });

  if (komestiblePhoto) {
    if (!viewer) {
      return { allowed: false, status: 401, error: "Inicia sesión para ver contenido de KOMESTIBLE." };
    }
    if (
      (komestiblePhoto.status === "APPROVED" && komestiblePhoto.isActive === 1) ||
      komestiblePhoto.userId === viewer.id ||
      viewer.role === "SUPER_ADMIN"
    ) {
      return { allowed: true, isPublic: false };
    }
    return { allowed: false, status: 403, error: "Foto de KOMESTIBLE no disponible." };
  }

  // 5. Archivos recién subidos aún no vinculados a post/mensaje/perfil: solo dueño, agencia gestora o SUPER_ADMIN
  const ownerMatch = key.match(/^(?:creators|komestible)\/([^/]+)\//);
  if (ownerMatch) {
    const keyOwnerId = ownerMatch[1];
    if (!viewer) {
      return { allowed: false, status: 401, error: "No autorizado." };
    }
    if (
      viewer.role === "SUPER_ADMIN" ||
      viewer.id === keyOwnerId ||
      (viewer.role === "AGENCY" && (await isAgencyManagingCreator(database, viewer.id, keyOwnerId)))
    ) {
      return { allowed: true, isPublic: false };
    }
  }

  return { allowed: false, status: 403, error: "No autorizado para acceder a este archivo." };
}

/**
 * Valida propiedad y username autorizado para aplicar marca de agua en POST /api/media/watermark.
 */
export async function authorizeWatermarkRequest(
  params: {
    rawKey: string;
    requestedUsername?: string | null;
    viewer: MediaViewer | null;
  },
  database: AppDb = defaultDb
): Promise<
  | { allowed: true; key: string; targetUsername: string }
  | { allowed: false; status: 400 | 401 | 403; error: string }
> {
  if (!params.viewer) {
    return { allowed: false, status: 401, error: "No autorizado" };
  }
  if (params.viewer.status === "SUSPENDED") {
    return { allowed: false, status: 403, error: "Cuenta suspendida" };
  }

  const key = normalizeSafeMediaKey(params.rawKey);
  if (!key || isForbiddenPrivateKey(key)) {
    return { allowed: false, status: 400, error: "Clave de archivo inválida o protegida" };
  }

  const ownerMatch = key.match(/^(creators|komestible)\/([^/]+)\//);
  if (!ownerMatch) {
    return { allowed: false, status: 403, error: "Ruta de archivo no autorizada para firmado" };
  }

  const keyOwnerId = ownerMatch[2];
  const requestedClean = (params.requestedUsername || "").replace(/^@/, "").toLowerCase().trim();
  const isValidSlug = (u: string) => /^[a-z0-9_]{3,30}$/.test(u);

  if (params.viewer.role === "SUPER_ADMIN") {
    if (requestedClean && !isValidSlug(requestedClean)) {
      return { allowed: false, status: 400, error: "Formato de username inválido" };
    }
    const ownerUser = await database.query.users.findFirst({
      where: eq(users.id, keyOwnerId),
    });
    const finalUsername = requestedClean || ownerUser?.username || params.viewer.username;
    if (!isValidSlug(finalUsername)) {
      return { allowed: false, status: 400, error: "Username destino inválido" };
    }
    return { allowed: true, key, targetUsername: finalUsername };
  }

  if (keyOwnerId === params.viewer.id) {
    // Si es una agencia firmando un archivo subido bajo su propio ID para una creadora gestionada
    if (
      params.viewer.role === "AGENCY" &&
      requestedClean &&
      requestedClean !== params.viewer.username
    ) {
      if (!isValidSlug(requestedClean)) {
        return { allowed: false, status: 400, error: "Formato de username inválido" };
      }
      const targetUser = await database.query.users.findFirst({
        where: eq(users.username, requestedClean),
      });
      if (!targetUser || !(await isAgencyManagingCreator(database, params.viewer.id, targetUser.id))) {
        return { allowed: false, status: 403, error: "No autorizado para firmar con ese usuario" };
      }
      return { allowed: true, key, targetUsername: targetUser.username };
    }

    if (!isValidSlug(params.viewer.username)) {
      return { allowed: false, status: 400, error: "Username inválido" };
    }
    return { allowed: true, key, targetUsername: params.viewer.username };
  }

  if (
    params.viewer.role === "AGENCY" &&
    (await isAgencyManagingCreator(database, params.viewer.id, keyOwnerId))
  ) {
    const ownerUser = await database.query.users.findFirst({
      where: eq(users.id, keyOwnerId),
    });
    if (!ownerUser || !isValidSlug(ownerUser.username)) {
      return { allowed: false, status: 403, error: "Creadora no válida" };
    }
    return { allowed: true, key, targetUsername: ownerUser.username };
  }

  return {
    allowed: false,
    status: 403,
    error: "No tienes permiso para modificar este archivo multimedia",
  };
}
