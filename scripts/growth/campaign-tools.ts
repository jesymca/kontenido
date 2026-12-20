/**
 * KONTENIDO.ONLINE — Acquisition Engine CLI & Growth Tools
 *
 * Asset ejecutable con `npx tsx scripts/growth/campaign-tools.ts` que implementa:
 *  (a) Calculadora de reparto neto Creador / Agencia / Plataforma usando `src/lib/commissions.ts`
 *      y tasa paralelo de `src/lib/dolarapi.ts`.
 *  (b) Generador y validador estricto de URLs de campaña con parámetros UTM obligatorios
 *      y código de referido (`ref`), validando rutas reales y usernames reservados.
 *
 * Uso CLI:
 *   npx tsx scripts/growth/campaign-tools.ts
 *   npx tsx scripts/growth/campaign-tools.ts --mode=payout --gross=250 --earned=800 --agency=10 --rate=1030.88 --country=VE
 *   npx tsx scripts/growth/campaign-tools.ts --mode=payout --gross=500 --earned=1600 --agency=10 --live-rate
 *   npx tsx scripts/growth/campaign-tools.ts --mode=url --path=/registro --rol=creador --source=tiktok --medium=short_video --campaign=sprint14_creadoras_ve --content=hook_pagomovil_01 --term=sin_bloqueos --ref=valeria_ve
 *   npx tsx scripts/growth/campaign-tools.ts --mode=validate --url="https://kontenido.online/registro?rol=creador&utm_source=tiktok&utm_medium=short_video&utm_campaign=sprint14_creadoras_ve&utm_content=hook_pagomovil_01&ref=valeria_ve"
 */

import {
  calculateCreatorPayout,
  DEFAULT_COMMISSION_RULES,
  type PayoutCalculation,
} from "../../src/lib/commissions";
import { formatBs, getDolarRates } from "../../src/lib/dolarapi";

// ============================================================================
// CONSTANTES DEL STACK REAL DE KONTENIDO
// ============================================================================

export const BASE_DOMAIN = "https://kontenido.online";
export const MIN_WITHDRAWAL_KOIN = 5.0; // src/actions/creator.ts -> amountKoin < 5
export const DEFAULT_AGENCY_COMMISSION_PCT = 10.0; // src/actions/auth.ts & src/actions/agency.ts
export const DEFAULT_VES_FALLBACK_RATE = 1030.88; // src/lib/dolarapi.ts

export const RESERVED_USERNAMES = new Set([
  "admin",
  "panel",
  "cuenta",
  "login",
  "registro",
  "agencia",
  "suspendido",
  "api",
  "img",
  "mensajes",
  "settings",
  "soporte",
  "kontenido",
  "root",
  "support",
  "komestible",
  "koinciden",
]);

export const ALLOWED_UTM_SOURCES = [
  "tiktok",
  "instagram",
  "youtube",
  "x",
  "telegram",
  "whatsapp",
  "facebook",
  "reddit",
  "agency_direct",
  "creator_bio",
  "komestible_share",
] as const;

export const ALLOWED_UTM_MEDIUMS = [
  "short_video",
  "reel",
  "story",
  "bio_link",
  "post",
  "dm_outreach",
  "whatsapp_outreach",
  "referral_link",
  "qr_print",
  "community",
] as const;

export const ALLOWED_REGISTER_ROLES = ["creador", "consumidor", "agencia"] as const;
export const ALLOWED_CATALOG_CATEGORIES = ["MUJER", "HOMBRE", "PAREJA", "TRANSGENERO"] as const;

export type UtmSource = (typeof ALLOWED_UTM_SOURCES)[number];
export type UtmMedium = (typeof ALLOWED_UTM_MEDIUMS)[number];
export type RegisterRoleParam = (typeof ALLOWED_REGISTER_ROLES)[number];
export type CatalogCategoryParam = (typeof ALLOWED_CATALOG_CATEGORIES)[number];
export type AgencyCommissionBase = "creator_payout" | "gross";
export type CountryMarket = "VE" | "INTL";

