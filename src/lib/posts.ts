import { posts, mediaAssets } from "@/lib/db/schema";
import { revalidatePath } from "next/cache";
import { enforceNoExternalContact } from "@/lib/contentModerationAudit";
import { resolveCreatorTarget } from "@/lib/creatorTarget";
import { runAtomicTx, roundKoin } from "@/lib/ledger";
import { normalizeSafeMediaKey, isForbiddenPrivateKey } from "@/lib/mediaAuth";

export interface PostMediaInput {
  originalKey: string;
  previewKey?: string;
  mimeType?: string;
  sizeBytes?: number;
  type?: "IMAGE" | "VIDEO";
}

export interface CreatePostInput {
  title: string;
  description?: string;
  priceKoin?: number | string;
  isPublicTeaser?: boolean | number | string;
  mediaItems?: PostMediaInput[] | string;
  managedCreatorId?: string | null;
}

interface SessionUser {
  id: string;
  username: string;
  role: string;
}

function isAllowedPostMediaKey(key: string, creatorId: string, actorId: string): boolean {
  const safeKey = normalizeSafeMediaKey(key);
  if (!safeKey || isForbiddenPrivateKey(safeKey)) return false;
  return (
    safeKey.startsWith(`creators/${creatorId}/posts/`) ||
    safeKey.startsWith(`creators/${actorId}/posts/`)
  );
}

/**
 * Crea una publicación con sus archivos multimedia asociados en Turso DB de forma atómica.
 * Compartida entre la Server Action (createPostAction) y el endpoint fallback (/api/posts).
 */
export async function createPostForCreator(
  sessionUser: SessionUser,
  input: CreatePostInput
): Promise<{ success: true; postId: string } | { error: string }> {
  const target = await resolveCreatorTarget(sessionUser, input.managedCreatorId);
  if (!target.ok) {
    return { error: target.error };
  }

  const userId = target.creatorId;
  const title = (input.title || "").trim();
  const description = (input.description || "").trim();

  const rawPrice =
    typeof input.priceKoin === "number"
      ? input.priceKoin
      : parseFloat(String(input.priceKoin ?? "0").trim() || "0");

  if (!Number.isFinite(rawPrice) || rawPrice < 0 || rawPrice > 100_000) {
    return { error: "El precio del post debe ser un número válido mayor o igual a 0 KOIN." };
  }

  const isPublicTeaser =
    input.isPublicTeaser === true ||
    input.isPublicTeaser === 1 ||
    input.isPublicTeaser === "1"
      ? 1
      : 0;

  let priceKoin = isPublicTeaser === 1 ? 0 : roundKoin(rawPrice);
  if (priceKoin > 0 && priceKoin < 0.1) {
    return { error: "El precio PPV de una publicación debe ser de al menos 0.10 KOIN." };
  }

  if (!title) {
    return { error: "El título de la publicación es obligatorio." };
  }

  // Bloquear números de teléfono, correos, redes sociales o intentos de contacto fuera de la plataforma
  const titleFilter = await enforceNoExternalContact({
    text: title,
    fieldLabel: "El título de la publicación",
    source: "POST_CONTENT",
    userId: sessionUser.id,
    targetId: userId,
  });
  if (!titleFilter.valid) {
    return { error: titleFilter.error || "Contenido no permitido en el título." };
  }
  const descFilter = await enforceNoExternalContact({
    text: description,
    fieldLabel: "La descripción de la publicación",
    source: "POST_CONTENT",
    userId: sessionUser.id,
    targetId: userId,
  });
  if (!descFilter.valid) {
    return { error: descFilter.error || "Contenido no permitido en la descripción." };
  }

  let items: PostMediaInput[] = [];
  if (typeof input.mediaItems === "string" && input.mediaItems.trim()) {
    try {
      const parsed = JSON.parse(input.mediaItems);
      if (Array.isArray(parsed)) {
        items = parsed;
      }
    } catch {
      return { error: "Formato inválido de archivos multimedia." };
    }
  } else if (Array.isArray(input.mediaItems)) {
    items = input.mediaItems;
  }

  const sanitizedItems: Array<PostMediaInput & { safeOriginalKey: string; safePreviewKey: string }> = [];
  for (const item of items) {
    if (!item?.originalKey) continue;
    const safeOriginalKey = normalizeSafeMediaKey(item.originalKey);
    if (!safeOriginalKey || !isAllowedPostMediaKey(safeOriginalKey, userId, sessionUser.id)) {
      return { error: "Clave de archivo multimedia no autorizada para esta publicación." };
    }
    const rawPreview = item.previewKey || safeOriginalKey;
    const safePreviewKey = normalizeSafeMediaKey(rawPreview);
    if (!safePreviewKey || !isAllowedPostMediaKey(safePreviewKey, userId, sessionUser.id)) {
      return { error: "Clave de vista previa multimedia no autorizada." };
    }
    sanitizedItems.push({ ...item, safeOriginalKey, safePreviewKey });
  }

  const now = new Date().toISOString();
  const postId = crypto.randomUUID();
  const postStatus: "APPROVED" | "PENDING_REVIEW" =
    target.creatorKycStatus === "APPROVED" || target.actorRole === "SUPER_ADMIN"
      ? "APPROVED"
      : "PENDING_REVIEW";

  await runAtomicTx(async (tx) => {
    await tx.insert(posts).values({
      id: postId,
      creatorId: userId,
      title,
      description,
      priceKoin,
      isPackageItem: 0,
      isPublicTeaser,
      status: postStatus,
      isDeleted: 0,
      createdAt: now,
      updatedAt: now,
    });

    for (let i = 0; i < sanitizedItems.length; i++) {
      const item = sanitizedItems[i];
      await tx.insert(mediaAssets).values({
        id: crypto.randomUUID(),
        postId,
        creatorId: userId,
        type: item.type === "VIDEO" ? "VIDEO" : "IMAGE",
        originalKey: item.safeOriginalKey,
        previewKey: item.safePreviewKey,
        backupKey: `backups/${userId}/${item.safeOriginalKey.replace(/\//g, "_")}`,
        mimeType: item.mimeType || (item.type === "VIDEO" ? "video/mp4" : "image/jpeg"),
        sizeBytes: Math.max(0, Math.floor(Number(item.sizeBytes) || 0)),
        sortOrder: i,
        moderationStatus: postStatus === "APPROVED" ? "OK" : "PENDING",
        isDeleted: 0,
        createdAt: now,
      });
    }
  });

  revalidatePath(`/${target.username}`);
  revalidatePath("/panel");
  revalidatePath("/agencia");
  revalidatePath(`/agencia/creadoras/${userId}`);

  return { success: true, postId };
}
