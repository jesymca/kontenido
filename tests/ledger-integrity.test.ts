import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { pushSQLiteSchema } from "drizzle-kit/api";

// Configurar BD temporal aislada ANTES de importar "@/lib/db"
const tempDir = fs.mkdtempSync("/tmp/kontenido-ledger-test-");
const tempDbPath = path.join(tempDir, "ledger-integrity.db");
process.env.TURSO_DATABASE_URL = `file:${tempDbPath}`;
delete process.env.TURSO_AUTH_TOKEN;

type SchemaMod = typeof import("../src/lib/db/schema");
type DbMod = typeof import("../src/lib/db/index");
type LedgerMod = typeof import("../src/lib/ledger");
type MediaAuthMod = typeof import("../src/lib/mediaAuth");
type CronRouteMod = typeof import("../src/app/api/cron/payouts/route");

let schema: SchemaMod;
let db: DbMod["db"];
let client: DbMod["client"];
let ledger: LedgerMod;
let mediaAuth: MediaAuthMod;
let cronRoute: CronRouteMod;

async function assertWalletMatchesLedger(userId: string) {
  const wallet = await db.query.wallets.findFirst({
    where: eq(schema.wallets.userId, userId),
  });
  const sumRow = await db
    .select({
      total: sql<number>`COALESCE(SUM(${schema.walletTransactions.amountKoin}), 0)`,
    })
    .from(schema.walletTransactions)
    .where(
      and(
        eq(schema.walletTransactions.userId, userId),
        eq(schema.walletTransactions.status, "CONFIRMED")
      )
    );
  const walletBal = ledger.roundKoin(wallet?.balanceKoin ?? 0);
  const ledgerSum = ledger.roundKoin(Number(sumRow[0]?.total ?? 0));
  assert.equal(
    walletBal,
    ledgerSum,
    `Descuadre de ledger para usuario ${userId}: balanceKoin=${walletBal}, suma CONFIRMED=${ledgerSum}`
  );
}

before(async () => {
  schema = await import("../src/lib/db/schema");
  const dbMod = await import("../src/lib/db/index");
  db = dbMod.db;
  client = dbMod.client;
  ledger = await import("../src/lib/ledger");
  mediaAuth = await import("../src/lib/mediaAuth");
  cronRoute = await import("../src/app/api/cron/payouts/route");

  const pushed = await pushSQLiteSchema(schema, db);
  await pushed.apply();
  await ledger.ensureLedgerIndexes(client);

  const now = new Date().toISOString();
  await db.insert(schema.banks).values({ id: 10, nombreBanco: "Banco de Venezuela", codigo: "0102" });
  await db.insert(schema.settings).values([
    { key: "fallback_usd_ves_rate", value: "1000", updatedAt: now },
    { key: "fee_tier1_pct", value: "20", updatedAt: now },
    { key: "fee_tier2_pct", value: "15", updatedAt: now },
    { key: "fee_tier3_pct", value: "10", updatedAt: now },
  ]);
  await db.insert(schema.vipMemberships).values({
    id: "vip-gold-test",
    name: "Golden",
    slug: "golden",
    badgeText: "GOLDEN",
    badgeColor: "vip-badge-golden",
    priceKoin: 20,
    durationDays: 30,
    allowDownload: 1,
    isActive: 1,
    createdAt: now,
  });
});

