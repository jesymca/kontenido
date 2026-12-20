"use server";

import { auth } from "@/auth";
import { revalidatePath } from "next/cache";
import { subscribeToCreator, buyPost } from "@/lib/ledger";

/**
 * Suscribirse a un perfil de creadora (admite plan específico con duración configurable)
 * Debita atómicamente el saldo en KOIN del consumidor y acredita saldo + volumen histórico a la creadora.
 */
export async function subscribeToCreatorAction(creatorId: string, planId?: string) {
  const session = await auth();
  if (!session?.user) {
    return { error: "Debes iniciar sesión para suscribirte." };
  }

  const result = await subscribeToCreator({
    subscriberId: session.user.id,
    creatorId,
    planId,
  });

  if ("error" in result) {
    return {
      error: result.error,
      needsRecharge: result.needsRecharge,
    };
  }

  revalidatePath(`/${session.user.username}`);
  revalidatePath("/cuenta");
  revalidatePath("/cuenta/suscripciones");
  revalidatePath("/panel/pagos");
  return {
    success: true,
    durationDays: result.durationDays,
    endsAt: result.endsAt,
  };
}

/**
 * Comprar un post individual (PPV) con débito atómico al comprador y abono simultáneo a la creadora.
 */
export async function buyPostAction(postId: string) {
  const session = await auth();
  if (!session?.user) {
    return { error: "Debes iniciar sesión para comprar contenido." };
  }

  const result = await buyPost({
    buyerId: session.user.id,
    postId,
  });

  if ("error" in result) {
    return {
      error: result.error,
      needsRecharge: result.needsRecharge,
    };
  }

  revalidatePath(`/${session.user.username}`);
  revalidatePath("/cuenta");
  revalidatePath("/panel/pagos");
  return {
    success: true,
    ...(result.message ? { message: result.message } : {}),
  };
}
