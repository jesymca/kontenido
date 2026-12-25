"use server";

import { auth } from "@/auth";
import { revalidatePath } from "next/cache";
import { submitTopup, buyVipMembership } from "@/lib/ledger";
import { checkRateLimit } from "@/lib/requestSecurity";

/**
 * Solicitar recarga de saldo KOIN mediante transferencia de USDT
 * Crea una transacción PENDING para validación manual del SUPER_ADMIN
 */
export async function submitTopupAction(formData: FormData) {
  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  const rate = checkRateLimit({
    key: `wallet:topup:${session.user.id}`,
    limit: 12,
    windowMs: 10 * 60 * 1000,
  });
  if (!rate.allowed) {
    return { error: "Demasiadas solicitudes de recarga seguidas. Espera unos minutos." };
  }

  const amountUsdtRaw = (formData.get("amountUsdt") as string) ?? "";
  const reference = (formData.get("reference") as string) ?? "";
  const proofKey = (formData.get("proofKey") as string) || null;

  const result = await submitTopup({
    userId: session.user.id,
    amountUsdtRaw,
    reference,
    proofKey,
  });

  if ("error" in result) {
    return { error: result.error };
  }

  revalidatePath("/cuenta");
  revalidatePath("/admin/recargas");
  return {
    success: true,
    message: result.message,
  };
}

/**
 * Adquirir membresía VIP (Ultra, Pro, Platinum, etc.) con saldo KOIN
 * Otorga badge especial, marco distintivo y permiso legal de descarga
 */
export async function buyVipMembershipAction(membershipId: string) {
  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  const rate = checkRateLimit({
    key: `wallet:vip:${session.user.id}`,
    limit: 15,
    windowMs: 5 * 60 * 1000,
  });
  if (!rate.allowed) {
    return { error: "Demasiadas solicitudes en poco tiempo. Espera un momento." };
  }

  const result = await buyVipMembership({
    userId: session.user.id,
    membershipId,
  });

  if ("error" in result) {
    return {
      error: result.error,
      needsRecharge: result.needsRecharge,
    };
  }

  revalidatePath("/cuenta");
  revalidatePath("/");

  return {
    success: true,
    message: result.message,
  };
}
