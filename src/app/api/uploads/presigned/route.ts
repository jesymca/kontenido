import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { getPresignedUploadUrl, isR2Configured } from "@/lib/r2";
import { resolveUploadTarget } from "@/lib/r2/uploads";
import { eq } from "drizzle-orm";
import {
  checkRateLimit,
  getClientIp,
  verifySameOriginRequest,
} from "@/lib/requestSecurity";

/**
 * Endpoint para obtener una URL prefirmada de subida directa a Cloudflare R2.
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
      key: `uploads:presigned:${session.user.id}:${getClientIp(req.headers)}`,
      limit: 30,
      windowMs: 60 * 1000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Demasiadas solicitudes de subida. Intenta en unos segundos." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } }
      );
    }

    const dbUser = await db.query.users.findFirst({
      where: eq(users.id, session.user.id),
      columns: { id: true, status: true },
    });
    if (!dbUser || dbUser.status === "SUSPENDED") {
      return NextResponse.json({ error: "Cuenta no autorizada o suspendida." }, { status: 403 });
    }

    if (!isR2Configured()) {
      return NextResponse.json(
        { error: "Almacenamiento Cloudflare R2 no configurado en el servidor." },
        { status: 500 }
      );
    }

    const body = await req.json();
    const resolved = resolveUploadTarget({
      userId: dbUser.id,
      filename: body?.filename,
      contentType: body?.contentType,
      sizeBytes: Number(body?.sizeBytes) || 0,
      category: body?.category,
    });

    if (!resolved.ok) {
      return NextResponse.json({ error: resolved.error }, { status: resolved.status });
    }

    const { bucket, key, contentType } = resolved.target;
    const uploadUrl = await getPresignedUploadUrl(bucket, key, contentType, 900);

    return NextResponse.json({
      success: true,
      uploadUrl,
      key,
      bucket,
      contentType,
    });
  } catch (err: any) {
    console.error("Error generando URL prefirmada:", err);
    return NextResponse.json(
      { error: "Error generando URL prefirmada" },
      { status: 500 }
    );
  }
}
