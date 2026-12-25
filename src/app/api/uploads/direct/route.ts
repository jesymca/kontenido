import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import {
  BUCKETS,
  isR2Configured,
  uploadBufferToR2,
  getBufferFromR2,
  deleteObjectFromR2,
  createMultipartUploadInR2,
  uploadPartToR2,
  completeMultipartUploadInR2,
  abortMultipartUploadInR2,
} from "@/lib/r2";
import { resolveUploadTarget } from "@/lib/r2/uploads";
import { normalizeSafeMediaKey } from "@/lib/mediaAuth";
import { eq } from "drizzle-orm";
import {
  checkRateLimit,
  getClientIp,
  verifySameOriginRequest,
} from "@/lib/requestSecurity";

export const dynamic = "force-dynamic";

const MAX_SINGLE_SLICE_BYTES = 4.2 * 1024 * 1024;

function isAuthorizedUserKey(userId: string, rawKey: string): string | null {
  const safe = normalizeSafeMediaKey(rawKey);
  if (!safe) return null;
  if (safe.startsWith(`creators/${userId}/`) || safe.startsWith(`komestible/${userId}/`)) {
    return safe;
  }
  return null;
}

function resolveValidatedBucket(userId: string, key: string, rawBucket?: string | null): string | null {
  const isKycKey = key.startsWith(`creators/${userId}/kyc/`);
  const expectedBucket = isKycKey ? BUCKETS.PRIVATE : BUCKETS.MEDIA;
  if (rawBucket && rawBucket !== expectedBucket) {
    return null;
  }
  return expectedBucket;
}

