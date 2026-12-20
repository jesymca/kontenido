import type { Client } from "@libsql/client";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { db as defaultDb, client as defaultClient } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  auditLog,
  chatPasses,
  creatorSubscriptionPlans,
  messages,
  paymentMethods,
  payouts,
  posts,
  profiles,
  purchases,
  settings,
  subscriptions,
  users,
  vipMemberships,
  wallets,
  walletTransactions,
} from "@/lib/db/schema";
import { getCreatorCommissionTier } from "@/lib/commissions";
import { getDolarRates } from "@/lib/dolarapi";
import { isVenezuelanUser } from "@/lib/countries";
import { calculateUserLevel } from "@/lib/utils";

export type AppDb = LibSQLDatabase<typeof schema>;
type TxClient = Parameters<Parameters<AppDb["transaction"]>[0]>[0];

export interface LedgerContext {
  db?: AppDb;
  rawClient?: Client;
}

class LedgerAbortError extends Error {
  readonly payload: Record<string, unknown>;
  constructor(payload: Record<string, unknown>) {
    super(String(payload.error || "Ledger operation aborted"));
    this.payload = payload;
  }
}

export function roundKoin(value: number): number {
  return Math.round(value * 100) / 100;
}

export function validatePositiveFiniteAmount(
  raw: unknown,
  minAmount = 0.01,
  maxAmount = 1_000_000
): { ok: true; amount: number } | { ok: false; error: string } {
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(num) || num <= 0) {
    return { ok: false, error: "Ingresa un monto válido mayor a 0." };
  }
  const rounded = roundKoin(num);
  if (rounded < minAmount) {
    return { ok: false, error: `El monto mínimo permitido es ${minAmount.toFixed(2)} KOIN.` };
  }
  if (rounded > maxAmount) {
    return { ok: false, error: `El monto máximo permitido por operación es ${maxAmount.toLocaleString("en-US")} KOIN.` };
  }
  return { ok: true, amount: rounded };
}

const initializedClients = new WeakSet<object>();
const initializingClients = new WeakMap<object, Promise<void>>();

/**
 * Crea índices únicos e idempotentes en la base SQLite/LibSQL para proteger:
 * 1) Unicidad de TX Hash en recargas USDT (PENDING/CONFIRMED)
 * 2) Unicidad de compra de posts individuales
 * 3) Idempotencia por semana ISO del cron de payouts
 */
