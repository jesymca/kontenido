import Link from "next/link";
import { db } from "@/lib/db";
import { downloadInfractions, auditLog, users } from "@/lib/db/schema";
import { desc, eq } from "drizzle-orm";
import { AlertOctagon, ShieldAlert, ArrowUpRight } from "lucide-react";

export const dynamic = "force-dynamic";

const SOURCE_LABELS: Record<string, string> = {
  CHAT_1A1: "Chat 1-a-1",
  KOINCIDEN_CHAT: "Chat Koinciden",
  CREATOR_PROFILE: "Perfil Creadora",
  CREATOR_USERNAME: "Enlace Usuario",
  POST_CONTENT: "Publicación",
  SUBSCRIPTION_PLAN: "Plan Suscripción",
  KOMESTIBLE_PROFILE: "Perfil Komestible",
  KOMESTIBLE_CAPTION: "Foto Komestible",
  AGENCY_PROFILE: "Perfil Agencia",
  AGENCY_CREATOR: "Creadora de Agencia",
  REGISTRATION: "Registro",
};

interface ParsedAuditMeta {
  fieldLabel?: string | null;
  detectedType?: string;
  matchedRule?: string | null;
  preview?: string;
}

function parseMeta(raw: string | null): ParsedAuditMeta {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as ParsedAuditMeta;
  } catch {
    return {};
  }
}

/**
 * Vista de Auditoría de Infracciones Anti-Descarga y Bloqueos Anti-Fuga (/admin/infracciones)
 */