/**
 * Endpoint same-origin para subir archivos a Cloudflare R2 desde el servidor.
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
      key: `uploads:direct:${session.user.id}:${getClientIp(req.headers)}`,
      limit: 240,
      windowMs: 60 * 1000,
    });
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Demasiadas peticiones de subida en este minuto." },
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

    const userId = dbUser.id;
    const action = (req.headers.get("x-upload-action") || "single").toLowerCase();

    if (action === "init") {
      const body = await req.json();
      const resolved = resolveUploadTarget({
        userId,
        filename: body?.filename,
        contentType: body?.contentType,
        sizeBytes: Number(body?.sizeBytes) || 0,
        category: body?.category,
      });

      if (!resolved.ok) {
        return NextResponse.json({ error: resolved.error }, { status: resolved.status });
      }

      const { bucket, key, contentType } = resolved.target;
      const uploadId = await createMultipartUploadInR2(bucket, key, contentType);

      return NextResponse.json({
        success: true,
        uploadId,
        key,
        bucket,
        contentType,
      });
    }

    if (action === "chunk") {
      const uploadId = (req.headers.get("x-upload-id") || "").trim();
      const rawKeyHeader = req.headers.get("x-upload-key") || "";
      const key = isAuthorizedUserKey(userId, rawKeyHeader);
      const partNumber = parseInt(req.headers.get("x-upload-part-number") || "1", 10);
      const subIndex = parseInt(req.headers.get("x-upload-sub-index") || "0", 10);
      const isLastSlice = req.headers.get("x-upload-is-last-slice") === "1";

      if (
        !uploadId ||
        !key ||
        !Number.isInteger(partNumber) ||
        partNumber < 1 ||
        partNumber > 10000 ||
        (subIndex !== 0 && subIndex !== 1)
      ) {
        return NextResponse.json(
          { error: "Parámetros de fragmento inválidos o no autorizados." },
          { status: 400 }
        );
      }

      const bucket = resolveValidatedBucket(userId, key, req.headers.get("x-upload-bucket"));
      if (!bucket) {
        return NextResponse.json({ error: "Bucket de destino no autorizado." }, { status: 403 });
      }

      const arrayBuffer = await req.arrayBuffer();
      const sliceBuffer = Buffer.from(arrayBuffer);

      if (sliceBuffer.length === 0 || sliceBuffer.length > MAX_SINGLE_SLICE_BYTES) {
        return NextResponse.json(
          { error: "Tamaño de fragmento fuera de rango." },
          { status: 400 }
        );
      }

      const tempKey = `temp_chunks/${userId}/${uploadId.replace(/[^a-zA-Z0-9_-]/g, "")}_${partNumber}`;

      if (subIndex === 0) {
        if (isLastSlice) {
          const part = await uploadPartToR2(bucket, key, uploadId, partNumber, sliceBuffer);
          return NextResponse.json({ success: true, part });
        }

        await uploadBufferToR2(bucket, tempKey, sliceBuffer, "application/octet-stream");
        return NextResponse.json({ success: true, staged: true });
      }

      const firstHalf = await getBufferFromR2(bucket, tempKey);
      const combined = Buffer.concat([firstHalf, sliceBuffer]);
      const part = await uploadPartToR2(bucket, key, uploadId, partNumber, combined);
      await deleteObjectFromR2(bucket, tempKey).catch(() => {});

      return NextResponse.json({ success: true, part });
    }

    if (action === "complete") {
      const body = await req.json();
      const uploadId = (body?.uploadId || "").trim();
      const key = isAuthorizedUserKey(userId, (body?.key || "").trim());
      const parts = Array.isArray(body?.parts)
        ? body.parts.filter(
            (p: any) =>
              p &&
              typeof p.ETag === "string" &&
              Number.isInteger(p.PartNumber) &&
              p.PartNumber >= 1
          )
        : [];

      if (!uploadId || !key || parts.length === 0) {
        return NextResponse.json(
          { error: "Datos incompletos para finalizar la subida." },
          { status: 400 }
        );
      }

      const bucket = resolveValidatedBucket(userId, key, body?.bucket);
      if (!bucket) {
        return NextResponse.json({ error: "Bucket de destino no autorizado." }, { status: 403 });
      }

      await completeMultipartUploadInR2(bucket, key, uploadId, parts);

      return NextResponse.json({
        success: true,
        key,
        bucket,
        contentType: body?.contentType || "application/octet-stream",
        sizeBytes: Number(body?.sizeBytes) || 0,
      });
    }

    if (action === "abort") {
      const body = await req.json().catch(() => ({}));
      const uploadId = (body?.uploadId || "").trim();
      const key = isAuthorizedUserKey(userId, (body?.key || "").trim());
      if (uploadId && key) {
        const bucket = resolveValidatedBucket(userId, key, body?.bucket);
        if (bucket) {
          await abortMultipartUploadInR2(bucket, key, uploadId);
        }
      }
      return NextResponse.json({ success: true });
    }

    // Modo "single"
    const reqContentType = (req.headers.get("content-type") || "").toLowerCase();
    let filename = "";
    let fileMime = "";
    let category = "post";
    let buffer: Buffer;

    if (reqContentType.startsWith("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("file");
      category = (formData.get("category") as string) || "post";
      if (!(file instanceof File)) {
        return NextResponse.json({ error: "Archivo requerido" }, { status: 400 });
      }
      filename = file.name;
      fileMime = file.type;
      buffer = Buffer.from(await file.arrayBuffer());
    } else {
      filename = decodeURIComponent(req.headers.get("x-upload-filename") || `archivo_${Date.now()}`);
      fileMime = req.headers.get("x-upload-content-type") || reqContentType;
      category = req.headers.get("x-upload-category") || "post";
      buffer = Buffer.from(await req.arrayBuffer());
    }

    if (buffer.length === 0) {
      return NextResponse.json({ error: "El archivo está vacío." }, { status: 400 });
    }

    if (buffer.length > MAX_SINGLE_SLICE_BYTES) {
      return NextResponse.json(
        { error: "El archivo requiere subida fragmentada." },
        { status: 413 }
      );
    }

    const resolved = resolveUploadTarget({
      userId,
      filename,
      contentType: fileMime,
      sizeBytes: buffer.length,
      category,
    });

    if (!resolved.ok) {
      return NextResponse.json({ error: resolved.error }, { status: resolved.status });
    }

    const { bucket, key, contentType } = resolved.target;
    await uploadBufferToR2(bucket, key, buffer, contentType);

    return NextResponse.json({
      success: true,
      key,
      bucket,
      contentType,
      sizeBytes: buffer.length,
    });
  } catch (err: any) {
    console.error("Error en subida a R2 desde servidor:", err);
    return NextResponse.json(
      { error: "Error subiendo archivo al almacenamiento." },
      { status: 500 }
    );
  }
}
