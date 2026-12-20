import test, { describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { getTableConfig } from "drizzle-orm/sqlite-core";

import {
  DEFAULT_COMMISSION_RULES,
  parseCreatorCommissionRules,
  getCreatorCommissionTier,
  calculateCreatorPayout,
} from "@/lib/commissions";
import {
  validateNoExternalContact,
  validateUsernameNoExternalContact,
} from "@/lib/contentFilter";
import {
  calculateExactAge,
  parseVenezuelanId,
  levenshtein,
  cleanNames,
  normalizeLabel,
  findLabelIndex,
} from "@/lib/cedulaParser";
import {
  COUNTRIES,
  USDT_NETWORKS,
  isVenezuelanUser,
  getCountryMeta,
  normalizeGenderValue,
  getUserGenderMeta,
  parseInterestedIn,
  serializeInterestedIn,
  matchesGenderPreference,
} from "@/lib/countries";
import { calculateUserLevel, formatKoin, getVipBadgeClass } from "@/lib/utils";
import { formatBs, getDolarRates } from "@/lib/dolarapi";
import {
  normalizeUploadMimeType,
  sanitizeUploadFilename,
  resolveUploadTarget,
} from "@/lib/r2/uploads";
import * as schema from "@/lib/db/schema";

const ROOT_DIR = path.resolve(process.cwd());

function formatDateIso(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function buildIcaoCheckDigit(field: string): number {
  const weights = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    const ch = field[i];
    let val = 0;
    if (ch >= "0" && ch <= "9") val = ch.charCodeAt(0) - 48;
    else if (ch >= "A" && ch <= "Z") val = ch.charCodeAt(0) - 55;
    sum += val * weights[i % 3];
  }
  return sum % 10;
}

describe("1. src/lib/commissions.ts — Tramos y Liquidaciones de Creadoras", () => {
  test("DEFAULT_COMMISSION_RULES cubre continuamente niveles 0..100 con 20%, 15%, 10%", () => {
    assert.equal(DEFAULT_COMMISSION_RULES.length, 3);
    assert.deepEqual(
      DEFAULT_COMMISSION_RULES.map((r) => [r.minLevel, r.maxLevel, r.feePct]),
      [
        [0, 30, 20],
        [31, 60, 15],
        [61, 100, 10],
      ]
    );
  });

  test("getCreatorCommissionTier respeta límites exactos de nivel (0, 30, 31, 60, 61, 100) y clamping", () => {
    const t0 = getCreatorCommissionTier(0, undefined, 0);
    assert.equal(t0.tierNumber, 1);
    assert.equal(t0.feePct, 20);
    assert.equal(t0.nextLevelTarget, 31);
    assert.equal(t0.nextFeePct, 15);

    const t30 = getCreatorCommissionTier(750, undefined, 0); // 750 / 25 = 30
    assert.equal(t30.currentLevel, 30);
    assert.equal(t30.feePct, 20);
    assert.equal(t30.levelsToNextTier, 1);

    const t31 = getCreatorCommissionTier(775, undefined, 0); // 775 / 25 = 31
    assert.equal(t31.currentLevel, 31);
    assert.equal(t31.tierNumber, 2);
    assert.equal(t31.feePct, 15);
    assert.equal(t31.nextLevelTarget, 61);

    const t60 = getCreatorCommissionTier(0, undefined, 60);
    assert.equal(t60.currentLevel, 60);
    assert.equal(t60.feePct, 15);

    const t61 = getCreatorCommissionTier(0, undefined, 61);
    assert.equal(t61.currentLevel, 61);
    assert.equal(t61.tierNumber, 3);
    assert.equal(t61.feePct, 10);
    assert.equal(t61.nextLevelTarget, null);
    assert.equal(t61.levelsToNextTier, 0);

    const clampedHigh = getCreatorCommissionTier(999999, undefined, 150);
    assert.equal(clampedHigh.currentLevel, 100);
    assert.equal(clampedHigh.feePct, 10);

    const clampedNeg = getCreatorCommissionTier(-500, undefined, -10);
    assert.equal(clampedNeg.currentLevel, 0);
    assert.equal(clampedNeg.feePct, 20);
  });

  test("parseCreatorCommissionRules soporta JSON custom ordenado, Map/Record y fallback ante JSON inválido", () => {
    const customJson = JSON.stringify([
      { id: "vip", minLevel: 50, maxLevel: 100, feePct: 8, name: "VIP" },
      { id: "base", minLevel: 0, maxLevel: 49, feePct: 22, name: "Base" },
    ]);
    const fromMap = parseCreatorCommissionRules(
      new Map([["creator_commission_rules_json", customJson]])
    );
    assert.equal(fromMap.length, 2);
    assert.equal(fromMap[0].id, "base");
    assert.equal(fromMap[1].feePct, 8);

    const fromBadJson = parseCreatorCommissionRules({
      creator_commission_rules_json: "{not-valid-json",
      fee_tier1_pct: "25",
      fee_tier2_pct: "18",
      fee_tier3_pct: "12",
    });
    assert.deepEqual(
      fromBadJson.map((r) => r.feePct),
      [25, 18, 12]
    );
  });

  test("calculateCreatorPayout redondea a 2 decimales y protege contra montos negativos o cero", () => {
    const calc = calculateCreatorPayout(100, 0, 1030.88, undefined, 10);
    assert.equal(calc.grossKoin, 100);
    assert.equal(calc.feePct, 20);
    assert.equal(calc.feeKoin, 20);
    assert.equal(calc.netKoin, 80);
    assert.equal(calc.netVes, 82470.4);

    const fractional = calculateCreatorPayout(33.33, 800, 1000, undefined, 40); // 15%
    assert.equal(fractional.feeKoin, 5);
    assert.equal(fractional.netKoin, 28.33);
    assert.equal(fractional.netVes, 28330);

    const negative = calculateCreatorPayout(-25, 0, 1030.88);
    assert.equal(negative.grossKoin, 0);
    assert.equal(negative.feeKoin, 0);
    assert.equal(negative.netKoin, 0);
    assert.equal(negative.netVes, 0);
  });
});

describe("2. src/lib/contentFilter.ts — Filtro Anti-Fuga y Falsos Positivos", () => {
  test("bloquea teléfonos venezolanos (+58, 0412/0414/0424/0416/0426/0212) con separadores", () => {
    const samples = [
      "Escríbeme al 0412-555-1234",
      "Mi número es +58 414 987 6543",
      "Llámame al 0424.123.4567 hoy",
      "Caracas oficina 0212-5550199",
      "Contacto 0416 111 22 33",
      "Disponible 04261234567",
    ];
    for (const sample of samples) {
      const res = validateNoExternalContact(sample, "Bio");
      assert.equal(res.valid, false, `Debió bloquear teléfono: ${sample}`);
      assert.equal(res.detectedType, "PHONE");
      assert.ok(res.error?.startsWith("🚫 Bio: "));
    }
  });

  test("bloquea teléfonos internacionales y secuencias >= 7 dígitos", () => {
    const intl = ["Call +1 305 555 0192", "Mi tel +34 612 345 678", "Codigo 12345678"];
    for (const sample of intl) {
      const res = validateNoExternalContact(sample);
      assert.equal(res.valid, false, `Debió bloquear: ${sample}`);
      assert.equal(res.detectedType, "PHONE");
    }
  });

  test("bloquea correos estándar, ofuscados y dominios de correo", () => {
    const emails = [
      "escríbeme a model@gmail.com",
      "mi correo es luna [at] outlook punto com",
      "contacto: estrella(at)yahoo dot es",
      "usuario arroba protonmail.com",
      "búscame en hotmail.com",
    ];
    for (const sample of emails) {
      const res = validateNoExternalContact(sample);
      assert.equal(res.valid, false, `Debió bloquear email: ${sample}`);
      assert.equal(res.detectedType, "EMAIL");
    }
  });

  test("bloquea WhatsApp, Telegram, Zelle, pagos externos y URLs externas; permite kontenido.online", () => {
    const externalApps = [
      "Escríbeme por WhatsApp",
      "Pasa por mi Telegram",
      "Acepto Zelle y Zinli directo",
      "Paga por PayPal privado",
      "Sígueme en insta o tiktok",
      "Mi link en t.me/ejemplo y wa.me/58412",
      "Mira mi OnlyFans",
    ];
    for (const sample of externalApps) {
      const res = validateNoExternalContact(sample);
      assert.equal(res.valid, false, `Debió bloquear app externa: ${sample}`);
      assert.equal(res.detectedType, "EXTERNAL_APP");
    }

    const externalUrl = validateNoExternalContact("Entra en https://sitio-externo.com/perfil");
    assert.equal(externalUrl.valid, false);
    assert.equal(externalUrl.detectedType, "EXTERNAL_LINK");

    const wwwUrl = validateNoExternalContact("Visita www.otrared.net");
    assert.equal(wwwUrl.valid, false);
    assert.equal(wwwUrl.detectedType, "EXTERNAL_LINK");

    const allowedInternal = validateNoExternalContact(
      "Mira mi galería en https://www.kontenido.online/valeria o https://kontenido.online/valeria"
    );
    assert.equal(allowedInternal.valid, true);
  });

  test("evita falsos positivos en textos comerciales legítimos y entradas vacías", () => {
    const safeTexts = [
      "",
      "   ",
      null,
      undefined,
      "Hola amor, en este instante estoy grabando contenido nuevo para ti.",
      "Suscripción VIP por 25 KOIN al mes. Pack de 12 fotos y 3 videos en HD.",
      "Desde Caracas para el mundo, gracias por tu apoyo en KONTENIDO.",
      "Disponible hasta el 15/12 para sesiones personalizadas aquí en el chat.",
      "Promoción válida hasta el 20/12/2026 por 1,500.00 KOIN.",
      "2x1 en packs de fotos y videos exclusivos hoy.",
      "Recarga tus KOIN con PagoMóvil o Binance dentro de tu billetera en /cuenta.",
      "Hola.Me encanta compartir contigo aquí.",
      "Mira mi perfil en kontenido.online/valeria o habla con @kontenido_ve",
    ];
    for (const sample of safeTexts) {
      const res = validateNoExternalContact(sample);
      assert.equal(res.valid, true, `Falso positivo detectado para: ${String(sample)}`);
    }
  });

  test("bloquea todas las redes sociales, ofuscaciones (leetspeak/Unicode/espacios/emojis) y evasiones por fuera", () => {
    const socialSamples = [
      "Sígueme en x.com/valeria o twitter",
      "Mi snapchat es valeria o búscame en discord.gg/vip",
      "Canal youtube.com/c/valeria y twitch.tv/valeria",
      "También estoy en threads, reddit.com/u/valeria y linktr.ee/valeria",
      "Pásate por fansly, manyvids, patreon o cafecito.app/valeria",
      "Escríbeme por t3l3gr4m o 1nst4gr4m o wh@ts@pp o t1kt0k o 0nlyf4ns",
      "Búscame en 𝓲𝓷𝓼𝓽𝓪𝓰𝓻𝓪𝓶 o tеlеgrаm",
      "Mi i n s t a g r a m y t.e.l.e.g.r.a.m y mi i.g: maria",
      "tg:valeria o ig_valeria o wsp maria",
      "Conéctate en badoo o tinder",
      "Paga directo a mi binance pay",
    ];
    for (const sample of socialSamples) {
      const res = validateNoExternalContact(sample, "Descripción");
      assert.equal(res.valid, false, `Debió bloquear red social u ofuscación: ${sample}`);
      assert.ok(
        res.detectedType === "EXTERNAL_APP" || res.detectedType === "CIRCUMVENTION",
        `Tipo inesperado para ${sample}: ${res.detectedType}`
      );
    }

    const phoneBypassSamples = [
      "Llámame al (0412) 555/12/34",
      "Mi número es 0️⃣4️⃣1️⃣4️⃣ 1️⃣2️⃣3️⃣ 4️⃣5️⃣ 6️⃣7️⃣",
      "Escribe al O412-555-1234",
      "Mi tlf empieza en 0412 y termina en 5551234",
      "cero cuatro doce cinco cinco cinco doce treinta",
    ];
    for (const sample of phoneBypassSamples) {
      const res = validateNoExternalContact(sample, "Chat");
      assert.equal(res.valid, false, `Debió bloquear teléfono ofuscado: ${sample}`);
      assert.equal(res.detectedType, "PHONE");
    }

    const circumventionSamples = [
      "Hablemos por fuera de la web",
      "Escríbeme al privado de otra app",
      "Te espero en el avioncito",
      "Búscame en la camarita o en mi página azul",
      "Pásame tu número de contacto",
      "Escríbeme a @valeria_vip",
      "Salgamos de kontenido",
    ];
    for (const sample of circumventionSamples) {
      const res = validateNoExternalContact(sample, "El mensaje");
      assert.equal(res.valid, false, `Debió bloquear evasión: ${sample}`);
      assert.equal(res.detectedType, "CIRCUMVENTION");
    }
  });

  test("validateUsernameNoExternalContact bloquea teléfonos y redes en usernames sin falsos positivos", () => {
    const forbiddenUsernames = [
      "04125551234",
      "sofia_04141234567",
      "ig_sofia",
      "sofia_tg",
      "telegram_vip",
      "valeria_tiktok",
      "wsp_maria",
    ];
    for (const uname of forbiddenUsernames) {
      const res = validateUsernameNoExternalContact(uname);
      assert.equal(res.valid, false, `Debió rechazar username: ${uname}`);
    }

    const validUsernames = ["vanessa_ve", "trigo_oficial", "santiago_20", "laura_vip"];
    for (const uname of validUsernames) {
      const res = validateUsernameNoExternalContact(uname);
      assert.equal(res.valid, true, `Falso positivo en username: ${uname}`);
    }
  });

  test("cobertura completa anti-fuga en todas las server actions y formularios UI", () => {
    const serverFiles = [
      "src/lib/posts.ts",
      "src/actions/chat.ts",
      "src/actions/creator.ts",
      "src/actions/komestible.ts",
      "src/actions/agency.ts",
      "src/actions/auth.ts",
    ];
    for (const rel of serverFiles) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      assert.ok(
        content.includes("enforceNoExternalContact") ||
          content.includes("enforceUsernameNoExternalContact"),
        `Falta enforcement anti-fuga en ${rel}`
      );
    }

    const uiFiles = [
      "src/components/CreatorChatRoom.tsx",
      "src/components/KoincidenSpace.tsx",
      "src/components/ProfileForm.tsx",
      "src/components/SocialPostComposer.tsx",
      "src/components/KomestibleHub.tsx",
      "src/components/BasicProfileCard.tsx",
      "src/components/CreatorPlansManager.tsx",
      "src/components/AgencyPanelClient.tsx",
      "src/components/AgencyOnboardingForm.tsx",
      "src/app/registro/page.tsx",
    ];
    for (const rel of uiFiles) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      assert.ok(
        content.includes("validateNoExternalContact") ||
          content.includes("validateUsernameNoExternalContact"),
        `Falta validación cliente anti-fuga en ${rel}`
      );
    }
  });
});