export async function ensureLedgerIndexes(rawClient: Client = defaultClient): Promise<void> {
  if (initializedClients.has(rawClient)) return;
  const inflight = initializingClients.get(rawClient);
  if (inflight) return inflight;

  const promise = (async () => {
    try {
      if (rawClient.protocol === "file") {
        await rawClient.execute(`PRAGMA journal_mode = WAL`).catch(() => {});
        await rawClient.execute(`PRAGMA synchronous = NORMAL`).catch(() => {});
        await rawClient.execute(`PRAGMA busy_timeout = 5000`).catch(() => {});
      }
      const statements = [
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_tx_topup_ref_active ON wallet_transactions(lower(trim(reference))) WHERE type = 'TOPUP_USDT' AND status IN ('PENDING', 'CONFIRMED') AND reference IS NOT NULL`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_purchases_unique_post_buyer ON purchases(buyer_id, item_type, item_id) WHERE item_type = 'POST' AND status = 'COMPLETED'`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_cron_week ON audit_log(entity, entity_id) WHERE entity = 'payouts_cron'`,
      ];
      for (const stmt of statements) {
        await rawClient.execute(stmt).catch((err) => {
          console.warn("Aviso creando índice de integridad en ledger:", err?.message || err);
        });
      }
      initializedClients.add(rawClient);
    } finally {
      initializingClients.delete(rawClient);
    }
  })();

  initializingClients.set(rawClient, promise);
  return promise;
}

function isSqliteBusyError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    code?: string;
    message?: string;
    cause?: { code?: string; message?: string };
  };
  const code = e.code || e.cause?.code || "";
  const msg = (e.message || e.cause?.message || "").toLowerCase();
  return (
    code === "SQLITE_BUSY" ||
    code === "SQLITE_LOCKED" ||
    msg.includes("database is locked") ||
    msg.includes("sqlite_busy")
  );
}

/**
 * Ejecuta una función dentro de una transacción inmediata de LibSQL con reintento ante contención SQLITE_BUSY.
 */
export async function runAtomicTx<T>(
  fn: (tx: TxClient) => Promise<T>,
  ctx?: LedgerContext
): Promise<T> {
  const database = ctx?.db ?? defaultDb;
  const rawClient = ctx?.rawClient ?? defaultClient;
  await ensureLedgerIndexes(rawClient);

  const maxAttempts = 20;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await database.transaction(fn);
    } catch (err) {
      if (err instanceof LedgerAbortError) {
        throw err;
      }
      if (isSqliteBusyError(err) && attempt < maxAttempts - 1) {
        const delayMs = 8 + Math.floor(Math.random() * 25) + attempt * 2;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }

  throw new Error("No se pudo completar la transacción atómica tras múltiples reintentos.");
}

async function ensureWalletInTx(tx: TxClient, userId: string, nowIso: string): Promise<void> {
  await tx
    .insert(wallets)
    .values({
      userId,
      balanceKoin: 0.0,
      totalSpentUsd: 0.0,
      totalEarnedKoin: 0.0,
      updatedAt: nowIso,
    })
    .onConflictDoNothing({ target: wallets.userId });
}

async function debitWalletAtomicInTx(
  tx: TxClient,
  userId: string,
  amount: number,
  nowIso: string
): Promise<boolean> {
  const safeAmount = roundKoin(amount);
  if (!Number.isFinite(safeAmount) || safeAmount <= 0) return false;

  const res = await tx
    .update(wallets)
    .set({
      balanceKoin: sql`ROUND(${wallets.balanceKoin} - ${safeAmount}, 2)`,
      updatedAt: nowIso,
    })
    .where(and(eq(wallets.userId, userId), sql`ROUND(${wallets.balanceKoin}, 2) >= ${safeAmount}`));

  return (res.rowsAffected ?? 0) === 1;
}

async function creditCreatorEarningsInTx(
  tx: TxClient,
  creatorId: string,
  amount: number,
  nowIso: string
): Promise<void> {
  const safeAmount = roundKoin(amount);
  if (!Number.isFinite(safeAmount) || safeAmount <= 0) return;

  await ensureWalletInTx(tx, creatorId, nowIso);
  await tx
    .update(wallets)
    .set({
      balanceKoin: sql`ROUND(${wallets.balanceKoin} + ${safeAmount}, 2)`,
      totalEarnedKoin: sql`ROUND(${wallets.totalEarnedKoin} + ${safeAmount}, 2)`,
      updatedAt: nowIso,
    })
    .where(eq(wallets.userId, creatorId));
}

async function getCreatorWithdrawableInTx(
  tx: TxClient,
  creatorId: string
): Promise<{
  balanceKoin: number;
  totalEarnedKoin: number;
  settledOrPendingPayoutsGross: number;
  unsettledEarnedKoin: number;
  withdrawableKoin: number;
}> {
  const wallet = await tx.query.wallets.findFirst({
    where: eq(wallets.userId, creatorId),
  });

  const balanceKoin = roundKoin(wallet?.balanceKoin ?? 0);
  const totalEarnedKoin = roundKoin(wallet?.totalEarnedKoin ?? 0);

  const payoutAgg = await tx
    .select({
      totalGross: sql<number>`COALESCE(SUM(${payouts.grossKoin}), 0)`,
    })
    .from(payouts)
    .where(
      and(
        eq(payouts.creatorId, creatorId),
        inArray(payouts.status, ["PENDING", "PROCESSING", "PAID"])
      )
    );

  const settledOrPendingPayoutsGross = roundKoin(Number(payoutAgg[0]?.totalGross ?? 0));
  const unsettledEarnedKoin = Math.max(0, roundKoin(totalEarnedKoin - settledOrPendingPayoutsGross));
  const withdrawableKoin = Math.max(0, Math.min(balanceKoin, unsettledEarnedKoin));

  return {
    balanceKoin,
    totalEarnedKoin,
    settledOrPendingPayoutsGross,
    unsettledEarnedKoin,
    withdrawableKoin,
  };
}

/**
 * Consulta de solo lectura del saldo retirable real de una creadora para la vista /panel/pagos.
 */
export async function getCreatorWithdrawableSummary(
  creatorId: string,
  ctx?: LedgerContext
) {
  const database = ctx?.db ?? defaultDb;
  const wallet = await database.query.wallets.findFirst({
    where: eq(wallets.userId, creatorId),
  });

  const balanceKoin = roundKoin(wallet?.balanceKoin ?? 0);
  const totalEarnedKoin = roundKoin(wallet?.totalEarnedKoin ?? 0);

  const payoutAgg = await database
    .select({
      totalGross: sql<number>`COALESCE(SUM(${payouts.grossKoin}), 0)`,
    })
    .from(payouts)
    .where(
      and(
        eq(payouts.creatorId, creatorId),
        inArray(payouts.status, ["PENDING", "PROCESSING", "PAID"])
      )
    );

  const settledOrPendingPayoutsGross = roundKoin(Number(payoutAgg[0]?.totalGross ?? 0));
  const unsettledEarnedKoin = Math.max(0, roundKoin(totalEarnedKoin - settledOrPendingPayoutsGross));
  const withdrawableKoin = Math.max(0, Math.min(balanceKoin, unsettledEarnedKoin));

  return {
    balanceKoin,
    totalEarnedKoin,
    settledOrPendingPayoutsGross,
    unsettledEarnedKoin,
    withdrawableKoin,
  };
}

function isSafeProofKey(userId: string, key: string | null): boolean {
  if (!key) return true;
  if (key.includes("..") || key.includes("\\") || key.startsWith("/") || /[\x00-\x1f]/.test(key)) {
    return false;
  }
  return key.startsWith(`creators/${userId}/`) || key.startsWith(`topups/${userId}/`);
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = e.code || e.cause?.code || "";
  const msg = (e.message || e.cause?.message || "").toLowerCase();
  return code.includes("SQLITE_CONSTRAINT") || msg.includes("unique constraint failed");
}

/**
 * Solicitar recarga USDT -> KOIN (PENDING).
 * Valida monto finito > 0, formato de TX Hash y unicidad contra TOPUP_USDT PENDING/CONFIRMED.
 */
export async function submitTopup(
  input: {
    userId: string;
    amountUsdtRaw: number | string;
    reference: string;
    proofKey?: string | null;
  },
  ctx?: LedgerContext
): Promise<{ success: true; txId: string; message: string } | { error: string }> {
  const amountCheck = validatePositiveFiniteAmount(input.amountUsdtRaw, 0.01, 1_000_000);
  if (!amountCheck.ok) {
    return { error: "Ingresa un monto válido en USDT mayor a 0." };
  }

  const ref = (input.reference || "").trim();
  if (!ref) {
    return { error: "El TX Hash de la transacción o comprobante es requerido." };
  }
  if (ref.length < 6 || ref.length > 128 || !/^[A-Za-z0-9._:/-]+$/.test(ref)) {
    return {
      error: "El TX Hash / referencia debe tener entre 6 y 128 caracteres válidos (sin espacios).",
    };
  }

  const proofKey = input.proofKey ? input.proofKey.trim() : null;
  if (!isSafeProofKey(input.userId, proofKey)) {
    return { error: "Clave de comprobante inválida." };
  }

  const amountUsdt = amountCheck.amount;
  const now = new Date().toISOString();
  const txId = crypto.randomUUID();

  try {
    return await runAtomicTx(async (tx) => {
      const user = await tx.query.users.findFirst({
        where: eq(users.id, input.userId),
      });
      if (!user || user.status === "SUSPENDED") {
        return { error: "Cuenta no autorizada o suspendida." };
      }

      const duplicate = await tx.query.walletTransactions.findFirst({
        where: and(
          eq(walletTransactions.type, "TOPUP_USDT"),
          inArray(walletTransactions.status, ["PENDING", "CONFIRMED"]),
          sql`lower(trim(${walletTransactions.reference})) = ${ref.toLowerCase()}`
        ),
      });

      if (duplicate) {
        return { error: "Este TX Hash o referencia ya fue registrado anteriormente." };
      }

      await tx.insert(walletTransactions).values({
        id: txId,
        userId: input.userId,
        type: "TOPUP_USDT",
        amountKoin: amountUsdt,
        amountUsdt,
        reference: ref,
        proofKey,
        status: "PENDING",
        notes: "Recarga USDT en espera de validación manual por SUPER_ADMIN",
        createdAt: now,
      });

      await tx.insert(auditLog).values({
        id: crypto.randomUUID(),
        actorId: input.userId,
        action: "TOPUP_SUBMITTED",
        entity: "wallet_transactions",
        entityId: txId,
        meta: JSON.stringify({ amountUsdt, reference: ref }),
        createdAt: now,
      });

      return {
        success: true as const,
        txId,
        message:
          "Solicitud de recarga enviada. El SUPER_ADMIN validará la transacción y acreditará tus KOIN.",
      };
    }, ctx);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return { error: "Este TX Hash o referencia ya fue registrado anteriormente." };
    }
    throw err;
  }
}

/**
 * Confirmar recarga USDT de forma atómica (solo PENDING -> CONFIRMED, acreditando 1 sola vez).
 */
export async function confirmTopup(
  input: { txId: string; adminId: string },
  ctx?: LedgerContext
): Promise<{ success: true; newLevel: number; balanceKoin: number } | { error: string }> {
  if (!input.txId?.trim()) {
    return { error: "Identificador de recarga inválido." };
  }

  const now = new Date().toISOString();

  try {
    return await runAtomicTx(async (tx) => {
      const admin = await tx.query.users.findFirst({
        where: eq(users.id, input.adminId),
      });
      if (!admin || admin.role !== "SUPER_ADMIN" || admin.status !== "ACTIVE") {
        return { error: "Acceso denegado: Se requieren permisos activos de SUPER_ADMIN." };
      }

      const txRecord = await tx.query.walletTransactions.findFirst({
        where: eq(walletTransactions.id, input.txId),
      });

      if (!txRecord || txRecord.type !== "TOPUP_USDT" || txRecord.status !== "PENDING") {
        return { error: "Transacción no encontrada o ya procesada." };
      }

      const amountKoin = roundKoin(txRecord.amountKoin);
      const amountUsdt = roundKoin(txRecord.amountUsdt ?? txRecord.amountKoin);
      if (!Number.isFinite(amountKoin) || amountKoin <= 0 || !Number.isFinite(amountUsdt) || amountUsdt <= 0) {
        return { error: "Monto de recarga inválido en el registro." };
      }

      const transition = await tx
        .update(walletTransactions)
        .set({
          status: "CONFIRMED",
          validatedBy: admin.id,
          confirmedAt: now,
        })
        .where(
          and(
            eq(walletTransactions.id, input.txId),
            eq(walletTransactions.type, "TOPUP_USDT"),
            eq(walletTransactions.status, "PENDING")
          )
        );

      if ((transition.rowsAffected ?? 0) !== 1) {
        return { error: "Transacción no encontrada o ya procesada." };
      }

      await ensureWalletInTx(tx, txRecord.userId, now);

      await tx
        .update(wallets)
        .set({
          balanceKoin: sql`ROUND(${wallets.balanceKoin} + ${amountKoin}, 2)`,
          totalSpentUsd: sql`ROUND(${wallets.totalSpentUsd} + ${amountUsdt}, 2)`,
          updatedAt: now,
        })
        .where(eq(wallets.userId, txRecord.userId));

      const updatedWallet = await tx.query.wallets.findFirst({
        where: eq(wallets.userId, txRecord.userId),
      });

      const newTotalSpent = updatedWallet?.totalSpentUsd ?? 0;
      const newLevel = calculateUserLevel(newTotalSpent);

      await tx
        .update(users)
        .set({
          level: newLevel,
          updatedAt: now,
        })
        .where(eq(users.id, txRecord.userId));

      await tx.insert(auditLog).values({
        id: crypto.randomUUID(),
        actorId: admin.id,
        action: "TOPUP_CONFIRMED",
        entity: "wallet_transactions",
        entityId: input.txId,
        meta: JSON.stringify({
          userId: txRecord.userId,
          amountKoin,
          amountUsdt,
          newLevel,
          reference: txRecord.reference,
        }),
        ipAddress: "127.0.0.1",
        createdAt: now,
      });

      return {
        success: true as const,
        newLevel,
        balanceKoin: roundKoin(updatedWallet?.balanceKoin ?? 0),
      };
    }, ctx);
  } catch (err) {
    if (err instanceof LedgerAbortError) {
      return err.payload as { error: string };
    }
    throw err;
  }
}

/**
 * Rechazar recarga USDT de forma atómica (solo PENDING -> REJECTED).
 */
export async function rejectTopup(
  input: { txId: string; adminId: string; notes?: string },
  ctx?: LedgerContext
): Promise<{ success: true } | { error: string }> {
  if (!input.txId?.trim()) {
    return { error: "Identificador de recarga inválido." };
  }

  const now = new Date().toISOString();
  const cleanNotes = input.notes?.trim() || "Comprobante inválido o fondos no recibidos.";

  return runAtomicTx(async (tx) => {
    const admin = await tx.query.users.findFirst({
      where: eq(users.id, input.adminId),
    });
    if (!admin || admin.role !== "SUPER_ADMIN" || admin.status !== "ACTIVE") {
      return { error: "Acceso denegado: Se requieren permisos activos de SUPER_ADMIN." };
    }

    const transition = await tx
      .update(walletTransactions)
      .set({
        status: "REJECTED",
        notes: cleanNotes,
        validatedBy: admin.id,
        confirmedAt: now,
      })
      .where(
        and(
          eq(walletTransactions.id, input.txId),
          eq(walletTransactions.type, "TOPUP_USDT"),
          eq(walletTransactions.status, "PENDING")
        )
      );

    if ((transition.rowsAffected ?? 0) !== 1) {
      return { error: "Transacción no encontrada o ya fue procesada." };
    }

    await tx.insert(auditLog).values({
      id: crypto.randomUUID(),
      actorId: admin.id,
      action: "TOPUP_REJECTED",
      entity: "wallet_transactions",
      entityId: input.txId,
      meta: JSON.stringify({ notes: cleanNotes }),
      ipAddress: "127.0.0.1",
      createdAt: now,
    });

    return { success: true as const };
  }, ctx);
}

/**
 * Adquirir membresía VIP con débito atómico y registro de compra + ledger.
 */
export async function buyVipMembership(
  input: { userId: string; membershipId: string },
  ctx?: LedgerContext
): Promise<
  | { success: true; message: string }
  | { error: string; needsRecharge?: boolean }
> {
  const now = new Date().toISOString();

  return runAtomicTx(async (tx) => {
    const buyer = await tx.query.users.findFirst({
      where: eq(users.id, input.userId),
    });
    if (!buyer || buyer.status === "SUSPENDED") {
      return { error: "Cuenta no autorizada o suspendida." };
    }

    const membership = await tx.query.vipMemberships.findFirst({
      where: eq(vipMemberships.id, input.membershipId),
    });
    if (!membership || membership.isActive === 0) {
      return { error: "Membresía VIP no disponible." };
    }

    const priceCheck = validatePositiveFiniteAmount(membership.priceKoin, 0.01, 1_000_000);
    if (!priceCheck.ok) {
      return { error: "Precio de membresía VIP inválido." };
    }
    const priceKoin = priceCheck.amount;

    const debited = await debitWalletAtomicInTx(tx, input.userId, priceKoin, now);
    if (!debited) {
      const buyerWallet = await tx.query.wallets.findFirst({
        where: eq(wallets.userId, input.userId),
      });
      return {
        error: `Saldo insuficiente. Necesitas ${priceKoin} KOIN. Tu saldo actual es ${buyerWallet?.balanceKoin?.toFixed(2) || "0.00"} KOIN.`,
        needsRecharge: true,
      };
    }

    await tx
      .update(users)
      .set({
        vipMembershipId: membership.id,
        allowDownload: membership.allowDownload,
        updatedAt: now,
      })
      .where(eq(users.id, input.userId));

    const purchaseId = crypto.randomUUID();
    await tx.insert(purchases).values({
      id: purchaseId,
      buyerId: input.userId,
      creatorId: null,
      itemType: "VIP_MEMBERSHIP",
      itemId: membership.id,
      priceKoin,
      status: "COMPLETED",
      createdAt: now,
    });

    await tx.insert(walletTransactions).values({
      id: crypto.randomUUID(),
      userId: input.userId,
      type: "VIP_MEMBERSHIP",
      amountKoin: -priceKoin,
      reference: `VIP_${membership.slug.toUpperCase()}_${purchaseId.slice(0, 6)}`,
      status: "CONFIRMED",
      notes: `Adquisición de Membresía VIP "${membership.name}"`,
      createdAt: now,
      confirmedAt: now,
    });

    await tx.insert(auditLog).values({
      id: crypto.randomUUID(),
      actorId: input.userId,
      action: "VIP_MEMBERSHIP_PURCHASED",
      entity: "vip_memberships",
      entityId: membership.id,
      meta: JSON.stringify({ purchaseId, priceKoin }),
      createdAt: now,
    });

    return {
      success: true as const,
      message: `¡Felicidades! Has activado la membresía VIP ${membership.name}. Ahora tienes tu distintivo y permisos especiales activados.`,
    };
  }, ctx);
}

/**
 * Suscribirse a un creador con débito atómico al comprador y abono simultáneo (balanceKoin + totalEarnedKoin) al creador.
 */
export async function subscribeToCreator(
  input: { subscriberId: string; creatorId: string; planId?: string },
  ctx?: LedgerContext
): Promise<
  | { success: true; durationDays: number; endsAt: string; subscriptionId: string }
  | { error: string; needsRecharge?: boolean }
> {
  if (input.subscriberId === input.creatorId) {
    return { error: "No puedes suscribirte a tu propio perfil." };
  }

  const now = new Date();
  const startsAt = now.toISOString();

  return runAtomicTx(async (tx) => {
    const [subscriber, creator] = await Promise.all([
      tx.query.users.findFirst({ where: eq(users.id, input.subscriberId) }),
      tx.query.users.findFirst({ where: eq(users.id, input.creatorId) }),
    ]);

    if (!subscriber || subscriber.status === "SUSPENDED") {
      return { error: "Tu cuenta no está habilitada para realizar compras." };
    }

    if (!creator || creator.status === "SUSPENDED" || (creator.role !== "CREATOR" && creator.role !== "SUPER_ADMIN")) {
      return { error: "Perfil de creadora no disponible." };
    }

    const activeSub = await tx.query.subscriptions.findFirst({
      where: and(
        eq(subscriptions.subscriberId, input.subscriberId),
        eq(subscriptions.creatorId, input.creatorId),
        eq(subscriptions.status, "ACTIVE"),
        gt(subscriptions.endsAt, startsAt)
      ),
    });

    if (activeSub) {
      return { error: "Ya tienes una suscripción activa con esta creadora." };
    }

    let rawPrice = 0;
    let durationDays = 30;
    let planName = "Suscripción 30 días";

    if (input.planId) {
      const plan = await tx.query.creatorSubscriptionPlans.findFirst({
        where: and(
          eq(creatorSubscriptionPlans.id, input.planId),
          eq(creatorSubscriptionPlans.creatorId, input.creatorId),
          eq(creatorSubscriptionPlans.isActive, 1)
        ),
      });
      if (!plan) {
        return { error: "Plan de suscripción no encontrado o inactivo." };
      }
      rawPrice = plan.priceKoin;
      durationDays = plan.durationDays;
      planName = plan.name;
    } else {
      const creatorProfile = await tx.query.profiles.findFirst({
        where: eq(profiles.userId, input.creatorId),
      });
      if (!creatorProfile) {
        return { error: "Perfil de creadora no encontrado." };
      }
      rawPrice = creatorProfile.subscriptionPriceKoin;
    }

    const priceCheck = validatePositiveFiniteAmount(rawPrice, 0.01, 100_000);
    if (!priceCheck.ok) {
      return { error: "El precio de suscripción configurado no es válido." };
    }
    if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
      return { error: "La duración del plan de suscripción es inválida." };
    }

    const priceKoin = priceCheck.amount;
    const endsAt = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000).toISOString();

    const debited = await debitWalletAtomicInTx(tx, input.subscriberId, priceKoin, startsAt);
    if (!debited) {
      const buyerWallet = await tx.query.wallets.findFirst({
        where: eq(wallets.userId, input.subscriberId),
      });
      return {
        error: `Saldo insuficiente. Necesitas ${priceKoin.toFixed(2)} KOIN. Tu saldo es ${buyerWallet?.balanceKoin?.toFixed(2) || "0.00"} KOIN.`,
        needsRecharge: true,
      };
    }

    await creditCreatorEarningsInTx(tx, input.creatorId, priceKoin, startsAt);

    const subId = crypto.randomUUID();
    await tx.insert(subscriptions).values({
      id: subId,
      subscriberId: input.subscriberId,
      creatorId: input.creatorId,
      planId: input.planId || null,
      durationDays,
      priceKoinSnapshot: priceKoin,
      startsAt,
      endsAt,
      autoRenew: 1,
      status: "ACTIVE",
      createdAt: startsAt,
    });

    await tx.insert(walletTransactions).values([
      {
        id: crypto.randomUUID(),
        userId: input.subscriberId,
        type: "SUBSCRIPTION",
        amountKoin: -priceKoin,
        reference: `SUB_${subId.slice(0, 8)}`,
        status: "CONFIRMED",
        notes: `${planName} (${durationDays} días) a @${creator.username}`,
        createdAt: startsAt,
        confirmedAt: startsAt,
      },
      {
        id: crypto.randomUUID(),
        userId: input.creatorId,
        type: "CONVERSION",
        amountKoin: priceKoin,
        reference: `EARN_SUB_${subId.slice(0, 8)}`,
        status: "CONFIRMED",
        notes: `Ingreso por suscripción de @${subscriber.username} (${planName})`,
        createdAt: startsAt,
        confirmedAt: startsAt,
      },
    ]);

    return { success: true as const, durationDays, endsAt, subscriptionId: subId };
  }, ctx);
}

/**
 * Comprar un post PPV individual de forma atómica, acreditando balanceKoin + totalEarnedKoin a la creadora.
 */
export async function buyPost(
  input: { buyerId: string; postId: string },
  ctx?: LedgerContext
): Promise<
  | { success: true; message?: string; alreadyPurchased?: boolean }
  | { error: string; needsRecharge?: boolean }
> {
  const now = new Date().toISOString();

  try {
    return await runAtomicTx(async (tx) => {
      const buyer = await tx.query.users.findFirst({
        where: eq(users.id, input.buyerId),
      });
      if (!buyer || buyer.status === "SUSPENDED") {
        return { error: "Tu cuenta no está habilitada para realizar compras." };
      }

      const post = await tx.query.posts.findFirst({
        where: eq(posts.id, input.postId),
      });

      if (!post || post.isDeleted === 1) {
        return { error: "Publicación no encontrada." };
      }
      if (post.status !== "APPROVED") {
        return { error: "Esta publicación no está disponible para la venta." };
      }
      if (post.creatorId === input.buyerId) {
        return { error: "Eres el autor de esta publicación." };
      }

      const creator = await tx.query.users.findFirst({
        where: eq(users.id, post.creatorId),
      });
      if (!creator || creator.status === "SUSPENDED") {
        return { error: "La creadora de esta publicación no está disponible." };
      }

      if (post.isPublicTeaser === 1) {
        return { error: "Esta publicación es una muestra gratuita y no requiere compra." };
      }

      const priceCheck = validatePositiveFiniteAmount(post.priceKoin, 0.01, 100_000);
      if (!priceCheck.ok) {
        return { error: "Esta publicación no tiene un precio PPV válido para compra individual." };
      }
      const priceKoin = priceCheck.amount;

      const existingPurchase = await tx.query.purchases.findFirst({
        where: and(
          eq(purchases.buyerId, input.buyerId),
          eq(purchases.itemType, "POST"),
          eq(purchases.itemId, input.postId),
          eq(purchases.status, "COMPLETED")
        ),
      });
      if (existingPurchase) {
        return {
          success: true as const,
          alreadyPurchased: true,
          message: "Ya habías adquirido este contenido.",
        };
      }

      const debited = await debitWalletAtomicInTx(tx, input.buyerId, priceKoin, now);
      if (!debited) {
        const buyerWallet = await tx.query.wallets.findFirst({
          where: eq(wallets.userId, input.buyerId),
        });
        return {
          error: `Saldo insuficiente. Requiere ${priceKoin.toFixed(2)} KOIN. Tu saldo es ${buyerWallet?.balanceKoin?.toFixed(2) || "0.00"} KOIN.`,
          needsRecharge: true,
        };
      }

      await creditCreatorEarningsInTx(tx, post.creatorId, priceKoin, now);

      const purchaseId = crypto.randomUUID();
      await tx.insert(purchases).values({
        id: purchaseId,
        buyerId: input.buyerId,
        creatorId: post.creatorId,
        itemType: "POST",
        itemId: input.postId,
        priceKoin,
        status: "COMPLETED",
        createdAt: now,
      });

      await tx.insert(walletTransactions).values([
        {
          id: crypto.randomUUID(),
          userId: input.buyerId,
          type: "PURCHASE",
          amountKoin: -priceKoin,
          reference: `POST_${input.postId.slice(0, 8)}_${purchaseId.slice(0, 6)}`,
          status: "CONFIRMED",
          notes: `Compra de post "${post.title}"`,
          createdAt: now,
          confirmedAt: now,
        },
        {
          id: crypto.randomUUID(),
          userId: post.creatorId,
          type: "CONVERSION",
          amountKoin: priceKoin,
          reference: `EARN_POST_${input.postId.slice(0, 8)}_${purchaseId.slice(0, 6)}`,
          status: "CONFIRMED",
          notes: `Venta de post "${post.title}" a @${buyer.username}`,
          createdAt: now,
          confirmedAt: now,
        },
      ]);

      return { success: true as const };
    }, ctx);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return {
        success: true,
        alreadyPurchased: true,
        message: "Ya habías adquirido este contenido.",
      };
    }
    throw err;
  }
}

/**
 * Adquirir pase de chat de forma atómica, acreditando balanceKoin + totalEarnedKoin a la creadora.
 */
export async function purchaseChatAccess(
  input: { buyerId: string; creatorId: string },
  ctx?: LedgerContext
): Promise<
  | {
      success: true;
      alreadyActive?: boolean;
      passId?: string;
      endsAt: string;
      durationHours?: number;
      creatorUsername?: string;
    }
  | { error: string; needsRecharge?: boolean }
> {
  if (input.buyerId === input.creatorId) {
    return { error: "No puedes comprar acceso al chat contigo mismo." };
  }

  const now = new Date();
  const nowIso = now.toISOString();

  return runAtomicTx(async (tx) => {
    const [buyer, creator] = await Promise.all([
      tx.query.users.findFirst({ where: eq(users.id, input.buyerId) }),
      tx.query.users.findFirst({
        where: eq(users.id, input.creatorId),
        with: { profile: true },
      }),
    ]);

    if (!buyer || buyer.status === "SUSPENDED") {
      return { error: "Tu cuenta no está habilitada para realizar compras." };
    }
    if (!creator || creator.status === "SUSPENDED" || (creator.role !== "CREATOR" && creator.role !== "SUPER_ADMIN")) {
      return { error: "Creadora no encontrada o no disponible." };
    }

    const activePass = await tx.query.chatPasses.findFirst({
      where: and(
        eq(chatPasses.buyerId, input.buyerId),
        eq(chatPasses.creatorId, input.creatorId),
        eq(chatPasses.status, "ACTIVE"),
        gt(chatPasses.endsAt, nowIso)
      ),
    });

    if (activePass) {
      return {
        success: true as const,
        alreadyActive: true,
        endsAt: activePass.endsAt,
        creatorUsername: creator.username,
      };
    }

    const rawPrice = creator.profile?.chatPriceKoin ?? 5.0;
    const durationHours = creator.profile?.chatDurationHours ?? 168;
    const priceCheck = validatePositiveFiniteAmount(rawPrice, 0.01, 100_000);
    if (!priceCheck.ok) {
      return { error: "La tarifa de chat configurada no es válida." };
    }
    if (!Number.isInteger(durationHours) || durationHours < 1 || durationHours > 24 * 365) {
      return { error: "La duración de chat configurada no es válida." };
    }

    const priceKoin = priceCheck.amount;
    const debited = await debitWalletAtomicInTx(tx, input.buyerId, priceKoin, nowIso);
    if (!debited) {
      const buyerWallet = await tx.query.wallets.findFirst({
        where: eq(wallets.userId, input.buyerId),
      });
      return {
        error: `Saldo insuficiente. Necesitas ${priceKoin.toFixed(2)} KOIN para habilitar el chat. Tu saldo actual es ${(buyerWallet?.balanceKoin ?? 0).toFixed(2)} KOIN.`,
        needsRecharge: true,
      };
    }

    await creditCreatorEarningsInTx(tx, input.creatorId, priceKoin, nowIso);

    const endsAt = new Date(now.getTime() + durationHours * 60 * 60 * 1000).toISOString();
    const passId = crypto.randomUUID();

    await tx.insert(chatPasses).values({
      id: passId,
      buyerId: input.buyerId,
      creatorId: input.creatorId,
      priceKoinSnapshot: priceKoin,
      durationHours,
      startsAt: nowIso,
      endsAt,
      status: "ACTIVE",
      createdAt: nowIso,
    });

    await tx.insert(purchases).values({
      id: crypto.randomUUID(),
      buyerId: input.buyerId,
      creatorId: input.creatorId,
      itemType: "CHAT_ACCESS",
      itemId: passId,
      priceKoin,
      status: "COMPLETED",
      createdAt: nowIso,
    });

    await tx.insert(walletTransactions).values([
      {
        id: crypto.randomUUID(),
        userId: input.buyerId,
        type: "PURCHASE",
        amountKoin: -priceKoin,
        reference: `CHAT_${passId.slice(0, 8)}`,
        status: "CONFIRMED",
        notes: `Pase de chat con @${creator.username} (${durationHours}h)`,
        createdAt: nowIso,
        confirmedAt: nowIso,
      },
      {
        id: crypto.randomUUID(),
        userId: input.creatorId,
        type: "CONVERSION",
        amountKoin: priceKoin,
        reference: `EARN_CHAT_${passId.slice(0, 8)}`,
        status: "CONFIRMED",
        notes: `Ingreso por pase de chat de @${buyer.username} (${durationHours}h)`,
        createdAt: nowIso,
        confirmedAt: nowIso,
      },
    ]);

    return {
      success: true as const,
      passId,
      endsAt,
      durationHours,
      creatorUsername: creator.username,
    };
  }, ctx);
}

/**
 * Desbloquear un mensaje PPV de forma estrictamente atómica e idempotente (guarda WHERE is_unlocked = 0).
 */
export async function unlockMessage(
  input: { buyerId: string; messageId: string },
  ctx?: LedgerContext
): Promise<
  | {
      success: true;
      alreadyUnlocked?: boolean;
      messageRow: typeof messages.$inferSelect & {
        media?: (typeof schema.messageMedia.$inferSelect)[];
      };
    }
  | { error: string; needsRecharge?: boolean }
> {
  const nowIso = new Date().toISOString();

  try {
    return await runAtomicTx(async (tx) => {
      const buyer = await tx.query.users.findFirst({
        where: eq(users.id, input.buyerId),
      });
      if (!buyer || buyer.status === "SUSPENDED") {
        return { error: "Tu cuenta no está habilitada para desbloquear contenido." };
      }

      const msg = await tx.query.messages.findFirst({
        where: eq(messages.id, input.messageId),
        with: { media: true },
      });

      if (!msg) {
        return { error: "Mensaje no encontrado." };
      }
      if (msg.receiverId !== input.buyerId) {
        return { error: "No tienes permiso para desbloquear este mensaje." };
      }
      if (msg.priceKoin <= 0 || msg.isUnlocked === 1) {
        return {
          success: true as const,
          alreadyUnlocked: true,
          messageRow: msg,
        };
      }

      const priceCheck = validatePositiveFiniteAmount(msg.priceKoin, 0.01, 100_000);
      if (!priceCheck.ok) {
        return { error: "El precio PPV del mensaje es inválido." };
      }
      const priceKoin = priceCheck.amount;

      // Reclamar atómicamente el estado bloqueado (is_unlocked = 0 -> 1)
      const claimed = await tx
        .update(messages)
        .set({ isUnlocked: 1 })
        .where(
          and(
            eq(messages.id, input.messageId),
            eq(messages.receiverId, input.buyerId),
            eq(messages.isUnlocked, 0),
            sql`${messages.priceKoin} > 0`
          )
        );

      if ((claimed.rowsAffected ?? 0) !== 1) {
        const refreshed = await tx.query.messages.findFirst({
          where: eq(messages.id, input.messageId),
          with: { media: true },
        });
        if (refreshed && refreshed.isUnlocked === 1) {
          return {
            success: true as const,
            alreadyUnlocked: true,
            messageRow: refreshed,
          };
        }
        return { error: "No se pudo desbloquear el mensaje." };
      }

      const debited = await debitWalletAtomicInTx(tx, input.buyerId, priceKoin, nowIso);
      if (!debited) {
        const buyerWallet = await tx.query.wallets.findFirst({
          where: eq(wallets.userId, input.buyerId),
        });
        throw new LedgerAbortError({
          error: `Saldo insuficiente. Necesitas ${priceKoin.toFixed(2)} KOIN. Tu saldo es ${(buyerWallet?.balanceKoin ?? 0).toFixed(2)} KOIN.`,
          needsRecharge: true,
        });
      }

      await creditCreatorEarningsInTx(tx, msg.senderId, priceKoin, nowIso);

      await tx.insert(purchases).values({
        id: crypto.randomUUID(),
        buyerId: input.buyerId,
        creatorId: msg.senderId,
        itemType: "MESSAGE_PPV",
        itemId: input.messageId,
        priceKoin,
        status: "COMPLETED",
        createdAt: nowIso,
      });

      await tx.insert(walletTransactions).values([
        {
          id: crypto.randomUUID(),
          userId: input.buyerId,
          type: "PURCHASE",
          amountKoin: -priceKoin,
          reference: `MSG_${input.messageId.slice(0, 8)}`,
          status: "CONFIRMED",
          notes: `Desbloqueo de contenido en chat (${priceKoin} KOIN)`,
          createdAt: nowIso,
          confirmedAt: nowIso,
        },
        {
          id: crypto.randomUUID(),
          userId: msg.senderId,
          type: "CONVERSION",
          amountKoin: priceKoin,
          reference: `EARN_MSG_${input.messageId.slice(0, 8)}`,
          status: "CONFIRMED",
          notes: `Ingreso por PPV en chat de @${buyer.username}`,
          createdAt: nowIso,
          confirmedAt: nowIso,
        },
      ]);

      return {
        success: true as const,
        messageRow: { ...msg, isUnlocked: 1 },
      };
    }, ctx);
  } catch (err) {
    if (err instanceof LedgerAbortError) {
      return err.payload as { error: string; needsRecharge?: boolean };
    }
    throw err;
  }
}

/**
 * Solicitud manual de retiro de creadora con débito atómico, verificación KYC y protección contra doble retiro.
 */
export async function requestCreatorPayout(
  input: {
    userId: string;
    amountKoinRaw: number | string;
    paymentMethodId: string;
    tasaParaleloOverride?: number;
  },
  ctx?: LedgerContext
): Promise<
  | {
      success: true;
      message: string;
      payoutId: string;
      amountVes: number | null;
      netKoin: number;
      feeKoin: number;
      feePct: number;
      tasaParalelo: number | null;
      creatorEmail: string | null;
      creatorUsername: string;
      method: typeof paymentMethods.$inferSelect & { bank?: typeof schema.banks.$inferSelect | null };
    }
  | { error: string }
> {
  const amountCheck = validatePositiveFiniteAmount(input.amountKoinRaw, 5, 1_000_000);
  if (!amountCheck.ok) {
    return {
      error: amountCheck.error.includes("mínimo")
        ? "El monto mínimo para solicitar retiro es de 5.00 KOIN."
        : "Por favor ingresa un monto válido a retirar.",
    };
  }
  const amountKoin = amountCheck.amount;

  const paymentMethodId = (input.paymentMethodId || "").trim();
  if (!paymentMethodId) {
    return { error: "Debes seleccionar un método de cobro configurado." };
  }

  const database = ctx?.db ?? defaultDb;

  // Pre-lecturas para validar y consultar DolarAPI fuera de la transacción de escritura
  const [preUser, preMethod, allSettings] = await Promise.all([
    database.query.users.findFirst({ where: eq(users.id, input.userId) }),
    database.query.paymentMethods.findFirst({
      where: and(
        eq(paymentMethods.id, paymentMethodId),
        eq(paymentMethods.creatorId, input.userId)
      ),
      with: { bank: true },
    }),
    database.query.settings.findMany(),
  ]);

  if (!preUser || (preUser.role !== "CREATOR" && preUser.role !== "SUPER_ADMIN")) {
    return { error: "No autorizado. Solo creadoras de contenido pueden solicitar retiros." };
  }
  if (preUser.status !== "ACTIVE") {
    return { error: "Tu cuenta debe estar activa para solicitar retiros." };
  }
  if (preUser.role !== "SUPER_ADMIN" && preUser.kycStatus !== "APPROVED") {
    return {
      error:
        "Debes completar y aprobar tu verificación de identidad (KYC) antes de solicitar retiros.",
    };
  }
  if (!preMethod || preMethod.isActive !== 1) {
    return { error: "El método de cobro seleccionado no es válido o está inactivo." };
  }

  const isVenezuela = isVenezuelanUser(preUser.country);
  const isCryptoMethod = preMethod.type === "BINANCE" || preMethod.type === "USDT_WALLET";
  if (!isVenezuela && !isCryptoMethod) {
    return {
      error:
        "Para cuentas internacionales fuera de Venezuela, el retiro debe realizarse mediante Binance o Wallet USDT.",
    };
  }

  const settingsMap = new Map(allSettings.map((s) => [s.key, s.value]));
  const fallbackRate = parseFloat(settingsMap.get("fallback_usd_ves_rate") || "1030.88");

  let externalRate: number | null = null;
  if (isVenezuela && (!isCryptoMethod || preMethod.type === "BINANCE")) {
    if (
      typeof input.tasaParaleloOverride === "number" &&
      Number.isFinite(input.tasaParaleloOverride) &&
      input.tasaParaleloOverride > 0
    ) {
      externalRate = input.tasaParaleloOverride;
    } else {
      const dolarInfo = await getDolarRates(fallbackRate);
      externalRate = dolarInfo.paralelo;
    }
  }

  const now = new Date().toISOString();
  const payoutId = crypto.randomUUID();

  return runAtomicTx(async (tx) => {
    const [currentUser, method] = await Promise.all([
      tx.query.users.findFirst({ where: eq(users.id, input.userId) }),
      tx.query.paymentMethods.findFirst({
        where: and(
          eq(paymentMethods.id, paymentMethodId),
          eq(paymentMethods.creatorId, input.userId)
        ),
        with: { bank: true },
      }),
    ]);

    if (!currentUser || currentUser.status !== "ACTIVE") {
      return { error: "Tu cuenta no está activa para solicitar retiros." };
    }
    if (currentUser.role !== "SUPER_ADMIN" && currentUser.kycStatus !== "APPROVED") {
      return {
        error:
          "Debes completar y aprobar tu verificación de identidad (KYC) antes de solicitar retiros.",
      };
    }
    if (!method || method.isActive !== 1) {
      return { error: "El método de cobro seleccionado no es válido o está inactivo." };
    }

    const summary = await getCreatorWithdrawableInTx(tx, input.userId);
    if (summary.withdrawableKoin < amountKoin) {
      return {
        error: `Saldo insuficiente. Tu saldo disponible para retirar es de ${summary.withdrawableKoin.toFixed(2)} KOIN.`,
      };
    }

    const debited = await debitWalletAtomicInTx(tx, input.userId, amountKoin, now);
    if (!debited) {
      return {
        error: `Saldo insuficiente. Tu saldo disponible para retirar es de ${summary.balanceKoin.toFixed(2)} KOIN.`,
      };
    }

    const tierInfo = getCreatorCommissionTier(
      summary.totalEarnedKoin,
      settingsMap,
      currentUser.level
    );
    const feeKoin = roundKoin((amountKoin * tierInfo.feePct) / 100);
    const netKoin = Math.max(0, roundKoin(amountKoin - feeKoin));

    const tasaParalelo = externalRate;
    const amountVes = tasaParalelo !== null ? roundKoin(netKoin * tasaParalelo) : null;

    await tx.insert(payouts).values({
      id: payoutId,
      creatorId: input.userId,
      periodStart: now,
      periodEnd: now,
      grossKoin: amountKoin,
      feeKoin,
      netKoin,
      feePct: tierInfo.feePct,
      usdRateVes: tasaParalelo,
      amountVes,
      paymentMethodId,
      status: "PENDING",
      createdAt: now,
    });

    const txNotes =
      amountVes !== null && tasaParalelo !== null
        ? `Retiro en Bolívares en espera. Tasa Paralelo: Bs. ${tasaParalelo.toFixed(2)} / USD. Esperado en banco: Bs. ${amountVes.toLocaleString("es-VE", { minimumFractionDigits: 2 })}`
        : `Retiro directo en USDT en espera. Neto a recibir: $${netKoin.toFixed(2)} USDT (${method.type === "USDT_WALLET" ? method.usdtNetwork || "USDT" : "Binance"})`;

    await tx.insert(walletTransactions).values({
      id: crypto.randomUUID(),
      userId: input.userId,
      type: "CREATOR_PAYOUT",
      amountKoin: -amountKoin,
      amountUsdt: netKoin,
      reference: `RETIRO-${payoutId.slice(0, 8).toUpperCase()}`,
      status: "CONFIRMED",
      notes: txNotes,
      createdAt: now,
      confirmedAt: now,
    });

    await tx.insert(auditLog).values({
      id: crypto.randomUUID(),
      actorId: input.userId,
      action: "PAYOUT_REQUESTED",
      entity: "payouts",
      entityId: payoutId,
      meta: JSON.stringify({
        grossKoin: amountKoin,
        feeKoin,
        netKoin,
        feePct: tierInfo.feePct,
        amountVes,
        tasaParalelo,
        paymentMethodId,
      }),
      createdAt: now,
    });

    return {
      success: true as const,
      message:
        amountVes !== null
          ? `Solicitud de retiro enviada exitosamente. Tu solicitud está EN ESPERA de liquidación por el Administrador. Recibirás aproximadamente Bs. ${amountVes.toLocaleString("es-VE", { minimumFractionDigits: 2 })} en tu cuenta bancaria.`
          : `Solicitud de retiro en USDT enviada exitosamente. Tu solicitud está EN ESPERA de liquidación por el Administrador. Recibirás $${netKoin.toFixed(2)} USDT en tu cuenta configurada.`,
      payoutId,
      amountVes,
      netKoin,
      feeKoin,
      feePct: tierInfo.feePct,
      tasaParalelo,
      creatorEmail: currentUser.email ?? null,
      creatorUsername: currentUser.username,
      method,
    };
  }, ctx);
}

/**
 * Procesar / liquidar payout pendiente de forma atómica (PENDING | PROCESSING -> PAID).
 */
export async function processPayout(
  input: {
    payoutId: string;
    adminId: string;
    paymentMethodId?: string | null;
    transactionRef: string;
    proofKey?: string | null;
  },
  ctx?: LedgerContext
): Promise<
  | {
      success: true;
      payout: typeof payouts.$inferSelect;
      paidAt: string;
      finalPaymentMethodId: string | null;
    }
  | { error: string }
> {
  const payoutId = (input.payoutId || "").trim();
  const transactionRef = (input.transactionRef || "").trim();
  const proofKey = (input.proofKey || "").trim() || "proof_confirmed";

  if (!payoutId) {
    return { error: "Identificador de liquidación inválido." };
  }
  if (!transactionRef || transactionRef.length < 3 || transactionRef.length > 128) {
    return { error: "El número de transferencia o referencia bancaria es obligatorio." };
  }

  const now = new Date().toISOString();

  return runAtomicTx(async (tx) => {
    const admin = await tx.query.users.findFirst({
      where: eq(users.id, input.adminId),
    });
    if (!admin || admin.role !== "SUPER_ADMIN" || admin.status !== "ACTIVE") {
      return { error: "Acceso denegado: Se requieren permisos activos de SUPER_ADMIN." };
    }

    const existingPayout = await tx.query.payouts.findFirst({
      where: eq(payouts.id, payoutId),
    });
    if (!existingPayout) {
      return { error: "La liquidación no fue encontrada." };
    }
    if (existingPayout.status !== "PENDING" && existingPayout.status !== "PROCESSING") {
      return { error: "Esta liquidación ya fue procesada o rechazada anteriormente." };
    }

    let finalPaymentMethodId = existingPayout.paymentMethodId || null;
    const requestedMethodId = input.paymentMethodId?.trim();
    if (requestedMethodId && requestedMethodId !== existingPayout.paymentMethodId) {
      const method = await tx.query.paymentMethods.findFirst({
        where: and(
          eq(paymentMethods.id, requestedMethodId),
          eq(paymentMethods.creatorId, existingPayout.creatorId),
          eq(paymentMethods.isActive, 1)
        ),
      });
      if (!method) {
        return { error: "El método de pago indicado no pertenece a la creadora o está inactivo." };
      }
      finalPaymentMethodId = method.id;
    }

    const transition = await tx
      .update(payouts)
      .set({
        status: "PAID",
        paymentMethodId: finalPaymentMethodId,
        paidBy: admin.id,
        paidAt: now,
        transactionRef,
        proofKey,
      })
      .where(
        and(
          eq(payouts.id, payoutId),
          inArray(payouts.status, ["PENDING", "PROCESSING"])
        )
      );

    if ((transition.rowsAffected ?? 0) !== 1) {
      return { error: "Esta liquidación ya fue procesada o rechazada anteriormente." };
    }

    await tx.insert(auditLog).values({
      id: crypto.randomUUID(),
      actorId: admin.id,
      action: "PAYOUT_PROCESSED",
      entity: "payouts",
      entityId: payoutId,
      meta: JSON.stringify({
        creatorId: existingPayout.creatorId,
        grossKoin: existingPayout.grossKoin,
        netKoin: existingPayout.netKoin,
        transactionRef,
        finalPaymentMethodId,
      }),
      ipAddress: "127.0.0.1",
      createdAt: now,
    });

    return {
      success: true as const,
      payout: existingPayout,
      paidAt: now,
      finalPaymentMethodId,
    };
  }, ctx);
}

/**
 * Rechazar / fallar un payout pendiente y reembolsar atómicamente el grossKoin a la billetera de la creadora.
 */
export async function rejectPayout(
  input: { payoutId: string; adminId: string; reason?: string },
  ctx?: LedgerContext
): Promise<{ success: true; refundedKoin: number } | { error: string }> {
  const payoutId = (input.payoutId || "").trim();
  const reason = (input.reason || "").trim() || "Solicitud de retiro rechazada por administración.";

  if (!payoutId) {
    return { error: "Identificador de liquidación inválido." };
  }

  const now = new Date().toISOString();

  return runAtomicTx(async (tx) => {
    const admin = await tx.query.users.findFirst({
      where: eq(users.id, input.adminId),
    });
    if (!admin || admin.role !== "SUPER_ADMIN" || admin.status !== "ACTIVE") {
      return { error: "Acceso denegado: Se requieren permisos activos de SUPER_ADMIN." };
    }

    const existingPayout = await tx.query.payouts.findFirst({
      where: eq(payouts.id, payoutId),
    });
    if (!existingPayout) {
      return { error: "La liquidación no fue encontrada." };
    }
    if (existingPayout.status !== "PENDING" && existingPayout.status !== "PROCESSING") {
      return { error: "Solo se pueden rechazar liquidaciones en estado PENDING o PROCESSING." };
    }

    const transition = await tx
      .update(payouts)
      .set({
        status: "FAILED",
        paidBy: admin.id,
        paidAt: now,
        transactionRef: reason.slice(0, 128),
      })
      .where(
        and(
          eq(payouts.id, payoutId),
          inArray(payouts.status, ["PENDING", "PROCESSING"])
        )
      );

    if ((transition.rowsAffected ?? 0) !== 1) {
      return { error: "La liquidación ya fue procesada." };
    }

    const refundAmount = roundKoin(existingPayout.grossKoin);
    await ensureWalletInTx(tx, existingPayout.creatorId, now);
    await tx
      .update(wallets)
      .set({
        balanceKoin: sql`ROUND(${wallets.balanceKoin} + ${refundAmount}, 2)`,
        updatedAt: now,
      })
      .where(eq(wallets.userId, existingPayout.creatorId));

    await tx.insert(walletTransactions).values({
      id: crypto.randomUUID(),
      userId: existingPayout.creatorId,
      type: "REFUND",
      amountKoin: refundAmount,
      reference: `REFUND-${payoutId.slice(0, 8).toUpperCase()}`,
      status: "CONFIRMED",
      notes: `Reembolso de retiro rechazado: ${reason}`,
      validatedBy: admin.id,
      createdAt: now,
      confirmedAt: now,
    });

    await tx.insert(auditLog).values({
      id: crypto.randomUUID(),
      actorId: admin.id,
      action: "PAYOUT_REJECTED",
      entity: "payouts",
      entityId: payoutId,
      meta: JSON.stringify({
        creatorId: existingPayout.creatorId,
        refundedKoin: refundAmount,
        reason,
      }),
      ipAddress: "127.0.0.1",
      createdAt: now,
    });

    return { success: true as const, refundedKoin: refundAmount };
  }, ctx);
}

/**
 * Calcula clave de semana ISO UTC (ej. "2026-W51") e inicio/fin de la semana para idempotencia del cron.
 */
export function getIsoWeekWindow(now: Date): {
  weekKey: string;
  periodStart: string;
  periodEnd: string;
} {
  const utc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const weekKey = `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;

  const periodEnd = now.toISOString();
  const periodStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  return { weekKey, periodStart, periodEnd };
}

/**
 * Cron semanal de liquidación:
 * - Idempotente por semana ISO (`payouts_cron` / `cron_week_<YYYY-Www>`)
 * - Liquida únicamente el saldo retirable pendiente (evita doble liquidación con retiros manuales)
 * - Debita atómicamente `balanceKoin` y registra `CREATOR_PAYOUT`
 * - NUNCA resetea `totalEarnedKoin` (preserva historial para tramos de comisión)
 */
export async function runWeeklyPayouts(
  options?: { now?: Date; tasaParaleloOverride?: number },
  ctx?: LedgerContext
): Promise<{
  success: true;
  alreadyExecuted: boolean;
  weekKey: string;
  payoutsCreated: number;
  tasaParalelo: number;
}> {
  const now = options?.now ?? new Date();
  const { weekKey, periodStart, periodEnd } = getIsoWeekWindow(now);
  const database = ctx?.db ?? defaultDb;

  const allSettings = await database.query.settings.findMany();
  const settingsMap = new Map(allSettings.map((s) => [s.key, s.value]));
  const fallbackRate = parseFloat(settingsMap.get("fallback_usd_ves_rate") || "1030.88");

  let tasaParalelo: number;
  if (
    typeof options?.tasaParaleloOverride === "number" &&
    Number.isFinite(options.tasaParaleloOverride) &&
    options.tasaParaleloOverride > 0
  ) {
    tasaParalelo = options.tasaParaleloOverride;
  } else {
    const dolarInfo = await getDolarRates(fallbackRate);
    tasaParalelo = dolarInfo.paralelo;
  }

  try {
    return await runAtomicTx(async (tx) => {
      const cronEntityId = `cron_week_${weekKey}`;
      const existingRun = await tx.query.auditLog.findFirst({
        where: and(
          eq(auditLog.entity, "payouts_cron"),
          eq(auditLog.entityId, cronEntityId)
        ),
      });

      if (existingRun) {
        return {
          success: true as const,
          alreadyExecuted: true,
          weekKey,
          payoutsCreated: 0,
          tasaParalelo,
        };
      }

      const creators = await tx.query.users.findMany({
        where: and(
          eq(users.role, "CREATOR"),
          eq(users.status, "ACTIVE"),
          eq(users.kycStatus, "APPROVED")
        ),
      });

      let payoutsCreated = 0;

      for (const c of creators) {
        const summary = await getCreatorWithdrawableInTx(tx, c.id);
        const grossKoin = summary.withdrawableKoin;
        if (grossKoin < 0.01) continue;

        const debited = await debitWalletAtomicInTx(tx, c.id, grossKoin, periodEnd);
        if (!debited) continue;

        const tierInfo = getCreatorCommissionTier(summary.totalEarnedKoin, settingsMap, c.level);
        const feeKoin = roundKoin((grossKoin * tierInfo.feePct) / 100);
        const netKoin = Math.max(0, roundKoin(grossKoin - feeKoin));
        const isVzla = isVenezuelanUser(c.country);
        const amountVes = isVzla ? roundKoin(netKoin * tasaParalelo) : null;

        const payoutId = crypto.randomUUID();
        await tx.insert(payouts).values({
          id: payoutId,
          creatorId: c.id,
          periodStart,
          periodEnd,
          grossKoin,
          feeKoin,
          netKoin,
          feePct: tierInfo.feePct,
          usdRateVes: isVzla ? tasaParalelo : null,
          amountVes,
          status: "PENDING",
          createdAt: periodEnd,
        });

        await tx.insert(walletTransactions).values({
          id: crypto.randomUUID(),
          userId: c.id,
          type: "CREATOR_PAYOUT",
          amountKoin: -grossKoin,
          amountUsdt: netKoin,
          reference: `CRON-${payoutId.slice(0, 8).toUpperCase()}`,
          status: "CONFIRMED",
          notes: isVzla
            ? `Corte semanal automático (${weekKey}) en espera. Neto: Bs. ${(amountVes ?? 0).toLocaleString("es-VE", { minimumFractionDigits: 2 })}`
            : `Corte semanal automático (${weekKey}) en espera. Neto: $${netKoin.toFixed(2)} USDT`,
          createdAt: periodEnd,
          confirmedAt: periodEnd,
        });

        payoutsCreated++;
      }

      await tx.insert(auditLog).values({
        id: crypto.randomUUID(),
        action: "WEEKLY_PAYOUTS_GENERATED",
        entity: "payouts_cron",
        entityId: cronEntityId,
        meta: JSON.stringify({
          weekKey,
          payoutsCreated,
          tasaParalelo,
          periodStart,
          periodEnd,
        }),
        ipAddress: "127.0.0.1",
        createdAt: periodEnd,
      });

      return {
        success: true as const,
        alreadyExecuted: false,
        weekKey,
        payoutsCreated,
        tasaParalelo,
      };
    }, ctx);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return {
        success: true,
        alreadyExecuted: true,
        weekKey,
        payoutsCreated: 0,
        tasaParalelo,
      };
    }
    throw err;
  }
}