const SLUG_REGEX = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const USERNAME_REGEX = /^[a-z0-9_]{3,30}$/;
const PII_LEAK_REGEX = /(@|gmail|hotmail|outlook|\+58|0412|0414|0424|0416|0426)/i;

// ============================================================================
// (A) CALCULADORA DE REPARTO REAL (PLATAFORMA + AGENCIA + CREADOR)
// ============================================================================

export interface SplitCalculatorInput {
  grossKoin: number;
  totalEarnedKoin: number;
  creatorLevel?: number;
  tasaParalelo?: number;
  agencyCommissionPct?: number;
  agencyBase?: AgencyCommissionBase;
  country?: CountryMarket;
}

export interface FullSplitBreakdown {
  country: CountryMarket;
  grossKoin: number;
  eligibleForWithdrawal: boolean;
  minWithdrawalKoin: number;
  tasaParalelo: number;
  tierNumber: number;
  tierName: string;
  currentLevel: number;
  nextLevelTarget: number | null;
  nextFeePct: number | null;
  koinToNextTier: number;
  platformFeePct: number;
  platformFeeKoin: number;
  payoutBeforeAgencyKoin: number;
  agencyCommissionPct: number;
  agencyBase: AgencyCommissionBase;
  agencyCutKoin: number;
  creatorNetKoin: number;
  creatorNetUsdt: number;
  creatorNetVes: number | null;
  agencyCutVes: number | null;
  platformFeeVes: number | null;
  creatorRetentionPct: number;
  rawPlatformCalc: PayoutCalculation;
}

/**
 * Calcula el reparto completo (Plataforma / Agencia / Creador) apoyándose
 * exactamente en `calculateCreatorPayout` de `src/lib/commissions.ts`.
 *
 * Convención por defecto (`agencyBase = "creator_payout"`):
 *   Sigue `docs/09_AGENCIAS.md`: "Comisión de agencia configurable
 *   (agencies.commission_pct), descontada del payout del creador".
 */
export function calculateFullRevenueSplit(input: SplitCalculatorInput): FullSplitBreakdown {
  const grossKoin = Math.max(0, Number(input.grossKoin) || 0);
  const totalEarnedKoin = Math.max(0, Number(input.totalEarnedKoin) || 0);
  const tasaParalelo =
    input.tasaParalelo && input.tasaParalelo > 0
      ? Number(input.tasaParalelo)
      : DEFAULT_VES_FALLBACK_RATE;
  const agencyCommissionPct = Math.max(
    0,
    Math.min(90, Number(input.agencyCommissionPct ?? 0) || 0)
  );
  const agencyBase: AgencyCommissionBase = input.agencyBase || "creator_payout";
  const country: CountryMarket = input.country === "INTL" ? "INTL" : "VE";

  const payout = calculateCreatorPayout(
    grossKoin,
    totalEarnedKoin,
    country === "VE" ? tasaParalelo : 1,
    undefined,
    input.creatorLevel
  );

  const rawAgencyCut =
    agencyBase === "gross"
      ? (payout.grossKoin * agencyCommissionPct) / 100
      : (payout.netKoin * agencyCommissionPct) / 100;

  const agencyCutKoin = Number(Math.min(payout.netKoin, Math.max(0, rawAgencyCut)).toFixed(2));
  const creatorNetKoin = Number(Math.max(0, payout.netKoin - agencyCutKoin).toFixed(2));

  const isVe = country === "VE";
  const creatorNetVes = isVe ? Number((creatorNetKoin * tasaParalelo).toFixed(2)) : null;
  const agencyCutVes = isVe ? Number((agencyCutKoin * tasaParalelo).toFixed(2)) : null;
  const platformFeeVes = isVe ? Number((payout.feeKoin * tasaParalelo).toFixed(2)) : null;

  const creatorRetentionPct =
    payout.grossKoin > 0 ? Number(((creatorNetKoin / payout.grossKoin) * 100).toFixed(2)) : 0;

  return {
    country,
    grossKoin: payout.grossKoin,
    eligibleForWithdrawal: payout.grossKoin >= MIN_WITHDRAWAL_KOIN,
    minWithdrawalKoin: MIN_WITHDRAWAL_KOIN,
    tasaParalelo: country === "VE" ? tasaParalelo : 1,
    tierNumber: payout.tierInfo.tierNumber,
    tierName: payout.tierInfo.name,
    currentLevel: payout.tierInfo.currentLevel,
    nextLevelTarget: payout.tierInfo.nextLevelTarget ?? null,
    nextFeePct: payout.tierInfo.nextFeePct ?? null,
    koinToNextTier: payout.tierInfo.koinToNextTier ?? 0,
    platformFeePct: payout.feePct,
    platformFeeKoin: payout.feeKoin,
    payoutBeforeAgencyKoin: payout.netKoin,
    agencyCommissionPct,
    agencyBase,
    agencyCutKoin,
    creatorNetKoin,
    creatorNetUsdt: creatorNetKoin,
    creatorNetVes,
    agencyCutVes,
    platformFeeVes,
    creatorRetentionPct,
    rawPlatformCalc: payout,
  };
}