describe("3. src/lib/cedulaParser.ts — Cédula VE, MRZ y Mayoría de Edad (+18)", () => {
  test("calculateExactAge valida frontera exacta de +18 y rechaza fechas inválidas", () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const d = now.getDate();

    const exact18 = formatDateIso(y - 18, m, d);
    assert.equal(calculateExactAge(exact18), 18);

    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const almost18 = formatDateIso(
      tomorrow.getFullYear() - 18,
      tomorrow.getMonth() + 1,
      tomorrow.getDate()
    );
    assert.equal(calculateExactAge(almost18), 17);

    assert.equal(calculateExactAge("2025-02-29"), null); // 2025 no es bisiesto
    assert.equal(calculateExactAge("1995-13-01"), null);
    assert.equal(calculateExactAge("01/01/1995"), null);
  });

  test("parseVenezuelanId extrae cédula V-, nombres, fecha y valida adulto (+18)", () => {
    const sampleOcr = `
      REPUBLICA BOLIVARIANA DE VENEZUELA
      CEDULA DE IDENTIDAD
      V-18.452.921
      APELLIDOS PEREZ GOMEZ
      NOMBRES MARIA ALEJANDRA
      F. NACIMIENTO 14/03/1996
      NACIONALIDAD VENEZOLANA
      EXPEDICION 10/05/2021 VENCIMIENTO 10/05/2031
    `;
    const parsed = parseVenezuelanId(sampleOcr, "CEDULA_VE");
    assert.equal(parsed.cedula, "V-18452921");
    assert.equal(parsed.rawCedula, "18452921");
    assert.equal(parsed.apellidos, "PEREZ GOMEZ");
    assert.equal(parsed.nombres, "MARIA ALEJANDRA");
    assert.equal(parsed.fullName, "MARIA ALEJANDRA PEREZ GOMEZ");
    assert.equal(parsed.birthDateIso, "1996-03-14");
    assert.equal(parsed.fechaNacimiento, "14/03/1996");
    assert.equal(parsed.isAdult, true);
    assert.ok((parsed.age ?? 0) >= 18);
    assert.equal(parsed.birthDateSource, "LABEL_MATCH");
    assert.ok((parsed.documentMarkersFound ?? 0) >= 5);
  });

  test("parseVenezuelanId marca isAdult=false para menores de 18 años y soporta fecha textual", () => {
    const minorYear = new Date().getFullYear() - 16;
    const sampleMinor = `
      REPUBLICA BOLIVARIANA DE VENEZUELA
      CEDULA DE IDENTIDAD
      E-82123456
      APELLIDOS ROJAS DIAZ
      NOMBRES CARLOS EDUARDO
      NACIMIENTO 14 MAR ${minorYear}
    `;
    const parsed = parseVenezuelanId(sampleMinor, "CEDULA_VE");
    assert.equal(parsed.cedula, "E-82123456");
    assert.equal(parsed.birthDateIso, `${minorYear}-03-14`);
    assert.equal(parsed.isAdult, false);
    assert.ok((parsed.age ?? 99) < 18);
  });

  test("parseVenezuelanId parsea zona MRZ TD3 de pasaporte con dígito verificador ICAO y reparación OCR", () => {
    const dob = "940520"; // 1994-05-20
    const dobCheck = buildIcaoCheckDigit(dob);
    const exp = "300101";
    const expCheck = buildIcaoCheckDigit(exp);
    // Simular O en vez de 0 en dob (fixMrzDigits) con apellido simple según regex /[PIAC][A-Z<][A-Z<]{3}[A-Z]+<<[A-Z<]+/
    const mrzText = [
      "P<VENRODRIGUEZ<<ANA<LUCIA<<<<<<<<<<<<<<<<<<<",
      `AB12345670VEN94O52O${dobCheck}F${exp}${expCheck}<<<<<<<<<<<<<<04`,
    ].join("\n");

    const parsed = parseVenezuelanId(mrzText, "PASSPORT");
    assert.equal(parsed.mrzValid, true);
    assert.equal(parsed.birthDateSource, "MRZ");
    assert.equal(parsed.birthDateIso, "1994-05-20");
    assert.equal(parsed.isAdult, true);
    assert.equal(parsed.cedula, "AB1234567");
    assert.equal(parsed.fullName, "ANA LUCIA RODRIGUEZ");

    // Contrato conocido: con apellido compuesto (RODRIGUEZ<PEREZ), MRZ igual valida fecha/edad/doc aunque fullName cae a heurística
    const mrzCompound = [
      "P<VENRODRIGUEZ<PEREZ<<ANA<LUCIA<<<<<<<<<<<<<",
      `AB12345670VEN94O52O${dobCheck}F${exp}${expCheck}<<<<<<<<<<<<<<04`,
    ].join("\n");
    const parsedCompound = parseVenezuelanId(mrzCompound, "PASSPORT");
    assert.equal(parsedCompound.mrzValid, true);
    assert.equal(parsedCompound.birthDateIso, "1994-05-20");
    assert.equal(parsedCompound.isAdult, true);
    assert.equal(parsedCompound.cedula, "AB1234567");
  });

  test("parseVenezuelanId maneja entrada vacía y utilidades auxiliares (levenshtein, cleanNames, findLabelIndex)", () => {
    const empty = parseVenezuelanId("");
    assert.equal(empty.cedula, "");
    assert.equal(empty.isAdult, false);
    assert.equal(empty.birthDateSource, "NONE");

    assert.equal(levenshtein("APELLIDOS", "APELIDOS"), 1);
    assert.equal(normalizeLabel("AAAPPEELLIIDDOOSS:"), "APELIDOS");
    assert.equal(cleanNames("SAIME MARIA ELENA VIZCAINO"), "MARIA ELENA");
    assert.ok(findLabelIndex("F. NACIMIEN7O 01/01/1990", "NACIMIENTO") >= 0);
  });
});

