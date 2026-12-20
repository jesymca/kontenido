"use server";

import { auth } from "@/auth";
import { db } from "@/lib/db";
import {
  users,
  profiles,
  messages,
  messageMedia,
  chatPasses,
} from "@/lib/db/schema";
import { ensureChatSchema } from "@/lib/db/initChat";
import { resolveCreatorTarget } from "@/lib/creatorTarget";
import { enforceNoExternalContact } from "@/lib/contentModerationAudit";
import { purchaseChatAccess, unlockMessage, runAtomicTx, roundKoin } from "@/lib/ledger";
import { normalizeSafeMediaKey, isForbiddenPrivateKey } from "@/lib/mediaAuth";
import { eq, and, or, gt, asc } from "drizzle-orm";
import { revalidatePath } from "next/cache";

export interface ChatMediaInput {
  mediaKey: string;
  mediaType: "IMAGE" | "VIDEO";
  mimeType?: string;
  sizeBytes?: number;
}

export interface SerializedMessageMedia {
  id: string;
  mediaKey: string | null;
  mediaType: "IMAGE" | "VIDEO";
  sortOrder: number;
}

export interface SerializedMessage {
  id: string;
  senderId: string;
  receiverId: string;
  content: string;
  mediaKey?: string | null;
  mediaType?: "IMAGE" | "VIDEO" | null;
  mediaItems: SerializedMessageMedia[];
  priceKoin: number;
  isUnlocked: number;
  isRead: number;
  createdAt: string;
}

/**
 * Redacta las claves R2 de mensajes PPV bloqueados cuando el espectador es el receptor.
 * Mantiene el conteo/tipo de archivos para mostrar "Pack de X fotos / Y videos" sin exponer el archivo.
 */
function serializeMessageForViewer(
  msg: typeof messages.$inferSelect & { media?: (typeof messageMedia.$inferSelect)[] },
  viewerId: string
): SerializedMessage {
  const isMine = msg.senderId === viewerId;
  const isLocked = msg.priceKoin > 0 && msg.isUnlocked === 0 && !isMine;

  const rawItems =
    msg.media && msg.media.length > 0
      ? [...msg.media].sort((a, b) => a.sortOrder - b.sortOrder)
      : msg.mediaKey && msg.mediaType
      ? [
          {
            id: `${msg.id}-legacy`,
            mediaKey: msg.mediaKey,
            mediaType: msg.mediaType,
            sortOrder: 0,
          },
        ]
      : [];

  return {
    id: msg.id,
    senderId: msg.senderId,
    receiverId: msg.receiverId,
    content: isLocked ? "Contenido exclusivo bloqueado" : msg.content,
    mediaKey: isLocked ? null : msg.mediaKey,
    mediaType: msg.mediaType,
    mediaItems: rawItems.map((item) => ({
      id: item.id,
      mediaKey: isLocked ? null : item.mediaKey,
      mediaType: item.mediaType,
      sortOrder: item.sortOrder,
    })),
    priceKoin: msg.priceKoin,
    isUnlocked: msg.isUnlocked,
    isRead: msg.isRead,
    createdAt: msg.createdAt,
  };
}

/**
 * La creadora configura la tarifa (KOIN) y el tiempo (horas/días) para que los compradores usen su chat.
 */
export async function updateCreatorChatSettingsAction(input: {
  priceKoin: number;
  durationValue: number;
  durationUnit: "HOURS" | "DAYS";
  managedCreatorId?: string;
}) {
  await ensureChatSchema();

  const session = await auth();
  if (!session?.user) {
    return { error: "Debes iniciar sesión." };
  }

  const target = await resolveCreatorTarget(session.user, input.managedCreatorId);
  if (!target.ok) {
    return { error: "Solo las creadoras o su agencia pueden configurar la tarifa del chat." };
  }

  const priceKoin = Number(input.priceKoin);
  const durationValue = Math.floor(Number(input.durationValue));

  if (!Number.isFinite(priceKoin) || priceKoin <= 0 || priceKoin > 100_000) {
    return { error: "La tarifa del chat debe ser mayor a 0 y hasta 100,000 KOIN." };
  }

  if (!Number.isFinite(durationValue) || durationValue < 1) {
    return { error: "El tiempo de acceso al chat debe ser al menos 1 hora o 1 día." };
  }

  const durationHours =
    input.durationUnit === "DAYS" ? durationValue * 24 : durationValue;

  if (durationHours > 24 * 365) {
    return { error: "El tiempo máximo permitido es de 365 días." };
  }

  const now = new Date().toISOString();

  await db
    .update(profiles)
    .set({
      chatPriceKoin: roundKoin(priceKoin),
      chatDurationHours: durationHours,
      updatedAt: now,
    })
    .where(eq(profiles.userId, target.creatorId));

  revalidatePath("/panel/mensajes");
  revalidatePath("/cuenta/mensajes");
  revalidatePath(`/${target.username}`);
  revalidatePath(`/agencia/creadoras/${target.creatorId}`);

  return {
    success: true,
    chatPriceKoin: roundKoin(priceKoin),
    chatDurationHours: durationHours,
  };
}

