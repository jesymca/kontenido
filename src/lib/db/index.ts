import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "./schema";

/**
 * Cliente de conexión a Turso (LibSQL)
 * Next.js carga las variables de entorno de forma nativa.
 */
const fallbackFileUrl =
  process.env.VERCEL === "1" || process.env.NODE_ENV === "production"
    ? "file:/tmp/kontenido-local.db"
    : "file:local.db";
const url = process.env.TURSO_DATABASE_URL?.trim() || fallbackFileUrl;
const authToken = process.env.TURSO_AUTH_TOKEN?.trim() || undefined;

if (process.env.NODE_ENV === "production" && !process.env.TURSO_DATABASE_URL) {
  console.warn(
    "⚠️ ALERTA KONTENIDO: TURSO_DATABASE_URL no está definida en este entorno de Vercel (revisa si está marcada para Preview y Production)."
  );
}

export const client = createClient({
  url,
  authToken,
});

export const db = drizzle(client, { schema });


