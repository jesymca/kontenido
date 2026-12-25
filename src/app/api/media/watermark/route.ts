import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { s3Client, BUCKETS, uploadBufferToR2 } from "@/lib/r2";
import { authorizeWatermarkRequest } from "@/lib/mediaAuth";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { signImageBufferWithSharp, signVideoWithFfmpeg } from "@/lib/watermarkServer";
import { eq } from "drizzle-orm";
import fs from "fs/promises";
import path from "path";
import os from "os";
import {
  checkRateLimit,
  getClientIp,
  verifySameOriginRequest,
} from "@/lib/requestSecurity";

export const dynamic = "force-dynamic";

/**
 * Endpoint de firmado de contenido en el servidor
 * POST /api/media/watermark
 * Valida propiedad del archivo y username autorizado antes de firmar y sobrescribir en R2.
 */
export async function POST(req: NextRequest) {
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
      key: `media:watermark:${session.user.id}:${getClientIp(req.headers)}`,
      limit: 30,
      windowMs: 60 * 1000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Demasiadas solicitudes de firmado. Intenta en unos segundos." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } }
      );
    }

    const dbUser = await db.query.users.findFirst({
      where: eq(users.id, session.user.id),
      columns: { id: true, username: true, role: true, status: true },
    });

    if (!dbUser || dbUser.status === "SUSPENDED") {
      return NextResponse.json({ error: "Cuenta no autorizada o suspendida" }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const rawKey = typeof body?.key === "string" ? body.key : "";
    const requestedUsername = typeof body?.username === "string" ? body.username : "";
    const type = body?.type;

    if (!rawKey) {
      return NextResponse.json({ error: "Parámetro key requerido" }, { status: 400 });
    }

    const authResult = await authorizeWatermarkRequest({
      rawKey,
      requestedUsername,
      viewer: dbUser,
    });

    if (!authResult.allowed) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status });
    }

    const { key, targetUsername } = authResult;

    const getCommand = new GetObjectCommand({
      Bucket: BUCKETS.MEDIA,
      Key: key,
    });

    const response = await s3Client.send(getCommand);
    if (!response.Body) {
      return NextResponse.json({ error: "Archivo original no encontrado en R2" }, { status: 404 });
    }

    const byteArray = await response.Body.transformToByteArray();
    const originalBuffer = Buffer.from(byteArray);

    const isVideo = type === "VIDEO" || key.endsWith(".mp4") || key.endsWith(".webm");

    if (!isVideo) {
      const signedBuffer = await signImageBufferWithSharp(originalBuffer, targetUsername);

      await uploadBufferToR2(
        BUCKETS.MEDIA,
        key,
        signedBuffer,
        response.ContentType || "image/jpeg"
      );

      return NextResponse.json({
        success: true,
        message: `Foto firmada con éxito para https://www.kontenido.online/${targetUsername}`,
        key,
      });
    } else {
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "kontenido-video-"));
      const inputPath = path.join(tempDir, "input_video.mp4");
      const outputPath = path.join(tempDir, "output_signed.mp4");

      try {
        await fs.writeFile(inputPath, originalBuffer);
        await signVideoWithFfmpeg(inputPath, outputPath, targetUsername);

        const signedVideoBuffer = await fs.readFile(outputPath);
        await uploadBufferToR2(
          BUCKETS.MEDIA,
          key,
          signedVideoBuffer,
          response.ContentType || "video/mp4"
        );

        return NextResponse.json({
          success: true,
          message: `Video firmado con éxito para https://www.kontenido.online/${targetUsername}`,
          key,
        });
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  } catch (err: any) {
    console.error("Error en API de firmado de medios:", err);
    return NextResponse.json({ error: "Error procesando firmado" }, { status: 500 });
  }
}