describe("4. src/lib/countries.ts — Normalización País, Género e Intereses", () => {
  test("isVenezuelanUser e getCountryMeta distinguen VE vs internacional con retrocompatibilidad", () => {
    assert.equal(isVenezuelanUser("VE"), true);
    assert.equal(isVenezuelanUser(" ve "), true);
    assert.equal(isVenezuelanUser(null), true);
    assert.equal(isVenezuelanUser(undefined), true);
    assert.equal(isVenezuelanUser("CO"), false);
    assert.equal(isVenezuelanUser("US"), false);
    assert.equal(isVenezuelanUser("OTHER"), false);

    assert.equal(getCountryMeta("CO").name, "Colombia");
    assert.equal(getCountryMeta("OTHER").code, "OTHER");
    assert.equal(getCountryMeta("ZZ").name, "ZZ");
    assert.ok(COUNTRIES.some((c) => c.code === "VE" && c.isVenezuela));
    assert.ok(USDT_NETWORKS.some((n) => n.value === "TRC20"));
  });

  test("normalizeGenderValue normaliza acentos, espacios y mapea legacy TRANSEXUAL/TRANS -> TRANSGENERO", () => {
    assert.equal(normalizeGenderValue(" mujer "), "MUJER");
    assert.equal(normalizeGenderValue("HOMBRE"), "HOMBRE");
    assert.equal(normalizeGenderValue("pareja"), "PAREJA");
    assert.equal(normalizeGenderValue("Transgénero"), "TRANSGENERO");
    assert.equal(normalizeGenderValue("TRANSEXUAL"), "TRANSGENERO");
    assert.equal(normalizeGenderValue("trans"), "TRANSGENERO");
    assert.equal(normalizeGenderValue("OTRO"), null);
    assert.equal(normalizeGenderValue(null), null);

    assert.equal(getUserGenderMeta("TRANSEXUAL").value, "TRANSGENERO");
    assert.equal(getUserGenderMeta("DESCONOCIDO").value, "OTRO");
  });

  test("parseInterestedIn, serializeInterestedIn y matchesGenderPreference deduplican y validan", () => {
    assert.deepEqual(parseInterestedIn('["MUJER","TRANSEXUAL","MUJER"]'), ["MUJER", "TRANSGENERO"]);
    assert.deepEqual(parseInterestedIn("hombre, pareja, invalid"), ["HOMBRE", "PAREJA"]);
    assert.equal(serializeInterestedIn(["mujer", "TRANSEXUAL", "mujer"]), '["MUJER","TRANSGENERO"]');
    assert.equal(serializeInterestedIn(["invalid", ""]), null);

    assert.equal(matchesGenderPreference("TRANSEXUAL", ["TRANSGENERO"]), true);
    assert.equal(matchesGenderPreference("HOMBRE", ["MUJER"]), false);
    assert.equal(matchesGenderPreference(null, ["MUJER"]), false);
    assert.equal(matchesGenderPreference(null, []), true);
  });
});

