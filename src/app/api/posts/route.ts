import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { createPostForCreator } from "@/lib/posts";
import {
  checkRateLimit,
  getClientIp,
  verifySameOriginRequest,
} from "@/lib/requestSecurity";

export const dynamic = "force-dynamic";

/**
 * Endpoint REST fallback para guardar una nueva publicación.
 */
export async function POST(req: Request) {
  try {
    const originCheck = verifySameOriginRequest(req);
    if (!originCheck.ok) {
      return NextResponse.json({ error: originCheck.error }, { status: originCheck.status });
    }

    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const rate = checkRateLimit({
      key: `api:posts:${session.user.id}:${getClientIp(req.headers)}`,
      limit: 20,
      windowMs: 60 * 1000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Has superado el límite temporal de publicaciones. Espera un momento." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } }
      );
    }

    const body = await req.json();
    const result = await createPostForCreator(session.user, {
      title: body?.title,
      description: body?.description,
      priceKoin: body?.priceKoin,
      isPublicTeaser: body?.isPublicTeaser,
      mediaItems: body?.mediaItems,
      managedCreatorId: body?.managedCreatorId,
    });

    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    return NextResponse.json(result);
  } catch (err: any) {
    console.error("Error guardando publicación en /api/posts:", err);
    return NextResponse.json(
      { error: "Error al guardar la publicación." },
      { status: 500 }
    );
  }
}
