import NextAuth from "next-auth";
import { authConfig } from "@/auth.config";
import { NextResponse, type NextFetchEvent, type NextMiddleware, type NextRequest } from "next/server";
import { buildCspHeader, generateCspNonce } from "@/lib/requestSecurity";

// Instancia de autenticación ligera compatible al 100% con Vercel Edge Runtime
const { auth } = NextAuth(authConfig);

const PROTECTED_PREFIXES = ["/admin", "/panel", "/agencia", "/cuenta", "/koinciden"];

const PERMISSIONS_POLICY_HEADER =
  "camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()";

function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isHttpsRequest(req: NextRequest): boolean {
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwardedProto) {
    return forwardedProto === "https";
  }
  return req.nextUrl.protocol === "https:";
}

function applySecurityResponseHeaders(
  res: NextResponse,
  cspHeader: string
): NextResponse {
  res.headers.set("Content-Security-Policy", cspHeader);
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", PERMISSIONS_POLICY_HEADER);
  return res;
}

function buildNextWithNonceCsp(req: NextRequest): NextResponse {
  const nonce = generateCspNonce();
  const cspHeader = buildCspHeader(nonce, {
    isDev: process.env.NODE_ENV !== "production",
    isHttps: isHttpsRequest(req),
  });

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", cspHeader);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  return applySecurityResponseHeaders(response, cspHeader);
}

function buildRedirectWithCsp(req: NextRequest, destination: URL): NextResponse {
  const nonce = generateCspNonce();
  const cspHeader = buildCspHeader(nonce, {
    isDev: process.env.NODE_ENV !== "production",
    isHttps: isHttpsRequest(req),
  });
  return applySecurityResponseHeaders(NextResponse.redirect(destination), cspHeader);
}

/**
 * Middleware central de KONTENIDO
 * - Control de acceso basado en roles (RBAC) en el Edge
 * - Protección de rutas de administración (/admin), creadores (/panel), agencias (/agencia) y consumidores (/cuenta)
 * - Detección y bloqueo de usuarios suspendidos (/suspendido)
 * - Emisión de Content-Security-Policy (CSP) con nonce por petición y cabeceras de seguridad
 */
const authMiddleware = auth((req) => {
  try {
    const { nextUrl } = req;
    const user = req.auth?.user;
    const pathname = nextUrl.pathname;

    // 1. Si el usuario está suspendido, bloquear acceso y enviar a la vista de suspensión
    if (user && user.status === "SUSPENDED" && pathname !== "/suspendido" && !pathname.startsWith("/api/auth")) {
      return buildRedirectWithCsp(req, new URL("/suspendido", nextUrl));
    }

    const fullCallback = `${pathname}${nextUrl.search || ""}`;

    // 2. Proteger rutas de SUPER_ADMIN (/admin/*)
    if (pathname.startsWith("/admin")) {
      if (!user) {
        return buildRedirectWithCsp(
          req,
          new URL(`/login?callbackUrl=${encodeURIComponent(fullCallback)}`, nextUrl)
        );
      }
      if (user.role !== "SUPER_ADMIN") {
        return buildRedirectWithCsp(req, new URL("/", nextUrl));
      }
    }

    // 3. Proteger rutas de Creador (/panel/*)
    // La verificación de sesión activa se hace aquí en Edge; la verificación de rol en tiempo real contra Turso DB se realiza en /panel/layout.tsx
    if (pathname.startsWith("/panel")) {
      if (!user) {
        return buildRedirectWithCsp(
          req,
          new URL(`/login?callbackUrl=${encodeURIComponent(fullCallback)}`, nextUrl)
        );
      }
    }

    // 4. Proteger rutas de Agencia (/agencia/*)
    // Se requiere sesión activa en el Edge; la verificación de rol y activación de agencia se resuelve en el servidor
    if (pathname.startsWith("/agencia")) {
      if (!user) {
        return buildRedirectWithCsp(
          req,
          new URL(`/login?callbackUrl=${encodeURIComponent(fullCallback)}`, nextUrl)
        );
      }
    }

    // 5. Proteger rutas de Consumidor / Billetera (/cuenta/*) y Espacio de Matches (/koinciden/*)
    if (pathname.startsWith("/cuenta") || pathname.startsWith("/koinciden")) {
      if (!user) {
        return buildRedirectWithCsp(
          req,
          new URL(`/login?callbackUrl=${encodeURIComponent(fullCallback)}`, nextUrl)
        );
      }
    }

    return buildNextWithNonceCsp(req);
  } catch (error) {
    console.error("Error en middleware de seguridad Edge:", error);
    const pathname = req.nextUrl.pathname;
    if (isProtectedPath(pathname)) {
      return buildRedirectWithCsp(req, new URL("/login", req.nextUrl));
    }
    return buildNextWithNonceCsp(req);
  }
});

export default async function middleware(req: NextRequest, event: NextFetchEvent) {
  const pathname = req.nextUrl.pathname;
  if (pathname.startsWith("/api/auth") || pathname.startsWith("/api/cron")) {
    return NextResponse.next();
  }
  const fullCallback = `${pathname}${req.nextUrl.search || ""}`;
  const hasSecret = Boolean(
    process.env.AUTH_SECRET?.trim() || process.env.NEXTAUTH_SECRET?.trim()
  );

  if (!hasSecret) {
    console.error(
      "[KONTENIDO] AUTH_SECRET/NEXTAUTH_SECRET no configurado en este entorno (revisa Environment Variables -> Preview/Production en Vercel)."
    );
    if (isProtectedPath(pathname)) {
      return buildRedirectWithCsp(
        req,
        new URL(`/login?callbackUrl=${encodeURIComponent(fullCallback)}`, req.nextUrl)
      );
    }
    return buildNextWithNonceCsp(req);
  }

  try {
    const runAuthMiddleware = authMiddleware as unknown as NextMiddleware;
    return (await runAuthMiddleware(req, event)) ?? buildNextWithNonceCsp(req);
  } catch (error) {
    console.error("Error ejecutando Auth.js en Edge Middleware:", error);
    if (isProtectedPath(pathname)) {
      return buildRedirectWithCsp(
        req,
        new URL(`/login?callbackUrl=${encodeURIComponent(fullCallback)}`, req.nextUrl)
      );
    }
    return buildNextWithNonceCsp(req);
  }
}

export const config = {
  matcher: [
    /*
     * Aplica a todas las rutas de páginas excepto /api/* y archivos estáticos como favicon, png, svg, etc.
     */
    "/((?!api/|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