describe("5. Utilidades Financieras, DolarAPI Fallback y R2 Uploads", () => {
  test("calculateUserLevel y formatKoin / getVipBadgeClass respetan escala 0..100", () => {
    assert.equal(calculateUserLevel(0), 0);
    assert.equal(calculateUserLevel(1), 1);
    assert.equal(calculateUserLevel(20), 1);
    assert.equal(calculateUserLevel(21), 2);
    assert.equal(calculateUserLevel(50), 2);
    assert.equal(calculateUserLevel(51), 3);
    assert.equal(calculateUserLevel(100), 3);
    assert.equal(calculateUserLevel(150), 4);
    assert.equal(calculateUserLevel(200), 5);
    assert.equal(calculateUserLevel(250), 6);
    assert.equal(calculateUserLevel(5000), 100);
    assert.equal(calculateUserLevel(999999), 100);

    assert.equal(getVipBadgeClass("ULTRA"), "vip-badge-ultra");
    assert.equal(getVipBadgeClass("Platino"), "vip-badge-platinum");
    assert.ok(formatKoin(null).includes("0"));
    assert.ok(formatBs(null).includes("0"));
  });

  test("getDolarRates cae de forma segura a fallbackRate si ve.dolarapi.com falla o expira", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("Simulated network timeout");
    }) as typeof fetch;

    try {
      const info = await getDolarRates(1125.5);
      assert.equal(info.isFallback, true);
      assert.equal(info.paralelo, 1125.5);
      assert.equal(info.fuente, "Respaldo del Sistema");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("resolveUploadTarget valida tamaños, categorías, bucket privado KYC y sanitización", () => {
    assert.equal(normalizeUploadMimeType("video/mp4;codecs=avc1", "clip.mp4"), "video/mp4");
    assert.equal(normalizeUploadMimeType("application/octet-stream", "foto.heic"), "image/heic");
    assert.equal(sanitizeUploadFilename("../../mi foto ñ!.png", "png"), "mi_foto_n_.png");

    const kyc = resolveUploadTarget({
      userId: "user-123",
      filename: "cedula frontal.jpg",
      contentType: "image/jpeg",
      sizeBytes: 500_000,
      category: "kyc",
    });
    assert.equal(kyc.ok, true);
    if (kyc.ok) {
      assert.ok(kyc.target.key.startsWith("creators/user-123/kyc/"));
      assert.equal(kyc.target.isImage, true);
    }

    const bigImg = resolveUploadTarget({
      userId: "user-123",
      filename: "huge.jpg",
      contentType: "image/jpeg",
      sizeBytes: 16 * 1024 * 1024,
      category: "post",
    });
    assert.equal(bigImg.ok, false);

    const komVideo = resolveUploadTarget({
      userId: "user-123",
      filename: "video.mp4",
      contentType: "video/mp4",
      sizeBytes: 1024 * 1024,
      category: "komestible",
    });
    assert.equal(komVideo.ok, false);
  });
});

