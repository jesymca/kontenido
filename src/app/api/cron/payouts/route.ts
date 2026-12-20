import crypto from "crypto";
import { NextResponse } from "next/server";
import { ensureKomestibleSchema } from "@/lib/db/initKomestible";
import { runWeeklyPayouts } from "@/lib/ledger";

export const dynamic = "force-dynamic";

function verifyBearerSecret(authHeader: string | null, expectedSecret: string): boolean {
  if (!authHeader || !expectedSecret) return false;
  const expected = `Bearer ${expectedSecret}`;
  const a = Buffer.from(authHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Cron de Vercel para generar cortes semanales a creadores
 * - Fail-closed si CRON_SECRET no está configurado o no coincide
 * - Idempotente por semana ISO (sin doble liquidación ni reseteo de totalEarnedKoin)
 */
export async function GET(req: Request) {
  try {
    const cronSecret = process.env.CRON_SECRET?.trim();
    if (!cronSecret) {
      return NextResponse.json(
        { error: "CRON_SECRET no configurado en el servidor" },
        { status: 500 }
      );
    }

    const authHeader = req.headers.get("authorization");
    if (!verifyBearerSecret(authHeader, cronSecret)) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    await ensureKomestibleSchema();

    const result = await runWeeklyPayouts();

    return NextResponse.json({
      success: true,
      alreadyExecuted: result.alreadyExecuted,
      weekKey: result.weekKey,
      payoutsCreated: result.payoutsCreated,
      message: result.alreadyExecuted
        ? `El corte semanal ${result.weekKey} ya fue ejecutado anteriormente.`
        : `Cortes semanales (${result.weekKey}) generados con éxito: ${result.payoutsCreated} creadoras procesadas a tasa Bs. ${result.tasaParalelo.toFixed(2)}.`,
    });
  } catch (err: any) {
    console.error("Error en cron de cortes semanales:", err);
    return NextResponse.json({ error: "Error procesando cortes semanales" }, { status: 500 });
  }
}