export default async function AdminInfraccionesPage() {
  const [infractions, contactBlocks, allUsers] = await Promise.all([
    db.query.downloadInfractions.findMany({
      orderBy: [desc(downloadInfractions.createdAt)],
    }),
    db.query.auditLog.findMany({
      where: eq(auditLog.action, "OFF_PLATFORM_CONTACT_BLOCKED"),
      orderBy: [desc(auditLog.createdAt)],
      limit: 100,
    }),
    db.query.users.findMany({
      columns: { id: true, username: true, status: true },
    }),
  ]);

  const userMap = new Map(allUsers.map((u) => [u.id, u]));

  const enrichedInfractions = infractions.map((item) => ({
    ...item,
    username: userMap.get(item.userId)?.username || "Usuario",
  }));

  const enrichedContactBlocks = contactBlocks.map((item) => {
    const actor = item.actorId ? userMap.get(item.actorId) : undefined;
    const meta = parseMeta(item.meta);
    return {
      id: item.id,
      createdAt: item.createdAt,
      username: actor?.username || "visitante",
      userStatus: actor?.status || null,
      source: SOURCE_LABELS[item.entity] || item.entity,
      fieldLabel: meta.fieldLabel || "Campo de texto",
      detectedType: meta.detectedType || "EXTERNAL_APP",
      matchedRule: meta.matchedRule || "",
      preview: meta.preview || "",
    };
  });

  return (
    <div className="space-y-8 max-w-6xl">
      <div>
        <h1 className="text-2xl font-black text-white tracking-tight flex items-center gap-2">
          <AlertOctagon className="w-6 h-6 text-red-500" />
          Infracciones, Anti-Fuga y Suspensiones
        </h1>
        <p className="text-slate-400 text-xs sm:text-sm mt-1">
          Monitoreo de intentos de descarga no autorizada e intentos bloqueados de sacar la comunicación fuera de KONTENIDO (redes sociales, teléfonos, enlaces).
        </p>
      </div>

      {/* Bloqueos Anti-Fuga */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-black text-white flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-amber-400" />
            Intentos Bloqueados de Contacto Externo / Redes Sociales ({enrichedContactBlocks.length})
          </h2>
          <Link
            href="/admin/usuarios"
            className="text-xs font-bold text-rose-400 hover:text-rose-300 inline-flex items-center gap-1"
          >
            Gestionar o suspender usuarios <ArrowUpRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
          {enrichedContactBlocks.length > 0 ? (
            <>
              {/* Tarjetas Móviles (< md) */}
              <div className="md:hidden divide-y divide-slate-800/70">
                {enrichedContactBlocks.map((item) => (
                  <div key={item.id} className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-bold text-white text-xs">@{item.username}</span>
                        {item.userStatus === "SUSPENDED" && (
                          <span className="ml-2 px-1.5 py-0.5 rounded bg-red-500/20 text-red-400 text-[9px]">
                            SUSPENDIDO
                          </span>
                        )}
                        <span className="text-[11px] text-slate-400 block mt-0.5">
                          {new Date(item.createdAt).toLocaleString("es-VE")}
                        </span>
                      </div>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 shrink-0">
                        {item.detectedType}
                      </span>
                    </div>
                    <div className="text-xs text-slate-300">
                      <span className="font-semibold text-white">{item.source}</span>{" "}
                      <span className="text-slate-500">({item.fieldLabel})</span>
                    </div>
                    {item.preview && (
                      <p className="p-2 rounded-xl bg-slate-950 border border-slate-800 font-mono text-[11px] text-red-300 break-all">
                        {item.preview}
                      </p>
                    )}
                  </div>
                ))}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-slate-400 uppercase tracking-wider text-[10px] border-b border-slate-800">
                  <tr>
                    <th className="py-3.5 px-4">Fecha</th>
                    <th className="py-3.5 px-4">Usuario</th>
                    <th className="py-3.5 px-4">Origen / Campo</th>
                    <th className="py-3.5 px-4">Tipo</th>
                    <th className="py-3.5 px-4">Extracto Bloqueado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {enrichedContactBlocks.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-800/30 transition">
                      <td className="py-3.5 px-4 text-slate-400 whitespace-nowrap">
                        {new Date(item.createdAt).toLocaleString("es-VE")}
                      </td>
                      <td className="py-3.5 px-4 font-bold text-white whitespace-nowrap">
                        @{item.username}
                        {item.userStatus === "SUSPENDED" && (
                          <span className="ml-2 px-1.5 py-0.5 rounded bg-red-500/20 text-red-400 text-[9px]">
                            SUSPENDIDO
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-slate-300">
                        <span className="font-semibold text-white block">{item.source}</span>
                        <span className="text-[10px] text-slate-500">{item.fieldLabel}</span>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                          {item.detectedType}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-[11px] text-red-300 max-w-xs truncate" title={item.preview}>
                        {item.preview}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </>
          ) : (
            <div className="text-center py-10 text-slate-500 text-xs">
              No se han registrado intentos bloqueados de contacto externo hasta el momento.
            </div>
          )}
        </div>
      </div>

      {/* Infracciones Anti-Descarga */}
      <div className="space-y-3">
        <h2 className="text-base font-black text-white flex items-center gap-2">
          <AlertOctagon className="w-5 h-5 text-red-500" />
          Infracciones Anti-Descarga y Captura ({enrichedInfractions.length})
        </h2>
        <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
          {enrichedInfractions.length > 0 ? (
            <>
              {/* Tarjetas Móviles (< md) */}
              <div className="md:hidden divide-y divide-slate-800/70">
                {enrichedInfractions.map((item) => (
                  <div key={item.id} className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-bold text-white text-xs block">@{item.username}</span>
                        <span className="text-[11px] text-slate-400 block">
                          {new Date(item.createdAt).toLocaleString("es-VE")}
                        </span>
                      </div>
                      {item.isSuspended === 1 ? (
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-red-500/20 text-red-400 border border-red-500/30 shrink-0">
                          Cuenta Suspendida
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-400 shrink-0">
                          Advertencia
                        </span>
                      )}
                    </div>
                    <p className="font-mono text-[11px] text-red-400 font-semibold break-all">
                      {item.detectedAction}
                    </p>
                    <p className="font-mono text-[11px] text-slate-400 break-all">
                      IP: {item.ipAddress || "127.0.0.1"}
                    </p>
                  </div>
                ))}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-slate-400 uppercase tracking-wider text-[10px] border-b border-slate-800">
                  <tr>
                    <th className="py-3.5 px-4">Fecha y Hora</th>
                    <th className="py-3.5 px-4">Consumidor</th>
                    <th className="py-3.5 px-4">Acción Detectada</th>
                    <th className="py-3.5 px-4">Dirección IP</th>
                    <th className="py-3.5 px-4">Sanción Aplicada</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {enrichedInfractions.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-800/30 transition">
                      <td className="py-3.5 px-4 text-slate-400">
                        {new Date(item.createdAt).toLocaleString("es-VE")}
                      </td>
                      <td className="py-3.5 px-4 font-bold text-white">
                        @{item.username}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-[11px] text-red-400 font-semibold">
                        {item.detectedAction}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-400 text-[11px]">
                        {item.ipAddress || "127.0.0.1"}
                      </td>
                      <td className="py-3.5 px-4">
                        {item.isSuspended === 1 ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-red-500/20 text-red-400 border border-red-500/30">
                            Cuenta Suspendida
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-400">
                            Advertencia
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </>
          ) : (
            <div className="text-center py-12 text-slate-500 text-xs">
              No se han registrado infracciones de descarga hasta el momento.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