/**
 * El comprador paga en KOIN para habilitar el chat con una creadora por el tiempo configurado.
 */
export async function purchaseChatAccessAction(creatorId: string) {
  await ensureChatSchema();

  const session = await auth();
  if (!session?.user) {
    return { error: "Debes iniciar sesión para desbloquear el chat." };
  }

  const result = await purchaseChatAccess({
    buyerId: session.user.id,
    creatorId,
  });

  if ("error" in result) {
    return {
      error: result.error,
      needsRecharge: result.needsRecharge,
    };
  }

  revalidatePath("/cuenta/mensajes");
  revalidatePath("/panel/mensajes");
  revalidatePath("/panel/pagos");
  if (result.creatorUsername) {
    revalidatePath(`/${result.creatorUsername}`);
  }

  if (result.alreadyActive) {
    return {
      success: true,
      alreadyActive: true,
      endsAt: result.endsAt,
    };
  }

  return {
    success: true,
    passId: result.passId,
    endsAt: result.endsAt,
    durationHours: result.durationHours,
  };
}

/**
 * Enviar mensaje 1 a 1 con soporte para:
 * - Verificación de pase de chat pagado cuando un comprador escribe a una creadora
 * - Adjuntar 1 o más fotos o 1 o más videos (validando pertenencia de la clave R2)
 * - Configurar precio PPV en KOIN (ej: 1, 1.5, 3...) o gratuito (0)
 */
export async function sendChatMessageAction(input: {
  receiverId: string;
  content?: string;
  priceKoin?: number;
  mediaItems?: ChatMediaInput[];
  managedCreatorId?: string;
}) {
  await ensureChatSchema();

  const session = await auth();
  if (!session?.user) {
    return { error: "Debes iniciar sesión para enviar mensajes." };
  }

  let senderId = session.user.id;
  if (input.managedCreatorId && input.managedCreatorId !== session.user.id) {
    const target = await resolveCreatorTarget(session.user, input.managedCreatorId);
    if (!target.ok) return { error: target.error };
    senderId = target.creatorId;
  }
  const receiverId = input.receiverId?.trim();
  const content = (input.content || "").trim();
  const mediaItems = input.mediaItems || [];

  if (!receiverId || (!content && mediaItems.length === 0)) {
    return { error: "Destinatario y contenido o archivos son obligatorios." };
  }

  if (senderId === receiverId) {
    return { error: "No puedes enviarte mensajes a ti mismo." };
  }

  const [senderUser, receiverUser] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, senderId) }),
    db.query.users.findFirst({ where: eq(users.id, receiverId) }),
  ]);

  if (!senderUser || !receiverUser) {
    return { error: "Usuario no encontrado." };
  }
  if (senderUser.status === "SUSPENDED" || receiverUser.status === "SUSPENDED") {
    return { error: "No es posible enviar mensajes a o desde una cuenta suspendida." };
  }

  // Verificar si el remitente es comprador escribiendo a una creadora
  const isSenderCreatorOrAdmin =
    senderUser.role === "CREATOR" || senderUser.role === "SUPER_ADMIN";

  if (!isSenderCreatorOrAdmin && receiverUser.role === "CREATOR") {
    const nowIso = new Date().toISOString();
    const activePass = await db.query.chatPasses.findFirst({
      where: and(
        eq(chatPasses.buyerId, senderId),
        eq(chatPasses.creatorId, receiverId),
        eq(chatPasses.status, "ACTIVE"),
        gt(chatPasses.endsAt, nowIso)
      ),
    });

    if (!activePass) {
      return {
        error:
          "Debes pagar la tarifa de chat de esta creadora para poder comunicarte con ella.",
        requiresChatPass: true,
      };
    }
  }

  // Solo las creadoras (o admin) pueden enviar packs multimedia de pago (PPV)
  let priceKoin = 0;
  if (isSenderCreatorOrAdmin && input.priceKoin !== undefined && input.priceKoin !== null && Number(input.priceKoin) !== 0) {
    const parsedPrice = Number(input.priceKoin);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0.1 || parsedPrice > 100_000) {
      return { error: "El precio PPV debe ser de al menos 0.1 KOIN y menor a 100,000 KOIN." };
    }
    priceKoin = roundKoin(parsedPrice);
  }

  if (content) {
    const msgFilter = await enforceNoExternalContact({
      text: content,
      fieldLabel: "El mensaje",
      source: "CHAT_1A1",
      userId: senderId,
      targetId: receiverId,
    });
    if (!msgFilter.valid) {
      return { error: msgFilter.error };
    }
  }

  // Validar que las claves de medios adjuntos pertenezcan al remitente o a su agencia gestora
  const sanitizedMedia: Array<ChatMediaInput & { safeKey: string }> = [];
  for (const item of mediaItems) {
    const safeKey = normalizeSafeMediaKey(item?.mediaKey || "");
    if (
      !safeKey ||
      isForbiddenPrivateKey(safeKey) ||
      (!safeKey.startsWith(`creators/${senderId}/chat/`) &&
        !safeKey.startsWith(`creators/${session.user.id}/chat/`))
    ) {
      return { error: "Clave de archivo multimedia no autorizada para este chat." };
    }
    sanitizedMedia.push({
      ...item,
      safeKey,
      mediaType: item.mediaType === "VIDEO" ? "VIDEO" : "IMAGE",
    });
  }

  const now = new Date().toISOString();
  const msgId = crypto.randomUUID();
  const firstMedia = sanitizedMedia[0];

  const fallbackContent =
    sanitizedMedia.length > 0
      ? sanitizedMedia.length === 1
        ? firstMedia.mediaType === "VIDEO"
          ? "Video exclusivo"
          : "Foto exclusiva"
        : `Pack multimedia (${sanitizedMedia.length} archivos)`
      : "Mensaje";

  const insertedMedia: SerializedMessageMedia[] = [];

  await runAtomicTx(async (tx) => {
    await tx.insert(messages).values({
      id: msgId,
      senderId,
      receiverId,
      content: content || fallbackContent,
      mediaKey: firstMedia?.safeKey || null,
      mediaType: firstMedia?.mediaType || null,
      priceKoin,
      isUnlocked: priceKoin > 0 ? 0 : 1,
      isRead: 0,
      createdAt: now,
    });

    for (let i = 0; i < sanitizedMedia.length; i++) {
      const item = sanitizedMedia[i];
      const itemId = crypto.randomUUID();
      await tx.insert(messageMedia).values({
        id: itemId,
        messageId: msgId,
        mediaKey: item.safeKey,
        mediaType: item.mediaType,
        mimeType: item.mimeType || null,
        sizeBytes: item.sizeBytes || null,
        sortOrder: i,
        createdAt: now,
      });
      insertedMedia.push({
        id: itemId,
        mediaKey: item.safeKey,
        mediaType: item.mediaType,
        sortOrder: i,
      });
    }
  });

  revalidatePath("/panel/mensajes");
  revalidatePath("/cuenta/mensajes");

  return {
    success: true,
    message: {
      id: msgId,
      senderId,
      receiverId,
      content: content || fallbackContent,
      mediaKey: firstMedia?.safeKey || null,
      mediaType: firstMedia?.mediaType || null,
      mediaItems: insertedMedia,
      priceKoin,
      isUnlocked: priceKoin > 0 ? 0 : 1,
      isRead: 0,
      createdAt: now,
    } satisfies SerializedMessage,
  };
}

