import NextAuth from "next-auth";
import { authConfig } from "@/auth.config";
import { NextResponse } from "next/server";

// Instancia de autenticación ligera compatible al 100% con Vercel Edge Runtime
const { auth } = NextAuth(authConfig);

/**
 * Middleware central de KONTENIDO
 * - Control de acceso basado en roles (RBAC) en el Edge
 * - Protección de rutas de administración (/admin), creadores (/panel), agencias (/agencia) y consumidores (/cuenta)
 * - Detección y bloqueo de usuarios suspendidos (/suspendido)
 */
export default auth((req) => {
  try {
    const { nextUrl } = req;
    const user = req.auth?.user;
    const pathname = nextUrl.pathname;

    // Rutas exentas de validación de autenticación
    const isPublicRoute =
      pathname === "/" ||
      pathname === "/login" ||
      pathname === "/registro" ||
      pathname === "/suspendido" ||
      pathname.startsWith("/api/auth") ||
      pathname.startsWith("/api/cron") ||
      pathname.startsWith("/_next") ||
      pathname.includes(".");

    // 1. Si el usuario está suspendido, bloquear acceso y enviar a la vista de suspensión
    if (user && user.status === "SUSPENDED" && pathname !== "/suspendido" && !pathname.startsWith("/api/auth")) {
      return NextResponse.redirect(new URL("/suspendido", nextUrl));
    }

    const fullCallback = `${pathname}${nextUrl.search || ""}`;

    // 2. Proteger rutas de SUPER_ADMIN (/admin/*)
    if (pathname.startsWith("/admin")) {
      if (!user) {
        return NextResponse.redirect(new URL(`/login?callbackUrl=${encodeURIComponent(fullCallback)}`, nextUrl));
      }
      if (user.role !== "SUPER_ADMIN") {
        return NextResponse.redirect(new URL("/", nextUrl));
      }
    }

    // 3. Proteger rutas de Creador (/panel/*)
    // La verificación de sesión activa se hace aquí en Edge; la verificación de rol en tiempo real contra Turso DB se realiza en /panel/layout.tsx
    if (pathname.startsWith("/panel")) {
      if (!user) {
        return NextResponse.redirect(new URL(`/login?callbackUrl=${encodeURIComponent(fullCallback)}`, nextUrl));
      }
    }

    // 4. Proteger rutas de Agencia (/agencia/*)
    // Se requiere sesión activa en el Edge; la verificación de rol y activación de agencia se resuelve en el servidor
    if (pathname.startsWith("/agencia")) {
      if (!user) {
        return NextResponse.redirect(new URL(`/login?callbackUrl=${encodeURIComponent(fullCallback)}`, nextUrl));
      }
    }

    // 5. Proteger rutas de Consumidor / Billetera (/cuenta/*) y Espacio de Matches (/koinciden/*)
    if (pathname.startsWith("/cuenta") || pathname.startsWith("/koinciden")) {
      if (!user) {
        return NextResponse.redirect(new URL(`/login?callbackUrl=${encodeURIComponent(fullCallback)}`, nextUrl));
      }
    }

    return NextResponse.next();
  } catch (error) {
    console.error("Error en middleware de seguridad Edge:", error);
    return NextResponse.next();
  }
});

export const config = {
  matcher: [
    /*
     * Aplica a todas las rutas de páginas excepto /api/* y archivos estáticos como favicon, png, svg, etc.
     */
    "/((?!api/|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
