/**
 * Utilidades de seguridad para peticiones HTTP, CSP, validación de origen/CSRF y Rate Limiting.
 * Compatible con Node.js Runtime y Edge Runtime.
 */

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const globalForRateLimit = globalThis as typeof globalThis & {
  __kontenidoRateLimitStore?: Map<string, RateLimitBucket>;
};

const MAX_RATE_LIMIT_ENTRIES = 5000;

function getRateLimitStore(): Map<string, RateLimitBucket> {
  if (!globalForRateLimit.__kontenidoRateLimitStore) {
    globalForRateLimit.__kontenidoRateLimitStore = new Map<string, RateLimitBucket>();
  }
  return globalForRateLimit.__kontenidoRateLimitStore;
}

/**
 * Genera un nonce criptográfico Base64 (128 bits) compatible con Edge y Node.
 */
export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function resolveEnvHttpsOrigin(raw: string | undefined): string | null {
  const val = raw?.trim();
  if (!val) return null;
  try {
    const parsed = new URL(val);
    if (parsed.protocol === "https:") {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Construye la Content-Security-Policy (CSP) restrictiva con nonce por petición.
 * Evita `'unsafe-inline'` en `script-src` usando `'nonce-...' 'strict-dynamic'`.
 */
export function buildCspHeader(
  nonce: string,
  options?: { isDev?: boolean; isHttps?: boolean }
): string {
  const isDev = options?.isDev ?? process.env.NODE_ENV !== "production";
  const isHttps = options?.isHttps ?? true;

  const customR2Origin = resolveEnvHttpsOrigin(process.env.R2_ENDPOINT);
  const r2Origins = customR2Origin
    ? `https://*.r2.cloudflarestorage.com ${customR2Origin}`
    : "https://*.r2.cloudflarestorage.com";

  const scriptSrc = [
    "'self'",
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    "'wasm-unsafe-eval'", // Requerido por Tesseract.js (WASM) en CedulaOcrScanner
    ...(isDev ? ["'unsafe-eval'"] : []),
  ].join(" ");

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self' https://accounts.google.com",
    `script-src ${scriptSrc}`,
    "worker-src 'self' blob: https://cdn.jsdelivr.net",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${r2Origins} https://lh3.googleusercontent.com https://*.googleusercontent.com`,
    `media-src 'self' blob: ${r2Origins}`,
    "font-src 'self' data:",
    `connect-src 'self' ${r2Origins} https://cdn.jsdelivr.net https://tessdata.projectnaptha.com`,
  ];

  if (!isDev && isHttps) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}

/**
 * Extrae y sanitiza la dirección IP del cliente desde cabeceras HTTP estándar.
 */
export function getClientIp(reqHeaders?: Headers | null): string {
  if (!reqHeaders) return "0.0.0.0";

  const forwarded = reqHeaders.get("x-forwarded-for");
  const candidate =
    forwarded?.split(",")[0]?.trim() ||
    reqHeaders.get("x-real-ip")?.trim() ||
    reqHeaders.get("cf-connecting-ip")?.trim() ||
    "";

  if (!candidate) return "0.0.0.0";
  const cleaned = candidate.replace(/[^0-9a-fA-F.:]/g, "").slice(0, 64);
  return cleaned || "0.0.0.0";
}

function collectAllowedOrigins(req: Request): Set<string> {
  const allowed = new Set<string>();

  try {
    const reqUrl = new URL(req.url);
    if (reqUrl.origin && reqUrl.origin !== "null") {
      allowed.add(reqUrl.origin);
    }
  } catch {
    // ignore malformed req.url
  }

  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || req.headers.get("host")?.split(",")[0]?.trim();
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();

  if (host) {
    const cleanHost = host.replace(/[^\w.:-]/g, "");
    if (cleanHost) {
      if (forwardedProto === "http" || forwardedProto === "https") {
        allowed.add(`${forwardedProto}://${cleanHost}`);
      } else {
        const isLocal =
          cleanHost.startsWith("localhost") ||
          cleanHost.startsWith("127.0.0.1") ||
          cleanHost.startsWith("[::1]");
        allowed.add(`${isLocal ? "http" : "https"}://${cleanHost}`);
      }
      // Permitir ambos esquemas si un proxy interno terminó TLS antes de Node
      allowed.add(`https://${cleanHost}`);
      if (
        cleanHost.startsWith("localhost") ||
        cleanHost.startsWith("127.0.0.1")
      ) {
        allowed.add(`http://${cleanHost}`);
      }
    }
  }

  for (const envUrl of [process.env.NEXTAUTH_URL, process.env.NEXT_PUBLIC_APP_URL]) {
    if (!envUrl?.trim()) continue;
    try {
      const normalized = /^https?:\/\//i.test(envUrl.trim())
        ? envUrl.trim()
        : `https://${envUrl.trim()}`;
      allowed.add(new URL(normalized).origin);
    } catch {
      // ignore invalid env URL
    }
  }

  return allowed;
}

/**
 * Valida protección CSRF/Same-Origin en endpoints mutadores (`/api/*`).
 */
export function verifySameOriginRequest(
  req: Request
): { ok: true } | { ok: false; status: number; error: string } {
  const secFetchSite = req.headers.get("sec-fetch-site")?.toLowerCase().trim();
  if (secFetchSite === "cross-site") {
    return {
      ok: false,
      status: 403,
      error: "Solicitud bloqueada por política de mismo origen (CSRF).",
    };
  }

  const originHeader = req.headers.get("origin")?.trim();
  if (originHeader === "null") {
    return {
      ok: false,
      status: 403,
      error: "Origen nulo no autorizado.",
    };
  }

  const allowedOrigins = collectAllowedOrigins(req);

  if (originHeader) {
    try {
      const origin = new URL(originHeader).origin;
      if (!allowedOrigins.has(origin)) {
        return {
          ok: false,
          status: 403,
          error: "Origen de solicitud no autorizado.",
        };
      }
      return { ok: true };
    } catch {
      return {
        ok: false,
        status: 403,
        error: "Cabecera Origin malformada.",
      };
    }
  }

  const refererHeader = req.headers.get("referer")?.trim();
  if (refererHeader) {
    try {
      const refererOrigin = new URL(refererHeader).origin;
      if (!allowedOrigins.has(refererOrigin)) {
        return {
          ok: false,
          status: 403,
          error: "Referer de solicitud no autorizado.",
        };
      }
    } catch {
      return {
        ok: false,
        status: 403,
        error: "Cabecera Referer malformada.",
      };
    }
  }

  return { ok: true };
}

/**
 * Rate limiter acotado en memoria para proteger endpoints mutadores y autenticación
 * contra fuerza bruta y abuso de peticiones.
 */
export function checkRateLimit(options: {
  key: string;
  limit: number;
  windowMs: number;
}): {
  allowed: boolean;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
} {
  const store = getRateLimitStore();
  const now = Date.now();

  if (store.size >= MAX_RATE_LIMIT_ENTRIES) {
    for (const [entryKey, bucket] of store.entries()) {
      if (bucket.resetAt <= now) {
        store.delete(entryKey);
      }
    }
    if (store.size >= MAX_RATE_LIMIT_ENTRIES) {
      const oldestKey = store.keys().next().value;
      if (oldestKey !== undefined) {
        store.delete(oldestKey);
      }
    }
  }

  const existing = store.get(options.key);
  if (!existing || existing.resetAt <= now) {
    const resetAt = now + options.windowMs;
    store.set(options.key, { count: 1, resetAt });
    return {
      allowed: true,
      remaining: Math.max(0, options.limit - 1),
      resetAt,
      retryAfterSeconds: Math.ceil(options.windowMs / 1000),
    };
  }

  existing.count += 1;
  const remaining = Math.max(0, options.limit - existing.count);
  const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));

  return {
    allowed: existing.count <= options.limit,
    remaining,
    resetAt: existing.resetAt,
    retryAfterSeconds,
  };
}
