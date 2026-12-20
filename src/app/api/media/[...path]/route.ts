import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { BUCKETS, s3Client } from "@/lib/r2";
import { authorizeMediaAccess, normalizeSafeMediaKey, type MediaViewer } from "@/lib/mediaAuth";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { eq } from "drizzle-orm";

export const dynamic = "force-dynamic";

const DANGEROUS_INLINE_TYPES = new Set([
  "image/svg+xml",
  "text/html",
  "application/xhtml+xml",
  "application/javascript",
  "text/javascript",
  "application/xml",
  "text/xml",
]);

/**
 * Endpoint para servir imágenes y medios almacenados en Cloudflare R2 con control de acceso y entitlements.
 * GET /api/media/{key...}
 */
export async function GET(
  req: NextRequest,
  _context: { params: Promise<{ path?: string[] }> }
) {
  try {
    const url = new URL(req.url);
    const rawKey = url.pathname.replace(/^\/api\/media\//, "");

    const safeKey = normalizeSafeMediaKey(rawKey);
    if (!safeKey) {
      return NextResponse.json({ error: "Clave de archivo inválida o no proporcionada" }, { status: 400 });
    }

    const session = await auth();
    let viewer: MediaViewer | null = null;
    if (session?.user?.id) {
      const dbUser = await db.query.users.findFirst({
        where: eq(users.id, session.user.id),
        columns: { id: true, username: true, role: true, status: true },
      });
      if (dbUser) {
        viewer = dbUser;
      }
    }

    const authResult = await authorizeMediaAccess({ rawKey: safeKey, viewer });
    if (!authResult.allowed) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status });
    }

    const command = new GetObjectCommand({
      Bucket: BUCKETS.MEDIA,
      Key: safeKey,
    });

    const response = await s3Client.send(command);

    if (!response.Body) {
      return NextResponse.json({ error: "Archivo no encontrado" }, { status: 404 });
    }

    const headers = new Headers();
    const rawContentType = (response.ContentType || "application/octet-stream")
      .split(";")[0]
      .trim()
      .toLowerCase();

    if (DANGEROUS_INLINE_TYPES.has(rawContentType)) {
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Content-Disposition", "attachment");
    } else {
      headers.set("Content-Type", response.ContentType || "application/octet-stream");
    }

    if (response.ContentLength) {
      headers.set("Content-Length", response.ContentLength.toString());
    }

    headers.set("X-Content-Type-Options", "nosniff");
    headers.set(
      "Cache-Control",
      authResult.isPublic
        ? "public, max-age=3600, stale-while-revalidate=86400"
        : "private, no-store"
    );

    const webStream = response.Body.transformToWebStream();
    return new NextResponse(webStream, {
      status: 200,
      headers,
    });
  } catch (err: any) {
    if (err.name === "NoSuchKey" || err.$metadata?.httpStatusCode === 404) {
      return NextResponse.json({ error: "Archivo no encontrado" }, { status: 404 });
    }
    console.error("Error al servir medio desde R2:", err);
    return NextResponse.json({ error: "Error al recuperar archivo" }, { status: 500 });
  }
}