/**
 * Simula una cartera multi-perfil de Agencia con N creadoras distribuidas en distintos niveles.
 */
export function simulateAgencyPortfolio(params: {
  agencyName: string;
  commissionPct?: number;
  tasaParalelo?: number;
  profiles: Array<{ username: string; monthlyGrossKoin: number; historicalEarnedKoin: number }>;
}) {
  const commissionPct = params.commissionPct ?? DEFAULT_AGENCY_COMMISSION_PCT;
  const tasaParalelo = params.tasaParalelo ?? DEFAULT_VES_FALLBACK_RATE;

  const perProfile = params.profiles.map((p) => ({
    username: p.username,
    split: calculateFullRevenueSplit({
      grossKoin: p.monthlyGrossKoin,
      totalEarnedKoin: p.historicalEarnedKoin,
      tasaParalelo,
      agencyCommissionPct: commissionPct,
      agencyBase: "creator_payout",
      country: "VE",
    }),
  }));

  const totals = perProfile.reduce(
    (acc, item) => ({
      grossKoin: Number((acc.grossKoin + item.split.grossKoin).toFixed(2)),
      platformFeeKoin: Number((acc.platformFeeKoin + item.split.platformFeeKoin).toFixed(2)),
      agencyCutKoin: Number((acc.agencyCutKoin + item.split.agencyCutKoin).toFixed(2)),
      creatorNetKoin: Number((acc.creatorNetKoin + item.split.creatorNetKoin).toFixed(2)),
    }),
    { grossKoin: 0, platformFeeKoin: 0, agencyCutKoin: 0, creatorNetKoin: 0 }
  );

  return {
    agencyName: params.agencyName,
    commissionPct,
    tasaParalelo,
    profilesCount: perProfile.length,
    perProfile,
    totals: {
      ...totals,
      agencyCutVes: Number((totals.agencyCutKoin * tasaParalelo).toFixed(2)),
      creatorNetVes: Number((totals.creatorNetKoin * tasaParalelo).toFixed(2)),
    },
  };
}

// ============================================================================
// (B) GENERADOR Y VALIDADOR ESTRICTO DE URLs CON UTMs Y REFERIDOS
// ============================================================================

export interface CampaignUrlInput {
  targetPath: "/" | "/registro" | "/komestible" | "/koinciden" | `/${string}`;
  rol?: RegisterRoleParam;
  categoria?: CatalogCategoryParam;
  utmSource: UtmSource;
  utmMedium: UtmMedium;
  utmCampaign: string;
  utmContent: string;
  utmTerm?: string;
  ref: string;
  baseUrl?: string;
}

export interface UrlValidationResult {
  valid: boolean;
  url: string;
  errors: string[];
  warnings: string[];
  parsed?: {
    pathname: string;
    rol?: string;
    categoria?: string;
    utm_source: string;
    utm_medium: string;
    utm_campaign: string;
    utm_content: string;
    utm_term?: string;
    ref: string;
  };
}