after(() => {
  try {
    client?.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function seedUser(opts: {
  id: string;
  username: string;
  role: "SUPER_ADMIN" | "CREATOR" | "CONSUMER" | "AGENCY";
  status?: "PENDING" | "ACTIVE" | "SUSPENDED";
  kycStatus?: "NONE" | "PENDING" | "APPROVED" | "REJECTED";
  balanceKoin?: number;
  totalEarnedKoin?: number;
  country?: string;
  subscriptionPriceKoin?: number;
  chatPriceKoin?: number;
}) {
  const now = new Date().toISOString();
  await db.insert(schema.users).values({
    id: opts.id,
    username: opts.username,
    email: `${opts.username}@test.kontenido.local`,
    role: opts.role,
    status: opts.status ?? "ACTIVE",
    kycStatus: opts.kycStatus ?? "APPROVED",
    level: 0,
    allowDownload: 0,
    country: opts.country ?? "VE",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.profiles).values({
    userId: opts.id,
    displayName: opts.username,
    bio: "Perfil de prueba",
    subscriptionPriceKoin: opts.subscriptionPriceKoin ?? 15,
    chatPriceKoin: opts.chatPriceKoin ?? 5,
    chatDurationHours: 168,
    creatorCategory: "MUJER",
    isPublished: 1,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.wallets).values({
    userId: opts.id,
    balanceKoin: opts.balanceKoin ?? 0,
    totalSpentUsd: 0,
    totalEarnedKoin: opts.totalEarnedKoin ?? 0,
    updatedAt: now,
  });

  if ((opts.balanceKoin ?? 0) > 0) {
    await db.insert(schema.walletTransactions).values({
      id: crypto.randomUUID(),
      userId: opts.id,
      type: "ADJUSTMENT",
      amountKoin: opts.balanceKoin!,
      reference: `SEED_${opts.id}`,
      status: "CONFIRMED",
      notes: "Saldo inicial de prueba",
      createdAt: now,
      confirmedAt: now,
    });
  }
}

test("1. submitTopup: rechaza montos inválidos, referencias malformadas y previene TX Hash duplicado en concurrencia", async () => {
  await seedUser({ id: "u-topup-1", username: "topup_user_1", role: "CONSUMER" });

  for (const bad of [-50, 0, "0", "-10.5", "NaN", "Infinity", 0.001, "abc"]) {
    const res = await ledger.submitTopup({
      userId: "u-topup-1",
      amountUsdtRaw: bad as any,
      reference: "0xABCDEF1234567890",
    });
    assert.ok("error" in res, `Debió rechazar monto inválido: ${String(bad)}`);
  }

  const shortRef = await ledger.submitTopup({
    userId: "u-topup-1",
    amountUsdtRaw: 25,
    reference: "123",
  });
  assert.ok("error" in shortRef);

  const spaceRef = await ledger.submitTopup({
    userId: "u-topup-1",
    amountUsdtRaw: 25,
    reference: "0x1234 5678",
  });
  assert.ok("error" in spaceRef);

  const badProof = await ledger.submitTopup({
    userId: "u-topup-1",
    amountUsdtRaw: 25,
    reference: "0xAABBCCDD112233",
    proofKey: "creators/victim/kyc/doc/front.jpg",
  });
  assert.ok("error" in badProof);

  const concurrent = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      ledger.submitTopup({
        userId: "u-topup-1",
        amountUsdtRaw: 50,
        reference: i % 2 === 0 ? "0xDeadBeefCafe123456" : "  0xdeadbeefcafe123456 ",
      })
    )
  );
  const okCount = concurrent.filter((r) => "success" in r).length;
  const errCount = concurrent.filter((r) => "error" in r).length;
  assert.equal(okCount, 1, "Solo 1 solicitud debe aceptarse para el mismo TX Hash");
  assert.equal(errCount, 4);
});

test("2. confirmTopup & rejectTopup: impide doble acreditación concurrente (TOCTOU) y rechazo post-confirmación", async () => {
  await seedUser({ id: "admin-1", username: "superadmin1", role: "SUPER_ADMIN" });
  await seedUser({ id: "u-topup-2", username: "topup_user_2", role: "CONSUMER" });

  const sub = await ledger.submitTopup({
    userId: "u-topup-2",
    amountUsdtRaw: 100,
    reference: "TX_CONCURRENT_CONFIRM_001",
  });
  assert.ok("success" in sub);

  const nonAdmin = await ledger.confirmTopup({ txId: sub.txId, adminId: "u-topup-2" });
  assert.ok("error" in nonAdmin);

  const confirms = await Promise.all(
    Array.from({ length: 5 }, () =>
      ledger.confirmTopup({ txId: sub.txId, adminId: "admin-1" })
    )
  );
  assert.equal(confirms.filter((r) => "success" in r).length, 1);
  assert.equal(confirms.filter((r) => "error" in r).length, 4);

  const walletAfter = await db.query.wallets.findFirst({
    where: eq(schema.wallets.userId, "u-topup-2"),
  });
  assert.equal(walletAfter?.balanceKoin, 100);
  assert.equal(walletAfter?.totalSpentUsd, 100);

  const rejectConfirmed = await ledger.rejectTopup({
    txId: sub.txId,
    adminId: "admin-1",
    notes: "Intento tardío",
  });
  assert.ok("error" in rejectConfirmed);

  const fakePayoutTxId = crypto.randomUUID();
  await db.insert(schema.walletTransactions).values({
    id: fakePayoutTxId,
    userId: "u-topup-2",
    type: "CREATOR_PAYOUT",
    amountKoin: -10,
    status: "PENDING",
    createdAt: new Date().toISOString(),
  });
  const wrongType = await ledger.confirmTopup({ txId: fakePayoutTxId, adminId: "admin-1" });
  assert.ok("error" in wrongType);

  await assertWalletMatchesLedger("u-topup-2");
});

test("3. buyPost: acredita al creador (balanceKoin + totalEarnedKoin), valida estado/precio y bloquea doble gasto concurrente", async () => {
  await seedUser({ id: "creator-post", username: "creator_post", role: "CREATOR" });
  await seedUser({ id: "buyer-post", username: "buyer_post", role: "CONSUMER", balanceKoin: 35 });

  const now = new Date().toISOString();
  await db.insert(schema.posts).values([
    {
      id: "post-approved-20",
      creatorId: "creator-post",
      title: "Set Premium 20",
      priceKoin: 20,
      isPackageItem: 0,
      isPublicTeaser: 0,
      status: "APPROVED",
      isDeleted: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "post-approved-20-b",
      creatorId: "creator-post",
      title: "Set Premium 20 B",
      priceKoin: 20,
      isPackageItem: 0,
      isPublicTeaser: 0,
      status: "APPROVED",
      isDeleted: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "post-rejected",
      creatorId: "creator-post",
      title: "Bloqueado",
      priceKoin: 10,
      isPackageItem: 0,
      isPublicTeaser: 0,
      status: "REJECTED",
      isDeleted: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "post-deleted",
      creatorId: "creator-post",
      title: "Eliminado",
      priceKoin: 10,
      isPackageItem: 0,
      isPublicTeaser: 0,
      status: "APPROVED",
      isDeleted: 1,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "post-negative",
      creatorId: "creator-post",
      title: "Precio Negativo",
      priceKoin: -50,
      isPackageItem: 0,
      isPublicTeaser: 0,
      status: "APPROVED",
      isDeleted: 0,
      createdAt: now,
      updatedAt: now,
    },
  ]);

  assert.ok("error" in (await ledger.buyPost({ buyerId: "buyer-post", postId: "post-rejected" })));
  assert.ok("error" in (await ledger.buyPost({ buyerId: "buyer-post", postId: "post-deleted" })));
  assert.ok("error" in (await ledger.buyPost({ buyerId: "buyer-post", postId: "post-negative" })));

  const samePostRace = await Promise.all(
    Array.from({ length: 5 }, () =>
      ledger.buyPost({ buyerId: "buyer-post", postId: "post-approved-20" })
    )
  );
  assert.ok(samePostRace.some((r) => "success" in r));

  const buyerW1 = await db.query.wallets.findFirst({ where: eq(schema.wallets.userId, "buyer-post") });
  const creatorW1 = await db.query.wallets.findFirst({ where: eq(schema.wallets.userId, "creator-post") });
  assert.equal(buyerW1?.balanceKoin, 15, "Comprador debe quedar con 35 - 20 = 15 KOIN");
  assert.equal(creatorW1?.balanceKoin, 20, "Creadora debe recibir +20 KOIN en balanceKoin");
  assert.equal(creatorW1?.totalEarnedKoin, 20, "Creadora debe acumular +20 KOIN en totalEarnedKoin");

  const purchaseRows = await db.query.purchases.findMany({
    where: and(
      eq(schema.purchases.buyerId, "buyer-post"),
      eq(schema.purchases.itemId, "post-approved-20")
    ),
  });
  assert.equal(purchaseRows.length, 1);

  const insufficient = await ledger.buyPost({
    buyerId: "buyer-post",
    postId: "post-approved-20-b",
  });
  assert.ok("error" in insufficient && insufficient.needsRecharge);

  await assertWalletMatchesLedger("buyer-post");
  await assertWalletMatchesLedger("creator-post");
});

test("4. subscribeToCreator: rechaza planId inexistente/ajeno, previene doble cobro concurrente y acredita creador", async () => {
  await seedUser({
    id: "creator-sub",
    username: "creator_sub",
    role: "CREATOR",
    subscriptionPriceKoin: 30,
  });
  await seedUser({
    id: "other-creator-sub",
    username: "other_creator_sub",
    role: "CREATOR",
    subscriptionPriceKoin: 5,
  });
  await seedUser({
    id: "buyer-sub",
    username: "buyer_sub",
    role: "CONSUMER",
    balanceKoin: 50,
  });

  const now = new Date().toISOString();
  await db.insert(schema.creatorSubscriptionPlans).values({
    id: "foreign-plan",
    creatorId: "other-creator-sub",
    name: "Plan Barato Ajeno",
    durationDays: 30,
    priceKoin: 5,
    orderIndex: 1,
    isActive: 1,
    createdAt: now,
    updatedAt: now,
  });

  const badPlan1 = await ledger.subscribeToCreator({
    subscriberId: "buyer-sub",
    creatorId: "creator-sub",
    planId: "foreign-plan",
  });
  assert.ok("error" in badPlan1);

  const badPlan2 = await ledger.subscribeToCreator({
    subscriberId: "buyer-sub",
    creatorId: "creator-sub",
    planId: "non-existent-plan",
  });
  assert.ok("error" in badPlan2);

  const subRace = await Promise.all(
    Array.from({ length: 4 }, () =>
      ledger.subscribeToCreator({
        subscriberId: "buyer-sub",
        creatorId: "creator-sub",
      })
    )
  );
  assert.equal(subRace.filter((r) => "success" in r).length, 1);

  const buyerW = await db.query.wallets.findFirst({ where: eq(schema.wallets.userId, "buyer-sub") });
  const creatorW = await db.query.wallets.findFirst({ where: eq(schema.wallets.userId, "creator-sub") });
  assert.equal(buyerW?.balanceKoin, 20);
  assert.equal(creatorW?.balanceKoin, 30);
  assert.equal(creatorW?.totalEarnedKoin, 30);

  await assertWalletMatchesLedger("buyer-sub");
  await assertWalletMatchesLedger("creator-sub");
});

test("5. purchaseChatAccess & unlockMessage: idempotencia, rollback por saldo insuficiente y cero doble cobro concurrente", async () => {
  await seedUser({
    id: "creator-chat",
    username: "creator_chat",
    role: "CREATOR",
    chatPriceKoin: 8,
  });
  await seedUser({
    id: "buyer-chat",
    username: "buyer_chat",
    role: "CONSUMER",
    balanceKoin: 25,
  });

  const chatRace = await Promise.all(
    Array.from({ length: 4 }, () =>
      ledger.purchaseChatAccess({ buyerId: "buyer-chat", creatorId: "creator-chat" })
    )
  );
  assert.equal(
    chatRace.filter((r) => "success" in r && !r.alreadyActive).length,
    1
  );

  let buyerW = await db.query.wallets.findFirst({ where: eq(schema.wallets.userId, "buyer-chat") });
  assert.equal(buyerW?.balanceKoin, 17);

  const now = new Date().toISOString();
  await db.insert(schema.messages).values({
    id: "msg-ppv-20",
    senderId: "creator-chat",
    receiverId: "buyer-chat",
    content: "Pack exclusivo",
    priceKoin: 20,
    isUnlocked: 0,
    isRead: 0,
    createdAt: now,
  });

  const failUnlock = await ledger.unlockMessage({
    buyerId: "buyer-chat",
    messageId: "msg-ppv-20",
  });
  assert.ok("error" in failUnlock && failUnlock.needsRecharge);

  const msgStillLocked = await db.query.messages.findFirst({
    where: eq(schema.messages.id, "msg-ppv-20"),
  });
  assert.equal(msgStillLocked?.isUnlocked, 0, "Rollback debe revertir isUnlocked a 0");

  await db.insert(schema.messages).values({
    id: "msg-ppv-12",
    senderId: "creator-chat",
    receiverId: "buyer-chat",
    content: "Video exclusivo",
    priceKoin: 12,
    isUnlocked: 0,
    isRead: 0,
    createdAt: now,
  });

  const unlockRace = await Promise.all(
    Array.from({ length: 5 }, () =>
      ledger.unlockMessage({ buyerId: "buyer-chat", messageId: "msg-ppv-12" })
    )
  );
  assert.ok(unlockRace.every((r) => "success" in r));
  assert.equal(
    unlockRace.filter((r) => "success" in r && !r.alreadyUnlocked).length,
    1
  );

  buyerW = await db.query.wallets.findFirst({ where: eq(schema.wallets.userId, "buyer-chat") });
  const creatorW = await db.query.wallets.findFirst({
    where: eq(schema.wallets.userId, "creator-chat"),
  });
  assert.equal(buyerW?.balanceKoin, 5);
  assert.equal(creatorW?.balanceKoin, 20);
  assert.equal(creatorW?.totalEarnedKoin, 20);

  const ppvPurchases = await db.query.purchases.findMany({
    where: and(
      eq(schema.purchases.buyerId, "buyer-chat"),
      eq(schema.purchases.itemType, "MESSAGE_PPV"),
      eq(schema.purchases.itemId, "msg-ppv-12")
    ),
  });
  assert.equal(ppvPurchases.length, 1);

  await assertWalletMatchesLedger("buyer-chat");
  await assertWalletMatchesLedger("creator-chat");
});

test("6. buyVipMembership: débito atómico impide saldo negativo en compras concurrentes", async () => {
  await seedUser({
    id: "buyer-vip",
    username: "buyer_vip",
    role: "CONSUMER",
    balanceKoin: 25,
  });

  const vipRace = await Promise.all(
    Array.from({ length: 4 }, () =>
      ledger.buyVipMembership({ userId: "buyer-vip", membershipId: "vip-gold-test" })
    )
  );
  assert.equal(vipRace.filter((r) => "success" in r).length, 1);
  assert.equal(vipRace.filter((r) => "error" in r).length, 3);

  const buyerW = await db.query.wallets.findFirst({ where: eq(schema.wallets.userId, "buyer-vip") });
  assert.equal(buyerW?.balanceKoin, 5);
  await assertWalletMatchesLedger("buyer-vip");
});

test("7. Conciliación completa retiros manuales + cron semanal + processPayout + rejectPayout + CRON_SECRET fail-closed", async () => {
  await seedUser({ id: "admin-payout", username: "admin_payout", role: "SUPER_ADMIN" });
  await seedUser({
    id: "creator-pay",
    username: "creator_pay",
    role: "CREATOR",
    status: "ACTIVE",
    kycStatus: "APPROVED",
    country: "VE",
  });
  await seedUser({
    id: "creator-unverified",
    username: "creator_unverified",
    role: "CREATOR",
    status: "ACTIVE",
    kycStatus: "PENDING",
    balanceKoin: 50,
    totalEarnedKoin: 50,
  });
  await seedUser({
    id: "consumer-launder",
    username: "consumer_launder",
    role: "CREATOR",
    status: "ACTIVE",
    kycStatus: "APPROVED",
    balanceKoin: 100,
    totalEarnedKoin: 0,
  });
  await seedUser({
    id: "fan-pay",
    username: "fan_pay",
    role: "CONSUMER",
    balanceKoin: 200,
  });

  const now = new Date().toISOString();
  await db.insert(schema.paymentMethods).values([
    {
      id: "pm-creator-pay",
      creatorId: "creator-pay",
      type: "PAGOMOVIL",
      bankId: 10,
      phone: "04141234567",
      idDocument: "V-12345678",
      isActive: 1,
      createdAt: now,
    },
    {
      id: "pm-unverified",
      creatorId: "creator-unverified",
      type: "PAGOMOVIL",
      bankId: 10,
      phone: "04149999999",
      idDocument: "V-99999999",
      isActive: 1,
      createdAt: now,
    },
    {
      id: "pm-launder",
      creatorId: "consumer-launder",
      type: "PAGOMOVIL",
      bankId: 10,
      phone: "04148888888",
      idDocument: "V-88888888",
      isActive: 1,
      createdAt: now,
    },
  ]);

  const unverifiedPayout = await ledger.requestCreatorPayout({
    userId: "creator-unverified",
    amountKoinRaw: 20,
    paymentMethodId: "pm-unverified",
    tasaParaleloOverride: 1000,
  });
  assert.ok("error" in unverifiedPayout);

  const launderPayout = await ledger.requestCreatorPayout({
    userId: "consumer-launder",
    amountKoinRaw: 50,
    paymentMethodId: "pm-launder",
    tasaParaleloOverride: 1000,
  });
  assert.ok("error" in launderPayout);

  await db.insert(schema.posts).values({
    id: "post-pay-35",
    creatorId: "creator-pay",
    title: "Post 35",
    priceKoin: 35,
    isPackageItem: 0,
    isPublicTeaser: 0,
    status: "APPROVED",
    isDeleted: 0,
    createdAt: now,
    updatedAt: now,
  });
  await db
    .update(schema.profiles)
    .set({ subscriptionPriceKoin: 40, chatPriceKoin: 10 })
    .where(eq(schema.profiles.userId, "creator-pay"));
  await db.insert(schema.messages).values({
    id: "msg-pay-15",
    senderId: "creator-pay",
    receiverId: "fan-pay",
    content: "PPV 15",
    priceKoin: 15,
    isUnlocked: 0,
    isRead: 0,
    createdAt: now,
  });

  assert.ok("success" in (await ledger.subscribeToCreator({ subscriberId: "fan-pay", creatorId: "creator-pay" })));
  assert.ok("success" in (await ledger.buyPost({ buyerId: "fan-pay", postId: "post-pay-35" })));
  assert.ok("success" in (await ledger.purchaseChatAccess({ buyerId: "fan-pay", creatorId: "creator-pay" })));
  assert.ok("success" in (await ledger.unlockMessage({ buyerId: "fan-pay", messageId: "msg-pay-15" })));

  let cw = await db.query.wallets.findFirst({ where: eq(schema.wallets.userId, "creator-pay") });
  assert.equal(cw?.balanceKoin, 100);
  assert.equal(cw?.totalEarnedKoin, 100);

  const payoutRace = await Promise.all(
    Array.from({ length: 5 }, () =>
      ledger.requestCreatorPayout({
        userId: "creator-pay",
        amountKoinRaw: 60,
        paymentMethodId: "pm-creator-pay",
        tasaParaleloOverride: 1000,
      })
    )
  );
  const manualSuccesses = payoutRace.filter((r) => "success" in r);
  assert.equal(manualSuccesses.length, 1);
  const manualPayoutId = manualSuccesses[0].payoutId;

  cw = await db.query.wallets.findFirst({ where: eq(schema.wallets.userId, "creator-pay") });
  assert.equal(cw?.balanceKoin, 40);
  assert.equal(cw?.totalEarnedKoin, 100, "totalEarnedKoin NO debe disminuir");

  const prevSecret = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  const noSecretRes = await cronRoute.GET(new Request("http://localhost/api/cron/payouts"));
  assert.equal(noSecretRes.status, 500);

  process.env.CRON_SECRET = "super_secret_cron_token_123";
  const badAuthRes = await cronRoute.GET(
    new Request("http://localhost/api/cron/payouts", {
      headers: { authorization: "Bearer wrong_token" },
    })
  );
  assert.equal(badAuthRes.status, 401);

  const goodCronRes = await cronRoute.GET(
    new Request("http://localhost/api/cron/payouts", {
      headers: { authorization: "Bearer super_secret_cron_token_123" },
    })
  );
  assert.equal(goodCronRes.status, 200);
  const cronJson = await goodCronRes.json();
  assert.ok(cronJson.payoutsCreated >= 1, "El cron debe liquidar al menos a creator-pay");
  assert.equal(cronJson.alreadyExecuted, false);

  cw = await db.query.wallets.findFirst({ where: eq(schema.wallets.userId, "creator-pay") });
  assert.equal(cw?.balanceKoin, 0);
  assert.equal(cw?.totalEarnedKoin, 100, "totalEarnedKoin NUNCA se resetea a 0 en el cron");

  const secondCronRes = await cronRoute.GET(
    new Request("http://localhost/api/cron/payouts", {
      headers: { authorization: "Bearer super_secret_cron_token_123" },
    })
  );
  const secondCronJson = await secondCronRes.json();
  assert.equal(secondCronJson.alreadyExecuted, true);
  assert.equal(secondCronJson.payoutsCreated, 0);

  if (prevSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = prevSecret;

  const creatorPayoutRows = await db.query.payouts.findMany({
    where: eq(schema.payouts.creatorId, "creator-pay"),
  });
  assert.equal(creatorPayoutRows.length, 2);
  const cronPayout = creatorPayoutRows.find((p) => p.id !== manualPayoutId)!;
  assert.equal(cronPayout.grossKoin, 40);

  const procRace = await Promise.all(
    Array.from({ length: 3 }, () =>
      ledger.processPayout({
        payoutId: manualPayoutId,
        adminId: "admin-payout",
        transactionRef: "BANESCO-99887766",
      })
    )
  );
  assert.equal(procRace.filter((r) => "success" in r).length, 1);

  const rejRes = await ledger.rejectPayout({
    payoutId: cronPayout.id,
    adminId: "admin-payout",
    reason: "Datos bancarios desactualizados",
  });
  assert.ok("success" in rejRes && rejRes.refundedKoin === 40);

  const reprocessRejected = await ledger.processPayout({
    payoutId: cronPayout.id,
    adminId: "admin-payout",
    transactionRef: "REF-INTENTO-DOBLE",
  });
  assert.ok("error" in reprocessRejected);

  cw = await db.query.wallets.findFirst({ where: eq(schema.wallets.userId, "creator-pay") });
  assert.equal(cw?.balanceKoin, 40);

  await assertWalletMatchesLedger("creator-pay");
  await assertWalletMatchesLedger("fan-pay");
});

test("8. Media Access Control & Watermark Auth: cierra bypass de paywall, privacidad en chat y IDOR en watermark", async () => {
  await seedUser({ id: "m-creator", username: "m_creator", role: "CREATOR" });
  await seedUser({ id: "m-fan-sub", username: "m_fan_sub", role: "CONSUMER" });
  await seedUser({ id: "m-fan-buyer", username: "m_fan_buyer", role: "CONSUMER" });
  await seedUser({ id: "m-stranger", username: "m_stranger", role: "CONSUMER" });
  await seedUser({ id: "m-suspended", username: "m_suspended", role: "CONSUMER", status: "SUSPENDED" });
  await seedUser({ id: "m-agency-owner", username: "m_agency", role: "AGENCY" });

  const now = new Date().toISOString();
  const future = new Date(Date.now() + 86400 * 1000).toISOString();

  await db
    .update(schema.profiles)
    .set({ avatarKey: "creators/m-creator/avatar/a1.jpg" })
    .where(eq(schema.profiles.userId, "m-creator"));

  await db.insert(schema.posts).values([
    {
      id: "m-post-teaser",
      creatorId: "m-creator",
      title: "Teaser",
      priceKoin: 0,
      isPublicTeaser: 1,
      isPackageItem: 0,
      status: "APPROVED",
      isDeleted: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "m-post-sub",
      creatorId: "m-creator",
      title: "Solo Subs",
      priceKoin: 0,
      isPublicTeaser: 0,
      isPackageItem: 0,
      status: "APPROVED",
      isDeleted: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "m-post-ppv",
      creatorId: "m-creator",
      title: "Post PPV",
      priceKoin: 15,
      isPublicTeaser: 0,
      isPackageItem: 0,
      status: "APPROVED",
      isDeleted: 0,
      createdAt: now,
      updatedAt: now,
    },
  ]);

  await db.insert(schema.mediaAssets).values([
    {
      id: "ma-teaser",
      postId: "m-post-teaser",
      creatorId: "m-creator",
      type: "IMAGE",
      originalKey: "creators/m-creator/posts/p1/original/teaser.jpg",
      previewKey: "creators/m-creator/posts/p1/original/teaser.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 1000,
      moderationStatus: "OK",
      isDeleted: 0,
      createdAt: now,
    },
    {
      id: "ma-sub",
      postId: "m-post-sub",
      creatorId: "m-creator",
      type: "IMAGE",
      originalKey: "creators/m-creator/posts/p2/original/sub.jpg",
      previewKey: "creators/m-creator/posts/p2/original/sub.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 1000,
      moderationStatus: "OK",
      isDeleted: 0,
      createdAt: now,
    },
    {
      id: "ma-ppv",
      postId: "m-post-ppv",
      creatorId: "m-creator",
      type: "VIDEO",
      originalKey: "creators/m-creator/posts/p3/original/ppv.mp4",
      previewKey: "creators/m-creator/posts/p3/original/ppv.mp4",
      mimeType: "video/mp4",
      sizeBytes: 5000,
      moderationStatus: "OK",
      isDeleted: 0,
      createdAt: now,
    },
  ]);

  await db.insert(schema.subscriptions).values({
    id: "m-sub-1",
    subscriberId: "m-fan-sub",
    creatorId: "m-creator",
    durationDays: 30,
    priceKoinSnapshot: 10,
    startsAt: now,
    endsAt: future,
    autoRenew: 1,
    status: "ACTIVE",
    createdAt: now,
  });

  await db.insert(schema.purchases).values({
    id: "m-pur-1",
    buyerId: "m-fan-buyer",
    creatorId: "m-creator",
    itemType: "POST",
    itemId: "m-post-ppv",
    priceKoin: 15,
    status: "COMPLETED",
    createdAt: now,
  });

  await db.insert(schema.messages).values({
    id: "m-chat-locked",
    senderId: "m-creator",
    receiverId: "m-fan-buyer",
    content: "Chat PPV",
    mediaKey: "creators/m-creator/chat/c1/locked.jpg",
    mediaType: "IMAGE",
    priceKoin: 10,
    isUnlocked: 0,
    isRead: 0,
    createdAt: now,
  });

  await db.insert(schema.messageMedia).values({
    id: "mm-locked-1",
    messageId: "m-chat-locked",
    mediaKey: "creators/m-creator/chat/c1/locked.jpg",
    mediaType: "IMAGE",
    sortOrder: 0,
    createdAt: now,
  });

  const pubAvatar = await mediaAuth.authorizeMediaAccess({
    rawKey: "creators/m-creator/avatar/a1.jpg",
    viewer: null,
  });
  assert.equal(pubAvatar.allowed, true);

  const pubTeaser = await mediaAuth.authorizeMediaAccess({
    rawKey: "creators/m-creator/posts/p1/original/teaser.jpg",
    viewer: null,
  });
  assert.equal(pubTeaser.allowed, true);

  const anonSub = await mediaAuth.authorizeMediaAccess({
    rawKey: "creators/m-creator/posts/p2/original/sub.jpg",
    viewer: null,
  });
  assert.equal(anonSub.allowed, false);
  assert.equal(anonSub.status, 401);

  const strangerPpv = await mediaAuth.authorizeMediaAccess({
    rawKey: "creators/m-creator/posts/p3/original/ppv.mp4",
    viewer: { id: "m-stranger", username: "m_stranger", role: "CONSUMER", status: "ACTIVE" },
  });
  assert.equal(strangerPpv.allowed, false);
  assert.equal(strangerPpv.status, 403);

  const subAllowed = await mediaAuth.authorizeMediaAccess({
    rawKey: "creators/m-creator/posts/p2/original/sub.jpg",
    viewer: { id: "m-fan-sub", username: "m_fan_sub", role: "CONSUMER", status: "ACTIVE" },
  });
  assert.equal(subAllowed.allowed, true);

  const subDeniedPpv = await mediaAuth.authorizeMediaAccess({
    rawKey: "creators/m-creator/posts/p3/original/ppv.mp4",
    viewer: { id: "m-fan-sub", username: "m_fan_sub", role: "CONSUMER", status: "ACTIVE" },
  });
  assert.equal(subDeniedPpv.allowed, false);

  const buyerAllowedPpv = await mediaAuth.authorizeMediaAccess({
    rawKey: "creators/m-creator/posts/p3/original/ppv.mp4",
    viewer: { id: "m-fan-buyer", username: "m_fan_buyer", role: "CONSUMER", status: "ACTIVE" },
  });
  assert.equal(buyerAllowedPpv.allowed, true);

  const chatLockedDenied = await mediaAuth.authorizeMediaAccess({
    rawKey: "creators/m-creator/chat/c1/locked.jpg",
    viewer: { id: "m-fan-buyer", username: "m_fan_buyer", role: "CONSUMER", status: "ACTIVE" },
  });
  assert.equal(chatLockedDenied.allowed, false);
  assert.equal(chatLockedDenied.status, 403);

  await db
    .update(schema.messages)
    .set({ isUnlocked: 1 })
    .where(eq(schema.messages.id, "m-chat-locked"));
  const chatUnlockedAllowed = await mediaAuth.authorizeMediaAccess({
    rawKey: "creators/m-creator/chat/c1/locked.jpg",
    viewer: { id: "m-fan-buyer", username: "m_fan_buyer", role: "CONSUMER", status: "ACTIVE" },
  });
  assert.equal(chatUnlockedAllowed.allowed, true);

  const traversal = await mediaAuth.authorizeMediaAccess({
    rawKey: "creators/m-creator/posts/../../kyc/doc/front.jpg",
    viewer: { id: "m-creator", username: "m_creator", role: "CREATOR", status: "ACTIVE" },
  });
  assert.equal(traversal.allowed, false);

  const suspendedDenied = await mediaAuth.authorizeMediaAccess({
    rawKey: "creators/m-creator/posts/p1/original/teaser.jpg",
    viewer: { id: "m-suspended", username: "m_suspended", role: "CONSUMER", status: "SUSPENDED" },
  });
  assert.equal(suspendedDenied.allowed, false);

  const wmAttacker = await mediaAuth.authorizeWatermarkRequest({
    rawKey: "creators/m-creator/posts/p1/original/teaser.jpg",
    requestedUsername: "evil';id;#",
    viewer: { id: "m-stranger", username: "m_stranger", role: "CONSUMER", status: "ACTIVE" },
  });
  assert.equal(wmAttacker.allowed, false);

  const wmOwner = await mediaAuth.authorizeWatermarkRequest({
    rawKey: "creators/m-creator/posts/p1/original/teaser.jpg",
    requestedUsername: "otro_usuario_spoof",
    viewer: { id: "m-creator", username: "m_creator", role: "CREATOR", status: "ACTIVE" },
  });
  assert.equal(wmOwner.allowed, true);
  if (wmOwner.allowed) {
    assert.equal(wmOwner.targetUsername, "m_creator", "Debe imponer el username real de la dueña");
  }

  await db.insert(schema.agencies).values({
    id: "ag-test-1",
    ownerUserId: "m-agency-owner",
    name: "Agencia Test",
    status: "ACTIVE",
    createdAt: now,
  });
  await db.insert(schema.agencyCreators).values({
    id: "ac-test-1",
    agencyId: "ag-test-1",
    creatorId: "m-creator",
    status: "ACCEPTED",
    joinedAt: now,
  });
  const wmAgency = await mediaAuth.authorizeWatermarkRequest({
    rawKey: "creators/m-creator/posts/p1/original/teaser.jpg",
    requestedUsername: "m_creator",
    viewer: { id: "m-agency-owner", username: "m_agency", role: "AGENCY", status: "ACTIVE" },
  });
  assert.equal(wmAgency.allowed, true);
});
