"use server";

import crypto from "crypto";
import sharp from "sharp";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { kycDocuments, users, creatorContracts, auditLog, settings } from "@/lib/db/schema";
import { ensureKomestibleSchema } from "@/lib/db/initKomestible";
import { calculateExactAge } from "@/lib/cedulaParser";
import { eq, and, ne } from "drizzle-orm";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { BUCKETS, getPresignedUploadUrl, getBufferFromR2, isR2Configured } from "@/lib/r2";
import { normalizeSafeMediaKey } from "@/lib/mediaAuth";

/**
 * Genera URLs prefirmadas para que la creadora suba los 3 documentos de KYC
 * directamente a Cloudflare R2 privado.
 */
export async function getKycUploadUrlsAction() {
  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  const dbUser = await db.query.users.findFirst({ where: eq(users.id, session.user.id) });
  if (!dbUser || dbUser.status === "SUSPENDED") {
    return { error: "Cuenta no autorizada o suspendida." };
  }

  const userId = dbUser.id;
  const docId = crypto.randomUUID();

  const frontKey = `creators/${userId}/kyc/${docId}/front.jpg`;
  const backKey = `creators/${userId}/kyc/${docId}/back.jpg`;
  const selfieKey = `creators/${userId}/kyc/${docId}/selfie.jpg`;

  const [frontUrl, backUrl, selfieUrl] = await Promise.all([
    getPresignedUploadUrl(BUCKETS.PRIVATE, frontKey, "image/jpeg", 900),
    getPresignedUploadUrl(BUCKETS.PRIVATE, backKey, "image/jpeg", 900),
    getPresignedUploadUrl(BUCKETS.PRIVATE, selfieKey, "image/jpeg", 900),
  ]);

  return {
    docId,
    frontKey,
    backKey,
    selfieKey,
    urls: {
      front: frontUrl,
      back: backUrl,
      selfie: selfieUrl,
    },
  };
}

interface ImageIntegrityResult {
  passed: boolean;
  reasons: string[];
}

/**
 * Verifica directamente en el servidor con Sharp que las 3 imágenes subidas a R2:
 * - Sean imágenes reales decodificables (JPEG/PNG/WebP/HEIF/AVIF)
 * - Tengan resolución mínima legible
 * - No sean imágenes vacías/monocromáticas
 * - Sean 3 archivos distintos
 */
async function verifyKycImagesIntegrity(
  frontKey: string,
  backKey: string,
  selfieKey: string
): Promise<ImageIntegrityResult> {
  if (!isR2Configured()) {
    return {
      passed: false,
      reasons: ["Almacenamiento R2 no configurado para verificación de integridad de imagen"],
    };
  }

  try {
    const [frontBuf, backBuf, selfieBuf] = await Promise.all([
      getBufferFromR2(BUCKETS.PRIVATE, frontKey),
      getBufferFromR2(BUCKETS.PRIVATE, backKey),
      getBufferFromR2(BUCKETS.PRIVATE, selfieKey),
    ]);

    const buffers: Array<{ label: string; buf: Buffer }> = [
      { label: "Frente del documento", buf: frontBuf },
      { label: "Reverso del documento", buf: backBuf },
      { label: "Selfie con documento", buf: selfieBuf },
    ];

    const reasons: string[] = [];
    const hashes = new Set<string>();

    for (const item of buffers) {
      if (!item.buf || item.buf.length < 3_000) {
        reasons.push(`${item.label}: archivo demasiado pequeño o vacío`);
        continue;
      }

      const sha = crypto.createHash("sha256").update(item.buf).digest("hex");
      hashes.add(sha);

      try {
        const img = sharp(item.buf);
        const [meta, stats] = await Promise.all([img.metadata(), img.stats()]);
        const w = meta.width || 0;
        const h = meta.height || 0;
        const allowedFormats = new Set(["jpeg", "png", "webp", "heif", "avif"]);

        if (!meta.format || !allowedFormats.has(meta.format)) {
          reasons.push(`${item.label}: formato de imagen no soportado`);
        } else if (Math.min(w, h) < 180 || Math.max(w, h) < 260) {
          reasons.push(`${item.label}: resolución insuficiente (${w}x${h}px)`);
        }

        const avgStdev =
          stats.channels.length > 0
            ? stats.channels.reduce((acc, c) => acc + c.stdev, 0) / stats.channels.length
            : 0;
        if (avgStdev < 10) {
          reasons.push(`${item.label}: imagen sin contraste o en blanco`);
        }
      } catch {
        reasons.push(`${item.label}: archivo de imagen corrupto o ilegible`);
      }
    }

    if (hashes.size < 3) {
      reasons.push("Las 3 fotografías deben ser distintas (se detectaron archivos repetidos)");
    }

    return {
      passed: reasons.length === 0,
      reasons,
    };
  } catch (err) {
    console.warn("Aviso al verificar integridad de imágenes KYC en R2:", err);
    return {
      passed: false,
      reasons: ["No se pudieron inspeccionar las imágenes en R2 para verificación"],
    };
  }
}