/**
 * Desbloquear un mensaje PPV (foto, pack de fotos, video o pack de videos) usando KOIN de la billetera.
 */
export async function unlockMessageAction(messageId: string) {
  await ensureChatSchema();

  const session = await auth();
  if (!session?.user) {
    return { error: "Debes iniciar sesión para desbloquear contenido." };
  }

  const buyerId = session.user.id;
  const result = await unlockMessage({
    buyerId,
    messageId,
  });

  if ("error" in result) {
    return {
      error: result.error,
      needsRecharge: result.needsRecharge,
    };
  }

  revalidatePath("/cuenta/mensajes");
  revalidatePath("/panel/mensajes");
  revalidatePath("/panel/pagos");

  return {
    success: true,
    message: serializeMessageForViewer(result.messageRow, buyerId),
  };
}

/**
 * Recargar mensajes de una conversación activa (para sincronización manual o al cambiar de chat).
 */
export async function getConversationMessagesAction(
  partnerId: string,
  managedCreatorId?: string
) {
  await ensureChatSchema();

  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  let userId = session.user.id;
  if (managedCreatorId && managedCreatorId !== session.user.id) {
    const target = await resolveCreatorTarget(session.user, managedCreatorId);
    if (!target.ok) return { error: target.error };
    userId = target.creatorId;
  } else {
    const dbUser = await db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!dbUser || dbUser.status === "SUSPENDED") {
      return { error: "Cuenta no autorizada o suspendida." };
    }
  }

  const rows = await db.query.messages.findMany({
    where: or(
      and(eq(messages.senderId, userId), eq(messages.receiverId, partnerId)),
      and(eq(messages.senderId, partnerId), eq(messages.receiverId, userId))
    ),
    orderBy: [asc(messages.createdAt)],
    with: {
      media: true,
    },
  });

  return {
    success: true,
    messages: rows.map((m) => serializeMessageForViewer(m, userId)),
  };
}
