/**
 * Módulo de Seguridad Anti-Fuga y Filtro de Contacto Externo (KONTENIDO)
 *
 * Bloquea estrictamente la publicación, edición o envío de:
 * 1. Números de teléfono (Venezuela 0412/0414/0424/0416/0426/0212/+58 e internacionales,
 *    incluso con paréntesis, barras, emojis de teclado, letra O por cero o escritos en letras)
 * 2. Direcciones de correo electrónico (estándar u ofuscadas con "arroba", "[at]", "gmail", etc.)
 * 3. Enlaces web externos, acortadores y dominios desnudos (salvo kontenido.online)
 * 4. Cualquier red social o app externa (Instagram, Telegram, TikTok, WhatsApp, X/Twitter,
 *    Facebook, Snapchat, Discord, YouTube, Twitch, Kick, Threads, Reddit, OnlyFans, Fansly,
 *    Linktree, Badoo, Tinder, etc., incluyendo variantes ofuscadas con leetspeak, espacios o símbolos)
 * 5. Intentos de saltar la comunicación fuera del ecosistema de KONTENIDO
 *    (@handles externos, "por fuera", "el avioncito", "la camarita", pagos directos por fuera, etc.)
 *
 * Módulo puro sin dependencias de servidor: se ejecuta tanto en cliente como en servidor.
 */

export type ContentDetectedType =
  | "PHONE"
  | "EMAIL"
  | "EXTERNAL_LINK"
  | "EXTERNAL_APP"
  | "CIRCUMVENTION";

export interface ContentValidationResult {
  valid: boolean;
  error?: string;
  reason?: string;
  detectedType?: ContentDetectedType;
  matchedRule?: string;
}

export interface ContentValidationOptions {
  /** Bloquear menciones @usuario externas (por defecto true en descripciones, bios y chats) */
  strictHandles?: boolean;
}

// Caracteres invisibles, zero-width, selectores de variación y envoltorios de emojis de dígitos
const INVISIBLE_FORMAT_CHARS_REGEX =
  /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\u20E3\uFEFF\u00AD]/g;

// Homóglifos cirílicos/griegos y números encerrados frecuentemente usados para evadir filtros
const HOMOGLYPH_MAP: Record<string, string> = {
  "а": "a",
  "в": "b",
  "е": "e",
  "ё": "e",
  "з": "3",
  "и": "i",
  "і": "i",
  "ї": "i",
  "ј": "j",
  "к": "k",
  "м": "m",
  "н": "h",
  "о": "o",
  "р": "p",
  "с": "c",
  "т": "t",
  "у": "y",
  "х": "x",
  "ѕ": "s",
  "α": "a",
  "β": "b",
  "ε": "e",
  "ι": "i",
  "κ": "k",
  "μ": "m",
  "ν": "v",
  "ο": "o",
  "ρ": "p",
  "τ": "t",
  "υ": "y",
  "χ": "x",
  "⓪": "0",
  "①": "1",
  "②": "2",
  "③": "3",
  "④": "4",
  "⑤": "5",
  "⑥": "6",
  "⑦": "7",
  "⑧": "8",
  "⑨": "9",
  "ⓐ": "a",
  "ⓑ": "b",
  "ⓒ": "c",
  "ⓓ": "d",
  "ⓔ": "e",
  "ⓕ": "f",
  "ⓖ": "g",
  "ⓗ": "h",
  "ⓘ": "i",
  "ⓙ": "j",
  "ⓚ": "k",
  "ⓛ": "l",
  "ⓜ": "m",
  "ⓝ": "n",
  "ⓞ": "o",
  "ⓟ": "p",
  "ⓠ": "q",
  "ⓡ": "r",
  "ⓢ": "s",
  "ⓣ": "t",
  "ⓤ": "u",
  "ⓥ": "v",
  "ⓦ": "w",
  "ⓧ": "x",
  "ⓨ": "y",
  "ⓩ": "z",
};

const HOMOGLYPH_REGEX = new RegExp(`[${Object.keys(HOMOGLYPH_MAP).join("")}]`, "g");