/**
 * Enviar solicitud de KYC tras subir los documentos a R2.
 * Fail-safe: no confía en señales OCR enviadas por el cliente para auto-aprobar (+18);
 * envía siempre a revisión administrativa MANUAL (PENDING) salvo verificación externa en servidor.
 */
export async function submitKycAction(formData: FormData) {
  await ensureKomestibleSchema();
  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  const dbUser = await db.query.users.findFirst({ where: eq(users.id, session.user.id) });
  if (!dbUser || dbUser.status === "SUSPENDED") {
    return { error: "Tu cuenta está suspendida." };
  }

  const userId = dbUser.id;
  const docId = (formData.get("docId") as string) || crypto.randomUUID();
  const frontKey = normalizeSafeMediaKey((formData.get("frontKey") as string) || "");
  const backKey = normalizeSafeMediaKey((formData.get("backKey") as string) || "");
  const selfieKey = normalizeSafeMediaKey((formData.get("selfieKey") as string) || "");
  const idNumber = (formData.get("idNumber") as string)?.trim();
  const fullName = (formData.get("fullName") as string)?.trim();
  const birthDate = (formData.get("birthDate") as string)?.trim();
  const rawDocType = (formData.get("documentType") as string)?.trim().toUpperCase();
  const documentType =
    rawDocType === "PASSPORT" || rawDocType === "NATIONAL_ID" || rawDocType === "CEDULA_VE"
      ? rawDocType
      : "CEDULA_VE";

  const ocrBirthDate = (formData.get("ocrBirthDate") as string)?.trim() || "";
  const ocrConfidenceRaw = parseFloat((formData.get("ocrConfidence") as string) || "0");
  const ocrConfidence = Number.isFinite(ocrConfidenceRaw)
    ? Math.max(0, Math.min(100, Math.round(ocrConfidenceRaw * 10) / 10))
    : 0;

  if (!frontKey || !backKey || !selfieKey || !idNumber || !fullName || !birthDate) {
    return { error: "Todos los campos y fotografías del documento de identidad son obligatorios." };
  }

  const expectedPrefix = `creators/${userId}/kyc/`;
  if (
    !frontKey.startsWith(expectedPrefix) ||
    !backKey.startsWith(expectedPrefix) ||
    !selfieKey.startsWith(expectedPrefix)
  ) {
    return { error: "Claves de archivos KYC inválidas." };
  }

  const actualAge = calculateExactAge(birthDate);
  if (actualAge === null || actualAge > 110) {
    return { error: "La fecha de nacimiento ingresada no es válida." };
  }
  if (actualAge < 18) {
    return { error: "Rechazado automáticamente: Debes tener 18 años o más para verificar tu identidad." };
  }

  if (ocrBirthDate) {
    const ocrAge = calculateExactAge(ocrBirthDate);
    if (ocrAge !== null && ocrAge < 18) {
      return {
        error: `Rechazado automáticamente: El documento escaneado indica ${ocrAge} años (menor de edad).`,
      };
    }
  }

  const normalizedIdDigits = idNumber.replace(/[^A-Z0-9]/gi, "").toUpperCase();

  const [autoSettingRow, imageIntegrity, matchingOtherDocs] = await Promise.all([
    db.query.settings.findFirst({
      where: eq(settings.key, "kyc_auto_approve_enabled"),
    }),
    verifyKycImagesIntegrity(frontKey, backKey, selfieKey),
    db.query.kycDocuments.findMany({
      where: and(
        eq(kycDocuments.extractedCedula, idNumber),
        ne(kycDocuments.userId, userId)
      ),
      with: {
        user: true,
      },
    }),
  ]);

  // Fail-closed: por defecto false si no existe setting explícito "1"
  const autoApproveSettingEnabled = autoSettingRow?.value === "1";
  const manualReasons: string[] = [];

  if (!autoApproveSettingEnabled) {
    manualReasons.push("Auto-aprobación desactivada (política fail-safe)");
  }

  if (!imageIntegrity.passed) {
    manualReasons.push(...imageIntegrity.reasons);
  }

  const linkedToSuspendedAccount = matchingOtherDocs.some(
    (d) => d.user?.status === "SUSPENDED"
  );
  if (linkedToSuspendedAccount) {
    manualReasons.push("Número de documento vinculado previamente a una cuenta suspendida");
  }

  if (normalizedIdDigits.length < 5) {
    manualReasons.push("Número de documento demasiado corto");
  }

  // Las señales OCR del cliente son únicamente informativas; nunca bastan para auto-aprobar en servidor.
  manualReasons.push("Requiere verificación humana o proveedor KYC de servidor (+18)");

  const canAutoApprove = false;
  const now = new Date().toISOString();
  const finalStatus: "PENDING" = "PENDING";
  const verificationMode: "MANUAL" = "MANUAL";
  const autoCheckSummary = `Enviado a revisión manual: ${manualReasons.join(" • ")}.`;

  await db.insert(kycDocuments).values({
    id: docId,
    userId,
    documentType,
    frontKey,
    backKey,
    selfieKey,
    extractedCedula: idNumber,
    extractedFullName: fullName,
    extractedBirthDate: birthDate,
    ageVerified: 0,
    status: finalStatus,
    verificationMode,
    autoCheckSummary,
    ocrConfidence: ocrConfidence || null,
    reviewedAt: null,
    createdAt: now,
  });

  await db
    .update(users)
    .set({
      kycStatus: finalStatus,
      birthDate,
      updatedAt: now,
    })
    .where(eq(users.id, userId));

  const reqHeaders = await headers();
  const ipAddress = reqHeaders.get("x-forwarded-for") || "127.0.0.1";
  await db.insert(auditLog).values({
    id: crypto.randomUUID(),
    actorId: userId,
    action: "KYC_SUBMITTED_PENDING",
    entity: "kyc_documents",
    entityId: docId,
    meta: JSON.stringify({
      documentType,
      actualAge,
      ocrConfidence,
      autoApproved: canAutoApprove,
      summary: autoCheckSummary,
    }),
    ipAddress,
    createdAt: now,
  });

  revalidatePath("/", "layout");
  revalidatePath("/panel");
  revalidatePath("/panel/perfil");
  revalidatePath("/panel/kyc");
  revalidatePath("/admin/kyc");
  revalidatePath("/admin/usuarios");

  return {
    success: true,
    autoApproved: canAutoApprove,
    status: finalStatus,
    age: actualAge,
    summary: autoCheckSummary,
  };
}