function validateTargetPath(pathname: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!pathname.startsWith("/")) {
    errors.push(`La ruta debe iniciar con "/": recibido "${pathname}".`);
    return { errors, warnings };
  }

  if (["/", "/registro", "/komestible", "/koinciden"].includes(pathname)) {
    return { errors, warnings };
  }

  // Verificar si es perfil público /[username]
  const segments = pathname.slice(1).split("/").filter(Boolean);
  if (segments.length !== 1) {
    errors.push(
      `Ruta pública no válida para adquisición externa: "${pathname}". Usa "/", "/registro", "/komestible", "/koinciden" o "/<username>".`
    );
    return { errors, warnings };
  }

  const candidateUsername = segments[0];
  if (!USERNAME_REGEX.test(candidateUsername)) {
    errors.push(
      `Username en ruta "/${candidateUsername}" inválido: debe cumplir /^[a-z0-9_]{3,30}$/.`
    );
  }
  if (RESERVED_USERNAMES.has(candidateUsername)) {
    errors.push(`La ruta "/${candidateUsername}" pertenece a un namespace reservado del sistema.`);
  }

  return { errors, warnings };
}

/**
 * Construye una URL estrictamente normalizada para campañas de Kontenido.online
 * y la valida antes de devolverla.
 */
export function buildTrackedCampaignUrl(input: CampaignUrlInput): UrlValidationResult {
  const base = (input.baseUrl || BASE_DOMAIN).replace(/\/+$/, "");
  const cleanPath = input.targetPath.trim();
  const url = new URL(`${base}${cleanPath.startsWith("/") ? cleanPath : `/${cleanPath}`}`);

  if (input.rol) {
    url.searchParams.set("rol", input.rol.toLowerCase().trim());
  }
  if (input.categoria) {
    url.searchParams.set("categoria", input.categoria.toUpperCase().trim());
  }

  url.searchParams.set("utm_source", input.utmSource.toLowerCase().trim());
  url.searchParams.set("utm_medium", input.utmMedium.toLowerCase().trim());
  url.searchParams.set("utm_campaign", input.utmCampaign.toLowerCase().trim());
  url.searchParams.set("utm_content", input.utmContent.toLowerCase().trim());
  if (input.utmTerm?.trim()) {
    url.searchParams.set("utm_term", input.utmTerm.toLowerCase().trim());
  }
  url.searchParams.set("ref", input.ref.toLowerCase().trim());

  return validateTrackedUrl(url.toString());
}

/**
 * Valida una URL de campaña contra el esquema estricto de Kontenido.online.
 */