describe("6. Contratos Estructurales: Schema Turso, Middleware, Rutas y SQL Ops", () => {
  test("src/lib/db/schema.ts exporta todas las tablas esperadas con sus nombres SQLite exactos", () => {
    const expectedTables: Array<[keyof typeof schema, string]> = [
      ["users", "users"],
      ["profiles", "profiles"],
      ["wallets", "wallets"],
      ["userLevels", "user_levels"],
      ["vipMemberships", "vip_memberships"],
      ["walletTransactions", "wallet_transactions"],
      ["banks", "banks"],
      ["paymentMethods", "payment_methods"],
      ["posts", "posts"],
      ["mediaAssets", "media_assets"],
      ["packages", "packages"],
      ["packageItems", "package_items"],
      ["purchases", "purchases"],
      ["creatorSubscriptionPlans", "creator_subscription_plans"],
      ["subscriptions", "subscriptions"],
      ["messages", "messages"],
      ["messageMedia", "message_media"],
      ["chatPasses", "chat_passes"],
      ["payouts", "payouts"],
      ["kycDocuments", "kyc_documents"],
      ["creatorContracts", "creator_contracts"],
      ["downloadInfractions", "download_infractions"],
      ["agencies", "agencies"],
      ["agencyCreators", "agency_creators"],
      ["moderationFlags", "moderation_flags"],
      ["auditLog", "audit_log"],
      ["settings", "settings"],
      ["profileLikes", "profile_likes"],
      ["profileFavorites", "profile_favorites"],
      ["komestiblePhotos", "komestible_photos"],
      ["komestibleSwipes", "komestible_swipes"],
      ["komestiblePhotoRatings", "komestible_photo_ratings"],
      ["komestibleMatches", "komestible_matches"],
      ["koincidenMessages", "koinciden_messages"],
      ["emailLogs", "email_logs"],
    ];

    for (const [exportKey, sqlName] of expectedTables) {
      const table = schema[exportKey];
      assert.ok(table, `Falta exportar tabla ${String(exportKey)} en schema.ts`);
      const cfg = getTableConfig(table as any);
      assert.equal(cfg.name, sqlName);
    }
  });

  test("src/middleware.ts protege /admin, /panel, /agencia, /cuenta, /koinciden y redirige SUSPENDED", () => {
    const mwSource = fs.readFileSync(path.join(ROOT_DIR, "src/middleware.ts"), "utf-8");

    for (const routePrefix of ["/admin", "/panel", "/agencia", "/cuenta", "/koinciden", "/suspendido"]) {
      assert.ok(mwSource.includes(`"${routePrefix}"`), `Middleware debe referenciar ${routePrefix}`);
    }
    assert.ok(mwSource.includes('user.status === "SUSPENDED"'));
    assert.ok(mwSource.includes('user.role !== "SUPER_ADMIN"'));
    assert.ok(mwSource.includes('pathname.startsWith("/api/auth")'));
    assert.ok(mwSource.includes('pathname.startsWith("/api/cron")'));
    assert.ok(mwSource.includes("nextUrl.search"));
    assert.ok(mwSource.includes("matcher:"));
  });

  test("vercel.json programa cron /api/cron/payouts y archivos trackeados no exponen credenciales por defecto", () => {
    const vercelRaw = fs.readFileSync(path.join(ROOT_DIR, "vercel.json"), "utf-8");
    const vercelCfg = JSON.parse(vercelRaw);
    assert.ok(
      Array.isArray(vercelCfg.crons) &&
        vercelCfg.crons.some((c: any) => c.path === "/api/cron/payouts" && typeof c.schedule === "string"),
      "vercel.json debe programar /api/cron/payouts"
    );

    const seedText = fs.readFileSync(path.join(ROOT_DIR, "src/lib/db/seed.ts"), "utf-8");
    assert.equal(seedText.includes("process.env.SUPER_ADMIN_PASSWORD ||"), false);
    assert.equal(seedText.includes("process.env.SUPER_ADMIN_EMAIL ||"), false);

    for (const rel of [".env.example", "docs/.env.example", "docs/07_SEGURIDAD_Y_MODERACION.md", "src/lib/db/seed.ts"]) {
      const text = fs.readFileSync(path.join(ROOT_DIR, rel), "utf-8");
      assert.equal(text.includes("herrejose@gmail.com"), false, `Email hardcodeado detectado en ${rel}`);
    }
  });

  test("existen todas las rutas críticas de páginas y endpoints /api/* mapeadas en la auditoría", () => {
    const requiredFiles = [
      "src/app/registro/page.tsx",
      "src/app/login/page.tsx",
      "src/app/[username]/page.tsx",
      "src/app/cuenta/page.tsx",
      "src/app/panel/pagos/page.tsx",
      "src/app/panel/kyc/page.tsx",
      "src/app/komestible/page.tsx",
      "src/app/koinciden/page.tsx",
      "src/app/suspendido/page.tsx",
      "src/app/admin/layout.tsx",
      "src/app/admin/page.tsx",
      "src/app/admin/recargas/page.tsx",
      "src/app/admin/kyc/page.tsx",
      "src/app/admin/payouts/page.tsx",
      "src/app/admin/infracciones/page.tsx",
      "src/app/admin/correos/page.tsx",
      "src/app/api/auth/[...nextauth]/route.ts",
      "src/app/api/cron/payouts/route.ts",
      "src/app/api/media/[...path]/route.ts",
      "src/app/api/media/watermark/route.ts",
      "src/app/api/posts/route.ts",
      "src/app/api/security/infraction/route.ts",
      "src/app/api/uploads/direct/route.ts",
      "src/app/api/uploads/presigned/route.ts",
    ];

    for (const relPath of requiredFiles) {
      assert.equal(
        fs.existsSync(path.join(ROOT_DIR, relPath)),
        true,
        `Archivo crítico faltante: ${relPath}`
      );
    }
  });

  test("scripts/qa/ops-health-queries.sql compila y ejecuta 100% contra el esquema SQLite real de schema.ts", async () => {
    const sqlPath = path.join(ROOT_DIR, "scripts/qa/ops-health-queries.sql");
    assert.equal(fs.existsSync(sqlPath), true, "Debe existir scripts/qa/ops-health-queries.sql");

    const client = createClient({ url: ":memory:" });
    try {
      // Construir DDL mínimo exacto desde getTableConfig(schema.*)
      for (const value of Object.values(schema)) {
        if (!value || typeof value !== "object") continue;
        let cfg: ReturnType<typeof getTableConfig> | null = null;
        try {
          cfg = getTableConfig(value as any);
        } catch {
          cfg = null;
        }
        if (!cfg?.name || !cfg.columns?.length) continue;

        const cols = cfg.columns.map((col) => {
          const sqlType =
            col.dataType === "number"
              ? col.columnType === "SQLiteReal"
                ? "REAL"
                : "INTEGER"
              : "TEXT";
          const pk = col.primary ? " PRIMARY KEY" : "";
          return `"${col.name}" ${sqlType}${pk}`;
        });
        await client.execute(`CREATE TABLE IF NOT EXISTS "${cfg.name}" (${cols.join(", ")})`);
      }

      const rawSql = fs.readFileSync(sqlPath, "utf-8");
      const statements = rawSql
        .split(";")
        .map((s) =>
          s
            .split("\n")
            .filter((line) => !line.trim().startsWith("--"))
            .join("\n")
            .trim()
        )
        .filter(Boolean);

      assert.ok(statements.length >= 12, "Debe contener múltiples consultas de salud operativa");

      for (let i = 0; i < statements.length; i++) {
        const stmt = statements[i];
        assert.match(stmt, /^SELECT\b/i, `La sentencia #${i + 1} debe ser solo lectura (SELECT)`);
        const res = await client.execute(stmt);
        assert.ok(Array.isArray(res.rows), `Falló ejecución de query #${i + 1}`);
      }
    } finally {
      client.close();
    }
  });
});