/**
 * Firma digital del Contrato Virtual de Creador KONTENIDO
 */
export async function signContractAction(formData: FormData) {
  const session = await auth();
  if (!session?.user) {
    return { error: "No autorizado" };
  }

  const dbUser = await db.query.users.findFirst({ where: eq(users.id, session.user.id) });
  if (!dbUser || dbUser.status === "SUSPENDED") {
    return { error: "Tu cuenta está suspendida." };
  }

  const userId = dbUser.id;
  const fullName = (formData.get("fullName") as string)?.trim();
  const idDocument = (formData.get("idDocument") as string)?.trim();
  const accepted = formData.get("accepted") === "on";

  if (!accepted || !fullName || !idDocument) {
    return { error: "Debes aceptar los términos del contrato e ingresar tu nombre y documento de identidad." };
  }

  const reqHeaders = await headers();
  const ipAddress = reqHeaders.get("x-forwarded-for") || "127.0.0.1";
  const userAgent = reqHeaders.get("user-agent") || "Navegador Web";
  const now = new Date().toISOString();
  const contractId = crypto.randomUUID();

  await db.insert(creatorContracts).values({
    id: contractId,
    creatorId: userId,
    acceptedAt: now,
    ipAddress,
    userAgent,
    contractVersion: "v1.0",
    fullName,
    idDocument,
    pdfKey: `creators/${userId}/contracts/v1.0.pdf`,
  });

  await db.insert(auditLog).values({
    id: crypto.randomUUID(),
    actorId: userId,
    action: "CREATOR_CONTRACT_SIGNED",
    entity: "creator_contracts",
    entityId: contractId,
    meta: JSON.stringify({ fullName, idDocument, ipAddress, userAgent }),
    ipAddress,
    createdAt: now,
  });

  return { success: true };
}