export function validateTrackedUrl(rawUrl: string): UrlValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl.trim());
  } catch {
    return {
      valid: false,
      url: rawUrl,
      errors: ["URL malformada: no pudo ser parseada con new URL()."],
      warnings: [],
    };
  }

  if (parsedUrl.protocol !== "https:") {
    errors.push(`Protocolo debe ser https:, recibido "${parsedUrl.protocol}".`);
  }

  if (!["kontenido.online", "www.kontenido.online"].includes(parsedUrl.hostname)) {
    errors.push(`Dominio debe ser kontenido.online, recibido "${parsedUrl.hostname}".`);
  }

  const pathCheck = validateTargetPath(parsedUrl.pathname);
  errors.push(...pathCheck.errors);
  warnings.push(...pathCheck.warnings);

  const sp = parsedUrl.searchParams;
  const utmSource = sp.get("utm_source") || "";
  const utmMedium = sp.get("utm_medium") || "";
  const utmCampaign = sp.get("utm_campaign") || "";
  const utmContent = sp.get("utm_content") || "";
  const utmTerm = sp.get("utm_term") || "";
  const ref = sp.get("ref") || "";
  const rol = sp.get("rol") || "";
  const categoria = sp.get("categoria") || "";

  if (!ALLOWED_UTM_SOURCES.includes(utmSource as UtmSource)) {
    errors.push(
      `utm_source inválido ("${utmSource}"). Permitidos: ${ALLOWED_UTM_SOURCES.join(", ")}.`
    );
  }

  if (!ALLOWED_UTM_MEDIUMS.includes(utmMedium as UtmMedium)) {
    errors.push(
      `utm_medium inválido ("${utmMedium}"). Permitidos: ${ALLOWED_UTM_MEDIUMS.join(", ")}.`
    );
  }

  if (!utmCampaign || !SLUG_REGEX.test(utmCampaign)) {
    errors.push(
      `utm_campaign obligatorio en snake_case minúsculas (/^[a-z0-9]+(?:_[a-z0-9]+)*$/). Recibido: "${utmCampaign}".`
    );
  }

  if (!utmContent || !SLUG_REGEX.test(utmContent)) {
    errors.push(
      `utm_content obligatorio en snake_case minúsculas (/^[a-z0-9]+(?:_[a-z0-9]+)*$/). Recibido: "${utmContent}".`
    );
  }

  if (utmTerm) {
    if (!SLUG_REGEX.test(utmTerm)) {
      errors.push(
        `utm_term si se incluye debe ser snake_case minúsculas. Recibido: "${utmTerm}".`
      );
    }
  } else {
    warnings.push("utm_term omitido: recomendado para segmentar dolor/audiencia (ej: creador_ve).");
  }

  if (!ref || !USERNAME_REGEX.test(ref)) {
    errors.push(
      `ref obligatorio: debe cumplir /^[a-z0-9_]{3,30}$/ (username o código de partner). Recibido: "${ref}".`
    );
  } else if (RESERVED_USERNAMES.has(ref)) {
    errors.push(`ref="${ref}" es un nombre reservado y no puede usarse como código de referido.`);
  }

  if (parsedUrl.pathname === "/registro") {
    if (!rol) {
      warnings.push(
        'Ruta /registro sin ?rol=creador|consumidor|agencia: el usuario verá el selector sin preselección.'
      );
    } else if (!ALLOWED_REGISTER_ROLES.includes(rol as RegisterRoleParam)) {
      errors.push(
        `Parámetro ?rol="${rol}" inválido. Permitidos: ${ALLOWED_REGISTER_ROLES.join(", ")}.`
      );
    }
  } else if (rol) {
    warnings.push(`Parámetro ?rol="${rol}" presente fuera de /registro.`);
  }

  if (categoria && !ALLOWED_CATALOG_CATEGORIES.includes(categoria as CatalogCategoryParam)) {
    errors.push(
      `Parámetro ?categoria="${categoria}" inválido. Permitidos: ${ALLOWED_CATALOG_CATEGORIES.join(", ")}.`
    );
  }

  for (const [key, val] of sp.entries()) {
    if (PII_LEAK_REGEX.test(val)) {
      errors.push(
        `Posible fuga de PII/contacto externo en parámetro "${key}=${val}". Prohibido incluir emails o teléfonos.`
      );
    }
  }

  return {
    valid: errors.length === 0,
    url: parsedUrl.toString(),
    errors,
    warnings,
    ...(errors.length === 0
      ? {
          parsed: {
            pathname: parsedUrl.pathname,
            ...(rol ? { rol } : {}),
            ...(categoria ? { categoria } : {}),
            utm_source: utmSource,
            utm_medium: utmMedium,
            utm_campaign: utmCampaign,
            utm_content: utmContent,
            ...(utmTerm ? { utm_term: utmTerm } : {}),
            ref,
          },
        }
      : {}),
  };
}

// ============================================================================
// EJECUCIÓN CLI Y REPORTES DE VERIFICACIÓN
// ============================================================================

function parseCliArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  for (const raw of argv) {
    if (!raw.startsWith("--")) continue;
    const eqIdx = raw.indexOf("=");
    if (eqIdx === -1) {
      args[raw.slice(2)] = true;
    } else {
      args[raw.slice(2, eqIdx)] = raw.slice(eqIdx + 1);
    }
  }
  return args;
}

