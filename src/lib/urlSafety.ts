/**
 * Utilidades puras de validación y sanitización de URLs y rutas de navegación (KONTENIDO).
 * Compatible con Cliente, Servidor y Edge Runtime.
 *
 * Reglas estrictas Anti-XSS y Anti-Open-Redirect:
 * - Permite únicamente rutas relativas seguras (`/ruta`), anclas (`#seccion`) o URLs `https://` explícitas.
 * - Rechaza esquemas peligrosos (`javascript:`, `data:`, `vbscript:`, `file:`, `http:`),
 *   rutas protocol-relative (`//`), backslashes (`\`) y caracteres de control.
 */

const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/;
const SAFE_HASH_REGEX = /^#[A-Za-z0-9_-]{1,100}$/;
const SAFE_USERNAME_REGEX = /^[a-zA-Z0-9_.-]{1,50}$/;

/**
 * Sanitiza cualquier destino `href` de navegación.
 * Retorna el valor normalizado seguro o `null` si es inválido o potencialmente malicioso.
 */
export function sanitizeNavHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHARS_REGEX.test(trimmed) || trimmed.includes("\\")) {
    return null;
  }

  // Anclas internas dentro de la página
  if (trimmed.startsWith("#")) {
    return SAFE_HASH_REGEX.test(trimmed) ? trimmed : null;
  }

  // Rutas relativas same-origin (/...)
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) {
      return null;
    }
    try {
      const parsed = new URL(trimmed, "https://kontenido.invalid");
      if (
        parsed.origin !== "https://kontenido.invalid" ||
        !parsed.pathname.startsWith("/") ||
        parsed.pathname.startsWith("//")
      ) {
        return null;
      }
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return null;
    }
  }

  // Enlaces externos explícitos únicamente con protocolo HTTPS
  if (/^https:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (
        parsed.protocol !== "https:" ||
        !parsed.hostname ||
        parsed.username ||
        parsed.password
      ) {
        return null;
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Sanitiza parámetros de redirección interna (`callbackUrl`, `returnTo`, `redirectTo`).
 * Acepta exclusivamente rutas relativas same-origin (`/ruta`); cualquier otro valor retorna `fallback`.
 */
export function sanitizeCallbackUrl(
  raw: string | null | undefined,
  fallback = "/"
): string {
  const safeFallback =
    fallback.startsWith("/") && !fallback.startsWith("//") ? fallback : "/";
  const safe = sanitizeNavHref(raw);
  if (!safe || !safe.startsWith("/") || safe.startsWith("//")) {
    return safeFallback;
  }
  return safe;
}

/**
 * Valida un segmento de nombre de usuario antes de construir rutas `/${username}`.
 */
export function sanitizeUsernameSlug(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.startsWith("-") ||
    !SAFE_USERNAME_REGEX.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

/**
 * Indica si un `href` ya sanitizado apunta a un origen externo HTTPS.
 */
export function isExternalHttpsHref(href: string): boolean {
  return /^https:\/\//i.test(href);
}
