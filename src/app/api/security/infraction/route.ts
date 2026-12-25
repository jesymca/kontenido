import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { downloadInfractions, users, auditLog, posts, mediaAssets } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { runAtomicTx } from "@/lib/ledger";
import {
  checkRateLimit,
  getClientIp,
  verifySameOriginRequest,
} from "@/lib/requestSecurity";

/**
 * Endpoint de seguridad para reportar intentos indebidos de descarga o captura
 * Aplicable a consumidores sin permiso VIP.
 */
export async function POST(req: Request) {
  try {
    const originCheck = verifySameOriginRequest(req);
    if (!originCheck.ok) {
      return NextResponse.json(
        { success: false, message: originCheck.error },
        { status: originCheck.status }
      );
    }

    const session = await auth();

    if (!session?.user?.id) {
      return NextResponse.json({ success: false, message: "No autenticado" }, { status: 401 });
    }

    const rate = checkRateLimit({
      key: `security:infraction:${session.user.id}:${getClientIp(req.headers)}`,
      limit: 20,
      windowMs: 60 * 1000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { success: false, message: "Demasiadas solicitudes" },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } }
      );
    }

    const dbUser = await db.query.users.findFirst({
      where: eq(users.id, session.user.id),
      columns: { id: true, role: true, allowDownload: true, status: true },
    });

    if (!dbUser) {
      return NextResponse.json({ success: false, message: "Usuario no encontrado" }, { status: 401 });
    }

    if (dbUser.allowDownload === 1 || dbUser.role === "SUPER_ADMIN") {
      return NextResponse.json({ success: true, exempted: true });
    }

    const body = await req.json().catch(() => ({}));
    const rawAction = typeof body.action === "string" ? body.action.trim() : "";
    const detectedAction =
      rawAction && /^[A-Za-z0-9_:-]{3,80}$/.test(rawAction)
        ? rawAction
        : "INTENTO_DESCARGA_NO_AUTORIZADA";

    const rawPostId = typeof body.postId === "string" ? body.postId.trim() : null;
    const rawMediaAssetId = typeof body.mediaAssetId === "string" ? body.mediaAssetId.trim() : null;

    const [validPost, validAsset] = await Promise.all([
      rawPostId
        ? db.query.posts.findFirst({ where: eq(posts.id, rawPostId), columns: { id: true } })
        : Promise.resolve(null),
      rawMediaAssetId
        ? db.query.mediaAssets.findFirst({
            where: eq(mediaAssets.id, rawMediaAssetId),
            columns: { id: true },
          })
        : Promise.resolve(null),
    ]);

    const ipAddress = req.headers.get("x-forwarded-for") || "127.0.0.1";
    const userAgent = (req.headers.get("user-agent") || "Desconocido").slice(0, 300);
    const now = new Date().toISOString();
    const infractionId = crypto.randomUUID();

    await runAtomicTx(async (tx) => {
      await tx.insert(downloadInfractions).values({
        id: infractionId,
        userId: dbUser.id,
        postId: validPost?.id ?? null,
        mediaAssetId: validAsset?.id ?? null,
        detectedAction,
        ipAddress,
        userAgent,
        isSuspended: 1,
        notes: "Suspensión automática por intento indebido de descarga o captura de pantalla",
        createdAt: now,
      });

      await tx
        .update(users)
        .set({
          status: "SUSPENDED",
          suspensionReason: `Cuenta suspendida automáticamente por: ${detectedAction}. Queda prohibida la extracción no autorizada de contenido.`,
          updatedAt: now,
        })
        .where(eq(users.id, dbUser.id));

      await tx.insert(auditLog).values({
        id: crypto.randomUUID(),
        actorId: dbUser.id,
        action: "ACCOUNT_SUSPENDED_ANTI_DOWNLOAD",
        entity: "users",
        entityId: dbUser.id,
        meta: JSON.stringify({ detectedAction, ipAddress, userAgent, infractionId }),
        ipAddress,
        createdAt: now,
      });
    });

    return NextResponse.json({
      success: true,
      suspended: true,
      reason: "Tu cuenta ha sido suspendida por intentar descargar o capturar contenido sin autorización.",
    });
  } catch (err: any) {
    console.error("Error en endpoint de infracción:", err);
    return NextResponse.json({ success: false, error: "Error procesando reporte" }, { status: 500 });
  }
}
