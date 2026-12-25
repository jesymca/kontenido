import { NextRequest, NextResponse } from "next/server";
import { handlers } from "@/auth";
import {
  checkRateLimit,
  getClientIp,
  verifySameOriginRequest,
} from "@/lib/requestSecurity";

/**
 * Route Handlers de NextAuth v5 (GET y POST)
 * Gestiona autenticación, tokens de sesión y llamadas de callback de proveedores
 * con protección Same-Origin y Rate Limiting en endpoints de inicio de sesión.
 */
export const GET = handlers.GET;

export async function POST(req: NextRequest) {
  const pathname = req.nextUrl.pathname;
  const isCallbackFromExternalProvider =
    pathname.includes("/callback/") && !pathname.includes("/callback/credentials");

  if (!isCallbackFromExternalProvider) {
    const originCheck = verifySameOriginRequest(req);
    if (!originCheck.ok) {
      return NextResponse.json({ error: originCheck.error }, { status: originCheck.status });
    }
  }

  if (
    pathname.includes("/callback/credentials") ||
    pathname.includes("/signin")
  ) {
    const clientIp = getClientIp(req.headers);
    const rate = checkRateLimit({
      key: `auth:post:${clientIp}`,
      limit: 20,
      windowMs: 5 * 60 * 1000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Demasiados intentos de autenticación. Espera unos minutos." },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }
  }

  return handlers.POST(req);
}