function assertCondition(cond: boolean, message: string) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function runDefaultShowcase(useLiveRate: boolean) {
  let effectiveRate = DEFAULT_VES_FALLBACK_RATE;
  let rateSource = "Fallback de sistema (src/lib/dolarapi.ts)";

  if (useLiveRate) {
    const live = await getDolarRates(DEFAULT_VES_FALLBACK_RATE);
    effectiveRate = live.paralelo;
    rateSource = `${live.fuente} (${live.isFallback ? "fallback" : "live"})`;
  }

  console.log("========================================================================");
  console.log(" KONTENIDO.ONLINE — ACQUISITION ENGINE & REVENUE SPLIT CALCULATOR");
  console.log("========================================================================");
  console.log(`Tasa Paralelo VES/USD: ${effectiveRate} Bs./USDT | Fuente: ${rateSource}`);
  console.log(
    `Reglas activas (src/lib/commissions.ts): ${DEFAULT_COMMISSION_RULES.map(
      (r) => `Lv ${r.minLevel}-${r.maxLevel}=${r.feePct}%`
    ).join(" | ")}`
  );
  console.log("");

  // 1. Matriz de Reparto por Tramos (100, 250 y 1000 KOIN)
  const scenarios = [
    { label: "Tramo 1 Inicial (Lv 4 / 100 KOIN hist.)", gross: 100, earned: 100 },
    { label: "Tramo 2 Intermedio (Lv 36 / 900 KOIN hist.)", gross: 250, earned: 900 },
    { label: "Tramo 3 Top VIP (Lv 68 / 1700 KOIN hist.)", gross: 1000, earned: 1700 },
  ];

  console.log("--- 1. CALCULADORA DE REPARTO REAL (INDEPENDIENTE vs AGENCIA 10%) ---");
  for (const s of scenarios) {
    const indie = calculateFullRevenueSplit({
      grossKoin: s.gross,
      totalEarnedKoin: s.earned,
      tasaParalelo: effectiveRate,
      agencyCommissionPct: 0,
      country: "VE",
    });
    const withAgency = calculateFullRevenueSplit({
      grossKoin: s.gross,
      totalEarnedKoin: s.earned,
      tasaParalelo: effectiveRate,
      agencyCommissionPct: DEFAULT_AGENCY_COMMISSION_PCT,
      agencyBase: "creator_payout",
      country: "VE",
    });

    console.log(`\n[${s.label}] Retiro/Venta Bruta: ${s.gross.toFixed(2)} KOIN (Nivel ${indie.currentLevel}, Fee Plataforma ${indie.platformFeePct}%)`);
    console.log(
      `  • Independiente (0% Agencia): Fee=${indie.platformFeeKoin.toFixed(2)} KOIN | Neto Creadora=${indie.creatorNetKoin.toFixed(2)} KOIN (${indie.creatorRetentionPct}%) -> ${formatBs(indie.creatorNetVes)}`
    );
    console.log(
      `  • Con Agencia (${withAgency.agencyCommissionPct}% s/payout): Fee=${withAgency.platformFeeKoin.toFixed(2)} KOIN | Payout Base=${withAgency.payoutBeforeAgencyKoin.toFixed(2)} KOIN | Agencia=${withAgency.agencyCutKoin.toFixed(2)} KOIN (${formatBs(withAgency.agencyCutVes)}) | Neto Creadora=${withAgency.creatorNetKoin.toFixed(2)} KOIN (${withAgency.creatorRetentionPct}%) -> ${formatBs(withAgency.creatorNetVes)}`
    );
  }

  // 2. Proyección Multi-Perfil de Agencia B2B (5 perfiles iniciales)
  console.log("\n--- 2. SIMULACIÓN CARTERA B2B AGENCIA (5 PERFILES, 10% COMMISSION_PCT) ---");
  const agencySim = simulateAgencyPortfolio({
    agencyName: "Velvet Models VIP",
    commissionPct: DEFAULT_AGENCY_COMMISSION_PCT,
    tasaParalelo: effectiveRate,
    profiles: [
      { username: "sofia_ccs", monthlyGrossKoin: 400, historicalEarnedKoin: 1600 },
      { username: "valeria_mcy", monthlyGrossKoin: 250, historicalEarnedKoin: 900 },
      { username: "camila_val", monthlyGrossKoin: 180, historicalEarnedKoin: 400 },
      { username: "lucia_bqto", monthlyGrossKoin: 120, historicalEarnedKoin: 150 },
      { username: "natalia_mcbo", monthlyGrossKoin: 80, historicalEarnedKoin: 80 },
    ],
  });
  console.log(
    `Agencia "${agencySim.agencyName}" (${agencySim.profilesCount} perfiles): Bruto Total=${agencySim.totals.grossKoin.toFixed(2)} KOIN | Fee Plataforma=${agencySim.totals.platformFeeKoin.toFixed(2)} KOIN | Ingreso Agencia=${agencySim.totals.agencyCutKoin.toFixed(2)} KOIN (${formatBs(agencySim.totals.agencyCutVes)}) | Neto Creadoras=${agencySim.totals.creatorNetKoin.toFixed(2)} KOIN`
  );

  // 3. Generación y Validación Estricta de URLs con UTMs + ref
  console.log("\n--- 3. GENERACIÓN Y VALIDACIÓN ESTRICTA DE URLs UTM + REF ---");
  const campaigns: Array<{ name: string; input: CampaignUrlInput }> = [
    {
      name: "TikTok Creadora VE (Dolor PagoMóvil/USDT)",
      input: {
        targetPath: "/registro",
        rol: "creador",
        utmSource: "tiktok",
        utmMedium: "short_video",
        utmCampaign: "sprint14_creadoras_ve",
        utmContent: "hook_pagomovil_01",
        utmTerm: "creador_ve_sin_bloqueos",
        ref: "kontenido_growth",
      },
    },
    {
      name: "Instagram Reels Creadora Internacional (USDT 1:1)",
      input: {
        targetPath: "/registro",
        rol: "creador",
        utmSource: "instagram",
        utmMedium: "reel",
        utmCampaign: "sprint14_creadoras_intl",
        utmContent: "hook_usdt_90pct_02",
        utmTerm: "creador_latam_usdt",
        ref: "kontenido_growth",
      },
    },
    {
      name: "Outreach WhatsApp/X Agencias B2B",
      input: {
        targetPath: "/registro",
        rol: "agencia",
        utmSource: "x",
        utmMedium: "dm_outreach",
        utmCampaign: "b2b_agencias_lanzamiento",
        utmContent: "pitch_badge_multipanel_01",
        utmTerm: "agencia_ve_multi",
        ref: "partner_b2b_01",
      },
    },
    {
      name: "Embudo Viral KOMESTIBLE -> KOINCIDEN (Gratis)",
      input: {
        targetPath: "/komestible",
        utmSource: "tiktok",
        utmMedium: "short_video",
        utmCampaign: "komestible_viral_ve",
        utmContent: "hook_match_gratis_01",
        utmTerm: "discovery_gratis",
        ref: "komestible_club",
      },
    },
    {
      name: "Link en Bio Creadora (/[username])",
      input: {
        targetPath: "/sofia_ccs",
        utmSource: "instagram",
        utmMedium: "bio_link",
        utmCampaign: "creator_bio_alwayson",
        utmContent: "bio_cta_vip_10koin",
        utmTerm: "fan_directo",
        ref: "sofia_ccs",
      },
    },
  ];

  for (const c of campaigns) {
    const res = buildTrackedCampaignUrl(c.input);
    assertCondition(res.valid, `Campaña "${c.name}" falló validación: ${res.errors.join("; ")}`);
    console.log(`\n[OK] ${c.name}`);
    console.log(`  ${res.url}`);
  }

  // 4. Test negativo de validación estricta (debe rechazar URL malformada / sin ref / PII)
  const badUrl =
    "https://kontenido.online/registro?rol=creador&utm_source=TikTok&utm_medium=video&utm_campaign=Campaña 1&utm_content=04141234567";
  const badRes = validateTrackedUrl(badUrl);
  assertCondition(!badRes.valid && badRes.errors.length >= 4, "El validador debe rechazar URLs inválidas.");
  console.log("\n[OK - Bloqueo Anti-Error Verificado] Ejemplo de URL rechazada:");
  for (const err of badRes.errors) {
    console.log(`  ✗ ${err}`);
  }

  // Verificación de consistencia con src/lib/commissions.ts
  const tier1Check = calculateFullRevenueSplit({ grossKoin: 100, totalEarnedKoin: 0, agencyCommissionPct: 0 });
  const tier2Check = calculateFullRevenueSplit({ grossKoin: 100, totalEarnedKoin: 775, agencyCommissionPct: 0 });
  const tier3Check = calculateFullRevenueSplit({ grossKoin: 100, totalEarnedKoin: 1525, agencyCommissionPct: 0 });
  assertCondition(tier1Check.platformFeePct === 20 && tier1Check.creatorNetKoin === 80, "Tier 1 mismatch");
  assertCondition(tier2Check.platformFeePct === 15 && tier2Check.creatorNetKoin === 85, "Tier 2 mismatch");
  assertCondition(tier3Check.platformFeePct === 10 && tier3Check.creatorNetKoin === 90, "Tier 3 mismatch");

  console.log("\n✅ Todas las validaciones y cálculos contra src/lib/commissions.ts pasaron correctamente.");
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const mode = typeof args.mode === "string" ? args.mode : "showcase";
  const useLiveRate = args["live-rate"] === true;

  if (mode === "showcase") {
    await runDefaultShowcase(useLiveRate);
    return;
  }

  if (mode === "payout") {
    let rate = Number(args.rate || DEFAULT_VES_FALLBACK_RATE);
    if (useLiveRate) {
      const live = await getDolarRates(DEFAULT_VES_FALLBACK_RATE);
      rate = live.paralelo;
    }
    const res = calculateFullRevenueSplit({
      grossKoin: Number(args.gross || 100),
      totalEarnedKoin: Number(args.earned || 0),
      creatorLevel: args.level !== undefined ? Number(args.level) : undefined,
      tasaParalelo: rate,
      agencyCommissionPct: Number(args.agency || 0),
      agencyBase: args["agency-base"] === "gross" ? "gross" : "creator_payout",
      country: args.country === "INTL" ? "INTL" : "VE",
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (mode === "url") {
    const res = buildTrackedCampaignUrl({
      targetPath: (args.path as CampaignUrlInput["targetPath"]) || "/registro",
      rol: args.rol as RegisterRoleParam | undefined,
      categoria: args.categoria as CatalogCategoryParam | undefined,
      utmSource: (args.source as UtmSource) || "tiktok",
      utmMedium: (args.medium as UtmMedium) || "short_video",
      utmCampaign: String(args.campaign || "sprint14_creadoras_ve"),
      utmContent: String(args.content || "hook_01"),
      utmTerm: typeof args.term === "string" ? args.term : undefined,
      ref: String(args.ref || "kontenido_growth"),
    });
    console.log(JSON.stringify(res, null, 2));
    if (!res.valid) process.exitCode = 1;
    return;
  }

  if (mode === "validate") {
    const urlStr = String(args.url || "");
    const res = validateTrackedUrl(urlStr);
    console.log(JSON.stringify(res, null, 2));
    if (!res.valid) process.exitCode = 1;
    return;
  }

  console.error(`Modo desconocido: ${mode}. Usa showcase | payout | url | validate.`);
  process.exitCode = 1;
}

const isDirectExecution =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.includes("campaign-tools");

if (isDirectExecution) {
  main().catch((err) => {
    console.error("Error ejecutando campaign-tools.ts:", err);
    process.exitCode = 1;
  });
}