function normalizeBaseText(raw: string): string {
  return raw
    .replace(INVISIBLE_FORMAT_CHARS_REGEX, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(HOMOGLYPH_REGEX, (ch) => HOMOGLYPH_MAP[ch] ?? ch)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Quita únicamente menciones válidas al propio dominio kontenido.online y @kontenido*
 * manteniendo intacto cualquier subdominio malicioso (ej: kontenido.online.sitio.com).
 */
function stripAllowedKontenidoRefs(text: string): string {
  return text
    .replace(
      /(?:https?:\/\/)?(?:www\.)?kontenido\.online(?:\/[^\s)]*)?(?=\s|$|[.,;!?)])/gi,
      " kontenido "
    )
    .replace(/@kontenido(?:_ve|_online)?\b/gi, " kontenido ");
}

/**
 * Colapsa secuencias ofuscadas letra por letra o dígito por dígito:
 * - "t e l e g r a m" -> "telegram"
 * - "i.n.s.t.a.g.r.a.m" -> "instagram"
 * - "0 4 1 2 5 5 5 1 2 3 4" -> "04125551234"
 * - Pares separados por signos explícitos (i.g, t.g, w.p, w.s, f.b, y.t) -> "ig", "tg", etc.
 */
function collapseObfuscatedRuns(text: string): string {
  let out = text.replace(
    /(^|[\s([{"',;:!?\-])([a-z0-9])(?:[.\s_\-*|/\\·•]+([a-z0-9])){2,}(?=$|[\s)\]}"',;:!?\-])/gi,
    (match, prefix) => {
      const body = match.slice(prefix.length).replace(/[^a-z0-9]/gi, "");
      return `${prefix}${body}`;
    }
  );

  // Colapsar abreviaturas de 2 letras separadas explícitamente por punto/guion/guion bajo/barra o espacios en pares sociales inequívocos
  out = out.replace(
    /\b([itwfys])[._\-*\/]([gpbtcs])\b/gi,
    (_, a: string, b: string) => `${a}${b}`
  );
  out = out.replace(
    /(^|[\s([{"',;:!?\-])(?:(i)\s+(g)|(t)\s+(g)|(w)\s+(p)|(w)\s+(s)|(f)\s+(b))(?=$|[\s)\]}"',;:!?\-])/gi,
    (_, prefix: string, ...groups: string[]) => {
      const letters = groups.filter((g) => typeof g === "string" && g.length === 1).join("");
      return `${prefix}${letters}`;
    }
  );

  // Colapsar dominios separados por espacios alrededor del punto: "t . me", "wa . me", "x . com"
  out = out.replace(
    /\b(t|wa|ig|fb|m|x|instagram|tiktok|facebook|twitter|youtube|youtu|linktr|discord|onlyfans|fans|snapchat|threads|beacons|solo|carrd)\s*\.\s*(me|com|net|org|ee|gg|ly|be|ai|to|co|tv|app|link|bio|cc)\b/gi,
    "$1.$2"
  );

  return out;
}

/**
 * Decodifica tokens leetspeak (ej: "t3l3gr4m" -> "telegram", "1nst4gr4m" -> "instagram",
 * "wh@ts@pp" -> "whatsapp") solo cuando el token tiene >= 4 caracteres y >= 2 letras,
 * evitando falsos positivos en precios o números cortos.
 */
function decodeLeetspeakTokens(text: string): string {
  const leetMap: Record<string, string> = {
    "0": "o",
    "1": "i",
    "3": "e",
    "4": "a",
    "5": "s",
    "7": "t",
    "@": "a",
    $: "s",
  };

  return text
    .split(/(\s+)/)
    .map((part) => {
      if (!part || /^\s+$/.test(part)) return part;
      const cleaned = part.replace(/[.\-_*|/\\]/g, "");
      const letterCount = (cleaned.match(/[a-z]/g) || []).length;
      if (cleaned.length >= 4 && letterCount >= 2) {
        return cleaned.replace(/[013457@$]/g, (c) => leetMap[c] ?? c);
      }
      return part;
    })
    .join("");
}

// 1. Correos electrónicos estándar y ofuscados
const EMAIL_REGEX =
  /[a-z0-9._%+-]+\s*(?:@|\[at\]|\(at\)|\{at\}|\barroba\b|\[a\]|\(a\))\s*[a-z0-9-]+(?:\s*(?:\.|\[dot\]|\(dot\)|\{dot\}|\bdot\b|\bpunto\b)\s*[a-z0-9-]+)+/i;
const EMAIL_DOMAINS_REGEX =
  /\b(?:gmail|hotmail|outlook|yahoo|icloud|protonmail|proton\.me|ymail|gmx|zoho|live\.com|msn\.com|aol\.com)\b/i;
const EMAIL_EXCHANGE_REGEX =
  /\b(?:mi|tu|al|por|dame|pasame|enviame)\s+(?:mi\s+|tu\s+)?(?:correo(?:\s+electronico)?|e-?mail)\s*(?:es|:|=|para)?\s*(?:@|[a-z0-9._-]+\s*(?:arroba|at))?/i;

// 2. Teléfonos (incluye VE, internacionales, emojis/paréntesis/barras, O-por-0 y números escritos en español)
const VE_PHONE_PREFIX_REGEX =
  /(?:(?:\+|00)?58[\s.\-_/(),*]*0?|(?:\(?0))?(?:412|414|424|416|426|212)\)?[\s.\-_/(),*]*(?:\d[\s.\-_/(),*]*){6,8}\b/i;
const VE_SPLIT_PREFIX_REGEX =
  /(?:\+?58[\s.\-_/(),*]+0?|\b0)(?:412|414|424|416|426)\b(?![/\d])/;
const GENERIC_PHONE_SEQUENCE_REGEX = /(?:\b|\+|\()(?:\d[\s.\-_/(),*]*){7,15}\b/;

const SPOKEN_PHONE_WORDS_REGEX =
  /\b(?:cero\s+cuatro\s+(?:doce|catorce|veinticuatro|dieciseis|veintiseis)|(?:mas\s+)?cincuenta\s+y\s+ocho\s+(?:cuatro|cero\s+cuatro)|(?:(?:cero|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve)(?:\s*[,.\-y]*\s+)){4,}(?:cero|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve))\b/i;

// 3. Redes sociales, mensajería, link hubs, competencia y pagos por fuera
const SOCIAL_APP_DOMAINS_REGEX =
  /\b(?:wa\.me|wa\.link|(?:chat|api)\.whatsapp\.com|whatsapp\.com|t\.me|telegram\.me|telegram\.org|telegram\.dog|telegra\.ph|instagram\.com|instagr\.am|ig\.me|(?:vm\.|vt\.)?tiktok\.com|x\.com|t\.co|twitter\.com|fb\.com|fb\.me|m\.me|facebook\.com|messenger\.com|youtube\.com|youtu\.be|twitch\.tv|kick\.com|snapchat\.com|snap\.com|discord\.gg|discord\.com|discordapp\.com|threads\.net|bsky\.app|reddit\.com|pinterest\.com|linkedin\.com|tumblr\.com|onlyfans\.com|fansly\.com|fans\.ly|patreon\.com|loyalfans\.com|manyvids\.com|fancentro\.com|justfor\.fans|linktr\.ee|linktree\.com|allmylinks\.com|beacons\.ai|bio\.link|lnk\.bio|solo\.to|taplink\.cc|carrd\.co|hoo\.be|campsite\.bio|milkshake\.app|cafecito\.app|ko-fi\.com|buymeacoffee\.com|paypal\.me|cash\.app|signal\.me|signal\.org|line\.me|kik\.me|tango\.me|vk\.com)\b/i;

const EXTERNAL_PLATFORM_REGEX =
  /\b(?:whatsapp|whatsap|whatssap|wasap|wasaap|wassap|guasap|guatsap|guasa|wsp|wsap|wpp|wp|ws|telegram|telegra|teleg|tlg|tg|instagram|instagr|insta|ig|tiktok|tik[\s\-_]*tok|tktk|twitter|tuiter|facebook|faceb|fb|messenger|snapchat|snap|discord|youtube|yt|twitch|threads|bluesky|bsky|reddit|pinterest|linkedin|tumblr|kwai|likee|bigo|clubhouse|bereal|mastodon|viber|wechat|weixin|kik|skype|threema|kakaotalk|zalo|onlyfans|only[\s\-_]*fans|onlyf|fansly|patreon|loyalfans|manyvids|fancentro|justforfans|arsmate|cafecito|linktree|allmylinks|beacons|taplink|stripchat|chaturbate|cam4|bongacams|livejasmin|myfreecams|camsoda|tinder|badoo|bumble|grindr|hinge|skokka|mileroticos|pornhub|xvideos|xnxx|zelle|zinli|paypal|cashapp|venmo|bizum|nequi|daviplata|yape|plin|mercadopago|mercado[\s\-_]*pago|airtm|eldorado|el[\s\-_]*dorado)\b/i;

const SOCIAL_COMPOUND_CONTEXT_REGEX =
  /\b(?:(?:mi|tu|por|en|al|de|del|su|con|como)\s+(?:x(?=\s*(?:es|:|=|@|\/|$))|kick|tango|signal|line|only|face|dc|tt|canal\s+de\s+youtube)|(?:acept[oa]|paga(?:me|r)?|envi(?:a|ame)|transfer(?:ir|encia)?|por|a\s+mi|mi)\s+(?:binance(?:\s+pay|\s+id)?|pago\s*movil|pagomovil|cuenta\s+bancaria|pay\s*id)|(?:t|wa|ig|fb|m)\s+(?:punto|dot)\s+me|(?:instagram|tiktok|facebook|twitter|youtube|x)\s+(?:punto|dot)\s+com|linktr\s+(?:punto|dot)\s+ee)\b/i;

// Prefijos pegados con guion bajo/dos puntos/barra como "ig_maria", "tg:valeria", "tiktok_ve"
const SOCIAL_PREFIX_TOKEN_REGEX =
  /(?:^|[\s([{"',;!?-])(?:ig|tg|tlg|wp|ws|wsp|fb|tt|sc|yt|of|insta|telegram|tiktok|whatsapp|wasap|only|snap|discord|twitter|facebook)[_:=\/\-]+@?[a-z0-9._]{2,}/i;

// 4. Enlaces web externos (protocolos, www, dominios desnudos con ruta o TLDs inequívocos, y "punto com")
const PROTOCOL_OR_WWW_URL_REGEX =
  /(?:https?:\/\/|ftp:\/\/|tg:\/\/|whatsapp:\/\/|intent:\/\/|mailto:|tel:|www\.)[^\s]+/i;
const NAKED_DOMAIN_PATH_REGEX =
  /\b[a-z0-9-]{2,}(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|co|me|tv|gg|app|xyz|info|biz|online|site|club|vip|link|bio|cc|ly|to|lat|es|ve|mx|ar|cl|pe|uk|us|br|de|fr)\/[^\s]+/i;
const NAKED_DOMAIN_REGEX =
  /\b[a-z0-9-]{2,}(?:\.[a-z0-9-]+)*\.(?:com|net|org|info|biz|xyz|online|site|club|shop|store|cc|tv|gg)\b/i;
const SHORTENER_DOMAINS_REGEX =
  /\b(?:bit\.ly|tinyurl\.com|goo\.gl|ow\.ly|is\.gd|rebrand\.ly|shorturl\.at|cutt\.ly|rb\.gy|tiny\.cc)\b/i;
const OBFUSCATED_DOMAIN_REGEX =
  /\b[a-z0-9-]{2,}\s+(?:punto|dot)\s+(?:com|net|org|me|io|co|ly|tv|gg|online|vip|app|ee|es|ve)\b/i;

// 5. Evasión / intento de saltar la comunicación fuera del ecosistema de KONTENIDO
const EXTERNAL_HANDLE_REGEX =
  /(?:^|[\s([{"',;:/\-!¡?¿])@(?!kontenido(?:_ve|_online)?\b)[a-z0-9_][a-z0-9_.-]{1,}/i;

const CIRCUMVENTION_PHRASE_REGEX =
  /\b(?:escribeme\s+(?:al\s+privado\s+de|por\s+fuera|afuera|a\s+mi)|(?:hablemos|hablamos|charlamos|conversamos|chateamos|nos\s+vemos)\s+(?:por\s+)?(?:fuera|afuera)|(?:contactame|comunicate|buscame|encuentrame|agregame|anademe|sigueme)\s+(?:por\s+)?(?:fuera|afuera|en\s+(?:otras?\s+)?redes|en\s+mis\s+redes|en\s+todas|como\s+@|en\s+la\s+app)|(?:fuera|afuera)\s+de\s+(?:aqui|la\s+web|la\s+pagina|la\s+plataforma|esta\s+app|kontenido)|por\s+fuera\s+de\s+(?:aqui|la\s+web|la\s+pagina|la\s+plataforma|kontenido)|(?:salir|salgamos|vamonos|irnos|pasarnos)\s+(?:de\s+(?:aqui|la\s+web|la\s+plataforma|kontenido)|a\s+otra\s+app)|(?:mi|tu|dame|pasame|dejame|enviame)\s+(?:el\s+|tu\s+|mi\s+)?(?:numero|num|nro|telefono|tlf|tel|celular|cel|whatsapp|wasap|telegram|insta|instagram|tiktok|facebook|twitter|snapchat|snap|discord|contacto\s+(?:personal|directo)|user\s+de|usuario\s+de|arroba)|(?:otras?\s+redes(?:\s+sociales)?|mis\s+redes(?:\s+sociales)?|red\s+social\s+externa)|el\s+avioncito|la\s+camarita|pajarito\s+azul|(?:la\s+)?pagina\s+azul|la\s+azulita|(?:app|aplicacion|red)\s+(?:azul|verde|negra|del\s+telefono|externa)|(?:paga|pagar|pago)\s+(?:por\s+fuera|directo\s+sin\s+koin)|sin\s+comision\s+de\s+la\s+pagina)\b/i;

function stripBenignFormattedNumbersForPhoneScan(text: string): string {
  return (
    text
      // Fechas DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD (ej: 15/12/2026)
      .replace(
        /\b(?:0?[1-9]|[12]\d|3[01])[/-](?:0?[1-9]|1[0-2])[/-](?:19|20)\d{2}\b/g,
        " fecha "
      )
      .replace(
        /\b(?:19|20)\d{2}[/-](?:0?[1-9]|1[0-2])[/-](?:0?[1-9]|[12]\d|3[01])\b/g,
        " fecha "
      )
      // Precios/montos con separador de miles y decimales (ej: 100,000.00 KOIN o $1,500.00)
      .replace(/(?:[$€]\s*)?\b\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\b/g, " monto ")
      .replace(/\b\d+(?:[.,]\d{1,2})?\s*(?:koin|usd|usdt|bs|ves)\b/gi, " monto ")
  );
}

function normalizePhoneLookalikes(text: string): string {
  // Convierte O412 / o414 en 0412 / 0414 manteniendo intactas palabras normales
  return text.replace(
    /\b[o](?=(?:412|414|424|416|426|212)(?:[\s.\-_/(),*]|\d))/gi,
    "0"
  );
}

function buildError(
  detectedType: ContentDetectedType,
  fieldLabel: string | undefined,
  matchedRule: string
): ContentValidationResult {
  const prefix = fieldLabel ? `${fieldLabel}: ` : "";

  const messageByType: Record<ContentDetectedType, string> = {
    EMAIL: `🚫 ${prefix}Por seguridad, no está permitido publicar direcciones de correo electrónico ni intentar comunicarse fuera de KONTENIDO.`,
    PHONE: `🚫 ${prefix}Por seguridad, no está permitido publicar números de teléfono ni datos de contacto telefónico dentro de la plataforma.`,
    EXTERNAL_APP: `🚫 ${prefix}No está permitido publicar cuentas ni menciones de Telegram, Instagram, TikTok, WhatsApp u otras redes sociales, apps o pagos externos a KONTENIDO.`,
    EXTERNAL_LINK: `🚫 ${prefix}No está permitido incluir enlaces web externos en publicaciones, perfiles o mensajes.`,
    CIRCUMVENTION: `🚫 ${prefix}Se detectó un intento de saltar la comunicación hacia fuera de KONTENIDO (@usuarios externos, redes sociales o contacto por fuera). Toda comunicación debe permanecer dentro de la web.`,
  };

  const error = messageByType[detectedType];
  return {
    valid: false,
    detectedType,
    matchedRule,
    error,
    reason: error,
  };
}

/**
 * Valida que un texto (biografía, post, título, mensaje de chat, KOINCIDEN, KOMESTIBLE o plan)
 * no contenga teléfonos, correos, redes sociales, enlaces externos ni intentos de evasión.
 */
export function validateNoExternalContact(
  text: string | null | undefined,
  fieldLabel?: string,
  options?: ContentValidationOptions
): ContentValidationResult {
  if (!text || !text.trim()) {
    return { valid: true };
  }

  const strictHandles = options?.strictHandles !== false;
  const base = stripAllowedKontenidoRefs(normalizeBaseText(text.trim()));
  const collapsed = collapseObfuscatedRuns(base);
  const leet = decodeLeetspeakTokens(collapsed);
  const variants = Array.from(new Set([base, collapsed, leet]));

  // 1. Verificar correos electrónicos (estándar y ofuscados)
  for (const variant of [base, collapsed]) {
    if (EMAIL_REGEX.test(variant)) {
      return buildError("EMAIL", fieldLabel, "EMAIL_PATTERN");
    }
    if (EMAIL_DOMAINS_REGEX.test(variant) || EMAIL_EXCHANGE_REGEX.test(variant)) {
      return buildError("EMAIL", fieldLabel, "EMAIL_DOMAIN_OR_EXCHANGE");
    }
  }
  if (EMAIL_DOMAINS_REGEX.test(leet)) {
    return buildError("EMAIL", fieldLabel, "EMAIL_LEET");
  }

  // 2. Verificar números de teléfono (VE, internacionales, O->0, emojis, hablados)
  for (const rawVariant of [base, collapsed]) {
    const phoneCandidate = stripBenignFormattedNumbersForPhoneScan(
      normalizePhoneLookalikes(rawVariant)
    );

    if (VE_PHONE_PREFIX_REGEX.test(phoneCandidate)) {
      return buildError("PHONE", fieldLabel, "VE_PHONE_PREFIX");
    }

    if (GENERIC_PHONE_SEQUENCE_REGEX.test(phoneCandidate)) {
      return buildError("PHONE", fieldLabel, "GENERIC_PHONE_SEQUENCE");
    }

    if (VE_SPLIT_PREFIX_REGEX.test(phoneCandidate)) {
      const totalDigits = (phoneCandidate.match(/\d/g) || []).length;
      if (totalDigits >= 7) {
        return buildError("PHONE", fieldLabel, "VE_SPLIT_PHONE");
      }
    }

    if (SPOKEN_PHONE_WORDS_REGEX.test(phoneCandidate)) {
      return buildError("PHONE", fieldLabel, "SPOKEN_PHONE");
    }
  }

  // 3. Verificar redes sociales, apps de mensajería y plataformas externas (incluyendo t.me / wa.me)
  for (const variant of variants) {
    if (SOCIAL_APP_DOMAINS_REGEX.test(variant)) {
      return buildError("EXTERNAL_APP", fieldLabel, "SOCIAL_APP_DOMAIN");
    }
    if (EXTERNAL_PLATFORM_REGEX.test(variant)) {
      return buildError("EXTERNAL_APP", fieldLabel, "EXTERNAL_PLATFORM_NAME");
    }
    if (SOCIAL_COMPOUND_CONTEXT_REGEX.test(variant)) {
      return buildError("EXTERNAL_APP", fieldLabel, "SOCIAL_COMPOUND_CONTEXT");
    }
  }

  // 4. Verificar enlaces web externos (http/https, www, acortadores y dominios desnudos)
  for (const variant of [base, collapsed]) {
    if (
      PROTOCOL_OR_WWW_URL_REGEX.test(variant) ||
      SHORTENER_DOMAINS_REGEX.test(variant) ||
      NAKED_DOMAIN_PATH_REGEX.test(variant) ||
      NAKED_DOMAIN_REGEX.test(variant) ||
      OBFUSCATED_DOMAIN_REGEX.test(variant)
    ) {
      return buildError("EXTERNAL_LINK", fieldLabel, "EXTERNAL_URL");
    }
  }

  // 5. Verificar intentos de saltar la comunicación fuera del ecosistema web
  if (strictHandles && EXTERNAL_HANDLE_REGEX.test(base)) {
    return buildError("CIRCUMVENTION", fieldLabel, "EXTERNAL_HANDLE");
  }

  for (const variant of variants) {
    if (SOCIAL_PREFIX_TOKEN_REGEX.test(variant)) {
      return buildError("CIRCUMVENTION", fieldLabel, "SOCIAL_PREFIX_HANDLE");
    }
    if (CIRCUMVENTION_PHRASE_REGEX.test(variant)) {
      return buildError("CIRCUMVENTION", fieldLabel, "CIRCUMVENTION_PHRASE");
    }
  }

  return { valid: true };
}

// Reglas específicas para nombres de usuario (@username -> [a-z0-9_])
const USERNAME_PHONE_REGEX =
  /(?:\d{7,}|(?:^|_)0?(?:412|414|424|416|426)\d{5,}(?:_|$)|58(?:412|414|424|416|426)\d{5,})/;
const USERNAME_SOCIAL_KEYWORD_REGEX =
  /(?:whatsapp|whatsap|wasap|telegram|instagram|tiktok|onlyfans|fansly|facebook|twitter|snapchat|discord|youtube|patreon|linktree|gmail|hotmail|outlook|zelle|zinli|paypal)/i;
const USERNAME_SOCIAL_SHORT_TOKEN_REGEX =
  /(?:^|_)(?:ig|tg|tlg|wsp|wp|ws|fb|tt|of|yt)(?:_|$)/i;

/**
 * Impide crear @usernames en KONTENIDO que contengan teléfonos o redes sociales
 * (ej: @04125551234, @ig_valeria, @telegram_vip).
 */
export function validateUsernameNoExternalContact(
  username: string | null | undefined,
  fieldLabel = "El nombre de usuario"
): ContentValidationResult {
  if (!username || !username.trim()) {
    return { valid: true };
  }

  const clean = normalizeBaseText(username.trim()).replace(/^@/, "");
  const prefix = `${fieldLabel}: `;

  if (USERNAME_PHONE_REGEX.test(clean)) {
    const error = `🚫 ${prefix}No está permitido incluir números de teléfono dentro del enlace de usuario.`;
    return {
      valid: false,
      detectedType: "PHONE",
      matchedRule: "USERNAME_PHONE",
      error,
      reason: error,
    };
  }

  if (
    USERNAME_SOCIAL_KEYWORD_REGEX.test(clean) ||
    USERNAME_SOCIAL_SHORT_TOKEN_REGEX.test(clean)
  ) {
    const error = `🚫 ${prefix}No está permitido usar nombres de redes sociales externas (Instagram, Telegram, TikTok, WhatsApp, etc.) en el usuario.`;
    return {
      valid: false,
      detectedType: "EXTERNAL_APP",
      matchedRule: "USERNAME_SOCIAL_KEYWORD",
      error,
      reason: error,
    };
  }

  return { valid: true };
}
