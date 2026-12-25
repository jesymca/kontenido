"use client";

import { useEffect, useState } from "react";
import UserLevelBadge from "./UserLevelBadge";
import { updateAdminUserAction, toggleUserSuspensionAction } from "@/actions/admin";
import CreatorContentModal, { CreatorPostModalItem } from "./CreatorContentModal";
import { useUiFeedback } from "./UiFeedbackProvider";
import { COUNTRIES, USER_GENDERS, getCountryMeta, normalizeGenderValue } from "@/lib/countries";
import { sanitizeNavHref, sanitizeUsernameSlug } from "@/lib/urlSafety";
import {
  Edit2,
  ShieldAlert,
  Check,
  X,
  Search,
  ExternalLink,
  ImageIcon,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ShieldCheck,
  Clock,
  AlertCircle,
} from "lucide-react";
import Link from "next/link";

interface UserItem {
  id: string;
  username: string;
  email: string;
  role: "SUPER_ADMIN" | "CREATOR" | "CONSUMER" | "AGENCY";
  status: "PENDING" | "ACTIVE" | "SUSPENDED";
  kycStatus: "NONE" | "PENDING" | "APPROVED" | "REJECTED";
  birthDate?: string | null;
  country?: string | null;
  gender?: string | null;
  level: number;
  vipMembershipId?: string | null;
  allowDownload: number;
  suspensionReason?: string | null;
  createdAt: string;
  profile?: {
    displayName?: string | null;
    bio?: string | null;
    avatarKey?: string | null;
    bannerKey?: string | null;
  } | null;
  posts?: CreatorPostModalItem[];
}

interface VipMembership {
  id: string;
  name: string;
  badgeText: string;
  badgeColor?: string;
}

interface Props {
  users: UserItem[];
  memberships: VipMembership[];
}

function getSafeProfileHref(username: string): string | null {
  const slug = sanitizeUsernameSlug(username);
  if (!slug) return null;
  return sanitizeNavHref(`/${slug}`);
}

export default function AdminUsersTable({ users, memberships }: Props) {
  const { notify, confirmDialog, promptDialog } = useUiFeedback();
  const [search, setSearch] = useState("");
  const [editingUser, setEditingUser] = useState<UserItem | null>(null);
  const [selectedKycStatus, setSelectedKycStatus] = useState<string>("NONE");
  const [selectedBirthDate, setSelectedBirthDate] = useState<string>("");
  const [contentModalUser, setContentModalUser] = useState<UserItem | null>(null);
  const [loading, setLoading] = useState(false);

  // Estados de paginación
  const [pageSize, setPageSize] = useState<number>(20);
  const [currentPage, setCurrentPage] = useState<number>(1);

  useEffect(() => {
    if (!editingUser) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading) {
        setEditingUser(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editingUser, loading]);

  const filtered = users.filter(
    (u) =>
      u.username.toLowerCase().includes(search.toLowerCase()) ||
      u.email.toLowerCase().includes(search.toLowerCase()) ||
      (u.profile?.displayName && u.profile.displayName.toLowerCase().includes(search.toLowerCase()))
  );

  // Cálculos de paginación
  const totalUsers = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalUsers / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const startIndex = (safeCurrentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalUsers);
  const paginatedUsers = filtered.slice(startIndex, endIndex);

  const handlePageSizeChange = (newSize: number) => {
    setPageSize(newSize);
    setCurrentPage(1);
  };

  const handleSearchChange = (val: string) => {
    setSearch(val);
    setCurrentPage(1);
  };

  const openEditModal = (u: UserItem) => {
    setEditingUser(u);
    setSelectedKycStatus(u.kycStatus || "NONE");
    setSelectedBirthDate(u.birthDate || "");
  };

  const handleEditSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);

    const formData = new FormData(e.currentTarget);
    try {
      const res = await updateAdminUserAction(formData);
      if (res.error) {
        notify({ message: res.error, tone: "error" });
        setLoading(false);
        return;
      }
      setEditingUser(null);
      window.location.reload();
    } catch {
      notify({ message: "Error actualizando usuario.", tone: "error" });
      setLoading(false);
    }
  };

  const handleToggleSuspension = async (u: UserItem) => {
    const isSuspended = u.status === "SUSPENDED";
    let reason: string | undefined = undefined;

    if (!isSuspended) {
      const inputReason = await promptDialog({
        title: `Suspender usuario @${u.username}`,
        message: "Ingresa el motivo de la suspensión para el usuario.",
        label: "Motivo de suspensión",
        defaultValue: "Intento de descarga no autorizada o infracción de normas",
        placeholder: "Describe el motivo de la suspensión...",
        confirmLabel: "Suspender usuario",
        cancelLabel: "Cancelar",
        tone: "danger",
        multiline: true,
        minLength: 3,
      });
      if (inputReason === null) return;
      reason = inputReason;
    } else {
      const confirmed = await confirmDialog({
        title: `Reactivar usuario @${u.username}`,
        message: "¿Deseas reactivar esta cuenta y restaurar su acceso normal en KONTENIDO?",
        confirmLabel: "Reactivar usuario",
        cancelLabel: "Cancelar",
        tone: "emerald",
      });
      if (!confirmed) return;
    }

    try {
      const res = await toggleUserSuspensionAction(u.id, reason);
      if (res?.error) {
        notify({ message: res.error, tone: "error" });
        return;
      }
      window.location.reload();
    } catch {
      notify({
        message: isSuspended
          ? "Error al reactivar la cuenta del usuario."
          : "Error al suspender la cuenta del usuario.",
        tone: "error",
      });
    }
  };

  const renderStatusBadge = (status: UserItem["status"]) => {
    if (status === "ACTIVE") {
      return (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-400 whitespace-nowrap">
          Activo
        </span>
      );
    }
    if (status === "PENDING") {
      return (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-400 whitespace-nowrap">
          Pendiente
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-500/20 text-red-400 whitespace-nowrap">
        Suspendido
      </span>
    );
  };

  const renderKycBadge = (kycStatus: UserItem["kycStatus"]) => {
    if (kycStatus === "APPROVED") {
      return (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 inline-flex items-center gap-1 w-fit whitespace-nowrap">
          <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" /> Verificada (≥ 18)
        </span>
      );
    }
    if (kycStatus === "PENDING") {
      return (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30 inline-flex items-center gap-1 w-fit animate-pulse whitespace-nowrap">
          <Clock className="w-3 h-3 text-amber-400 shrink-0" /> En Revisión
        </span>
      );
    }
    if (kycStatus === "REJECTED") {
      return (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-500/20 text-red-400 border border-red-500/30 inline-flex items-center gap-1 w-fit whitespace-nowrap">
          <AlertCircle className="w-3 h-3 text-red-400 shrink-0" /> Rechazada
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800/80 text-slate-400 border border-slate-700/60 inline-flex items-center gap-1 w-fit whitespace-nowrap">
        Sin Validar
      </span>
    );
  };

  return (
    <div className="space-y-4 w-full min-w-0">
      {/* Barra de Filtros y Configuración de Paginación */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative w-full sm:max-w-sm">
          <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Buscar por usuario, correo o nombre..."
            className="w-full bg-slate-900 border border-slate-800 rounded-xl py-2 pl-10 pr-4 text-xs text-white placeholder-slate-500 focus:border-rose-500 focus:outline-hidden"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 text-xs text-slate-400">
          <div className="flex items-center gap-2">
            <span>Mostrar:</span>
            <select
              value={pageSize}
              onChange={(e) => handlePageSizeChange(parseInt(e.target.value, 10))}
              className="bg-slate-900 border border-slate-800 rounded-xl py-1.5 px-3 text-xs text-white font-bold focus:border-rose-500 focus:outline-hidden"
            >
              <option value={20}>20 por pág</option>
              <option value={30}>30 por pág</option>
              <option value={50}>50 por pág</option>
              <option value={100}>100 por pág</option>
            </select>
          </div>
          <span className="text-[11px] text-slate-500">
            ({totalUsers} {totalUsers === 1 ? "usuario" : "usuarios"})
          </span>
        </div>
      </div>

      {/* Contenedor Principal (Tarjetas en móvil < md, Tabla en >= md) */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
        {/* Vista Móvil (< md): Tarjetas responsivas sin desborde horizontal */}
        <div className="md:hidden divide-y divide-slate-800/70">
          {paginatedUsers.length > 0 ? (
            paginatedUsers.map((u) => {
              const userVip = memberships.find((m) => m.id === u.vipMembershipId);
              const safeProfileHref = getSafeProfileHref(u.username);
              const countryMeta = getCountryMeta(u.country);

              return (
                <article key={u.id} className="p-4 space-y-3 min-w-0">
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="space-y-1 min-w-0">
                      <UserLevelBadge
                        level={u.level || 0}
                        username={u.username}
                        vipBadgeText={userVip?.badgeText}
                        vipBadgeColor={userVip?.badgeColor}
                      />
                      {u.profile?.displayName && u.profile.displayName !== u.username && (
                        <span className="text-[11px] text-slate-300 block truncate">
                          {u.profile.displayName}
                        </span>
                      )}
                      <p className="text-[11px] text-slate-400 font-mono break-all">
                        {u.email}
                      </p>
                      <span className="text-[10px] text-slate-500 block">
                        {countryMeta.flag} {countryMeta.name}
                        {u.gender ? ` • ${u.gender}` : ""}
                      </span>
                    </div>

                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-slate-300 border border-slate-700">
                        {u.role}
                      </span>
                      {renderStatusBadge(u.status)}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {renderKycBadge(u.kycStatus)}
                    {u.allowDownload === 1 ? (
                      <span className="text-emerald-400 inline-flex items-center gap-1 font-semibold text-[11px] bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
                        <Check className="w-3 h-3" /> Descarga VIP
                      </span>
                    ) : (
                      <span className="text-slate-500 text-[11px] bg-slate-950 border border-slate-800 px-2 py-0.5 rounded-full">
                        Descarga Prohibida
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
                    <div className="flex flex-wrap items-center gap-2">
                      {safeProfileHref && (
                        <Link
                          href={safeProfileHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 text-[11px] font-semibold transition inline-flex items-center gap-1"
                        >
                          <span>Perfil</span>
                          <ExternalLink className="w-3 h-3 opacity-70" />
                        </Link>
                      )}

                      {u.role === "CREATOR" && (
                        <button
                          type="button"
                          onClick={() => setContentModalUser(u)}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/40 text-[11px] font-bold transition inline-flex items-center gap-1 cursor-pointer"
                        >
                          <ImageIcon className="w-3 h-3" />
                          <span>Contenidos ({u.posts?.length || 0})</span>
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 ml-auto">
                      <button
                        type="button"
                        onClick={() => openEditModal(u)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-[11px] font-semibold transition inline-flex items-center gap-1 cursor-pointer"
                        title="Editar usuario y validar KYC"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                        <span>Editar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleSuspension(u)}
                        className={`p-1.5 rounded-lg border transition cursor-pointer ${
                          u.status === "SUSPENDED"
                            ? "text-emerald-400 border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20"
                            : "text-red-400 border-red-500/30 bg-red-500/10 hover:bg-red-500/20"
                        }`}
                        aria-label={u.status === "SUSPENDED" ? "Reactivar cuenta" : "Suspender usuario"}
                        title={u.status === "SUSPENDED" ? "Reactivar cuenta" : "Suspender usuario"}
                      >
                        <ShieldAlert className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })
          ) : (
            <div className="py-12 px-4 text-center text-slate-500 text-xs">
              No se encontraron usuarios que coincidan con la búsqueda.
            </div>
          )}
        </div>

        {/* Vista Tablet/Desktop (>= md): Tabla completa */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-950 text-slate-400 uppercase tracking-wider text-[10px] border-b border-slate-800">
              <tr>
                <th className="py-3.5 px-4">Usuario & Nivel</th>
                <th className="py-3.5 px-4">Correo</th>
                <th className="py-3.5 px-4">Rol</th>
                <th className="py-3.5 px-4">Estado</th>
                <th className="py-3.5 px-4">Validación KYC</th>
                <th className="py-3.5 px-4">Descarga VIP</th>
                <th className="py-3.5 px-4">Perfil & Contenido</th>
                <th className="py-3.5 px-4 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {paginatedUsers.length > 0 ? (
                paginatedUsers.map((u) => {
                  const userVip = memberships.find((m) => m.id === u.vipMembershipId);
                  const safeProfileHref = getSafeProfileHref(u.username);
                  return (
                    <tr key={u.id} className="hover:bg-slate-800/30 transition">
                      <td className="py-3.5 px-4">
                        <div className="space-y-0.5">
                          <UserLevelBadge
                            level={u.level || 0}
                            username={u.username}
                            vipBadgeText={userVip?.badgeText}
                            vipBadgeColor={userVip?.badgeColor}
                          />
                          {u.profile?.displayName && u.profile.displayName !== u.username && (
                            <span className="text-[10px] text-slate-400 block pl-1">
                              {u.profile.displayName}
                            </span>
                          )}
                          <span className="text-[10px] text-slate-500 block pl-1">
                            {getCountryMeta(u.country).flag} {getCountryMeta(u.country).name}
                            {u.gender ? ` • ${u.gender}` : ""}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-slate-300 font-mono text-[11px] break-all max-w-[200px]">
                        {u.email}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-slate-300 border border-slate-700 whitespace-nowrap">
                          {u.role}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">{renderStatusBadge(u.status)}</td>
                      <td className="py-3.5 px-4">{renderKycBadge(u.kycStatus)}</td>
                      <td className="py-3.5 px-4">
                        {u.allowDownload === 1 ? (
                          <span className="text-emerald-400 flex items-center gap-1 font-semibold text-[11px] whitespace-nowrap">
                            <Check className="w-3.5 h-3.5" /> Autorizada
                          </span>
                        ) : (
                          <span className="text-slate-500 text-[11px] whitespace-nowrap">Prohibida</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2 flex-wrap">
                          {safeProfileHref && (
                            <Link
                              href={safeProfileHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 text-[11px] font-semibold transition flex items-center gap-1 whitespace-nowrap"
                              title="Abrir perfil público"
                            >
                              <span>Perfil</span>
                              <ExternalLink className="w-3 h-3 opacity-70" />
                            </Link>
                          )}

                          {u.role === "CREATOR" ? (
                            <button
                              type="button"
                              onClick={() => setContentModalUser(u)}
                              className="px-2.5 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/40 text-[11px] font-bold transition flex items-center gap-1 whitespace-nowrap cursor-pointer"
                              title={`Ver contenidos subidos (${u.posts?.length || 0})`}
                            >
                              <ImageIcon className="w-3 h-3" />
                              <span>Contenidos ({u.posts?.length || 0})</span>
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-600 italic whitespace-nowrap">
                              No es Creadora
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(u)}
                            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition cursor-pointer"
                            aria-label="Editar usuario y validar KYC"
                            title="Editar usuario y validar KYC"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleSuspension(u)}
                            className={`p-1.5 rounded-lg transition cursor-pointer ${
                              u.status === "SUSPENDED"
                                ? "text-emerald-400 hover:bg-emerald-500/20"
                                : "text-red-400 hover:bg-red-500/20"
                            }`}
                            aria-label={u.status === "SUSPENDED" ? "Reactivar cuenta" : "Suspender usuario"}
                            title={u.status === "SUSPENDED" ? "Reactivar cuenta" : "Suspender usuario"}
                          >
                            <ShieldAlert className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-500 text-xs">
                    No se encontraron usuarios que coincidan con la búsqueda.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Paginador Inferior */}
        {totalUsers > 0 && (
          <div className="p-4 bg-slate-950/70 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
            <span className="text-slate-400 text-center sm:text-left">
              Mostrando del <strong className="text-white">{startIndex + 1}</strong> al{" "}
              <strong className="text-white">{endIndex}</strong> de{" "}
              <strong className="text-white">{totalUsers}</strong> usuarios
            </span>

            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <button
                type="button"
                disabled={safeCurrentPage === 1}
                onClick={() => setCurrentPage(1)}
                className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-30 disabled:pointer-events-none transition"
                aria-label="Primera página"
                title="Primera página"
              >
                <ChevronsLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={safeCurrentPage === 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-30 disabled:pointer-events-none transition"
                aria-label="Página anterior"
                title="Página anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <span className="px-3 py-1 font-bold text-white bg-slate-900 border border-slate-800 rounded-lg">
                Pág {safeCurrentPage} de {totalPages}
              </span>

              <button
                type="button"
                disabled={safeCurrentPage === totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-30 disabled:pointer-events-none transition"
                aria-label="Página siguiente"
                title="Página siguiente"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={safeCurrentPage === totalPages}
                onClick={() => setCurrentPage(totalPages)}
                className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-30 disabled:pointer-events-none transition"
                aria-label="Última página"
                title="Última página"
              >
                <ChevronsRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal de edición completa de usuario (responsivo y accesible) */}
      {editingUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-xs overflow-y-auto"
          onClick={() => {
            if (!loading) setEditingUser(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-user-modal-title"
            className="max-w-lg w-full bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-2xl relative max-h-[90vh] overflow-y-auto custom-scrollbar"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              disabled={loading}
              onClick={() => setEditingUser(null)}
              aria-label="Cerrar edición de usuario"
              className="absolute top-4 right-4 text-slate-400 hover:text-white p-1.5 rounded-xl hover:bg-slate-800 transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <h3 id="edit-user-modal-title" className="text-base sm:text-lg font-bold text-white mb-4 pr-8 break-words">
              Editar Usuario: @{editingUser.username}
            </h3>

            <form onSubmit={handleEditSubmit} className="space-y-4">
              <input type="hidden" name="userId" value={editingUser.id} />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Rol</label>
                  <select
                    name="role"
                    defaultValue={editingUser.role}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-xs text-white"
                  >
                    <option value="CONSUMER">CONSUMER</option>
                    <option value="CREATOR">CREATOR</option>
                    <option value="AGENCY">AGENCY</option>
                    <option value="SUPER_ADMIN">SUPER_ADMIN</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Estado</label>
                  <select
                    name="status"
                    defaultValue={editingUser.status}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-xs text-white"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="PENDING">PENDING</option>
                    <option value="SUSPENDED">SUSPENDED</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">País</label>
                  <select
                    name="country"
                    defaultValue={editingUser.country || "VE"}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-xs text-white"
                  >
                    {COUNTRIES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.flag} {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Género</label>
                  <select
                    name="gender"
                    defaultValue={normalizeGenderValue(editingUser.gender) || ""}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-xs text-white"
                  >
                    <option value="">Sin especificar</option>
                    {USER_GENDERS.map((g) => (
                      <option key={g.value} value={g.value}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Nivel de Inversor (0 a 100)
                  </label>
                  <input
                    name="level"
                    type="number"
                    min="0"
                    max="100"
                    defaultValue={editingUser.level}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-xs text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Membresía VIP Asignada
                  </label>
                  <select
                    name="vipMembershipId"
                    defaultValue={editingUser.vipMembershipId || ""}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-xs text-white"
                  >
                    <option value="">Ninguna</option>
                    {memberships.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.badgeText})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Sección: Validación Directa de Identidad y Mayoría de Edad (KYC) */}
              <div className="p-3.5 sm:p-4 bg-slate-950 border border-slate-800 rounded-2xl space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-white block">
                        Validación de Identidad y Mayoría de Edad
                      </span>
                      <span className="text-[10px] text-slate-400 block">
                        Validación directa con privilegios de SUPER_ADMIN
                      </span>
                    </div>
                  </div>
                  {selectedKycStatus === "APPROVED" && (
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center gap-1 shrink-0">
                      <Check className="w-3 h-3" /> Aprobada (≥ 18)
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Estado KYC
                    </label>
                    <select
                      name="kycStatus"
                      value={selectedKycStatus}
                      onChange={(e) => setSelectedKycStatus(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl py-2 px-3 text-xs text-white focus:border-rose-500 focus:outline-hidden"
                    >
                      <option value="APPROVED">APPROVED (Validada y Mayor de Edad)</option>
                      <option value="PENDING">PENDING (En Revisión)</option>
                      <option value="REJECTED">REJECTED (Rechazada)</option>
                      <option value="NONE">NONE (Sin Validar)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Fecha de Nacimiento (Mayoría de Edad)
                    </label>
                    <input
                      name="birthDate"
                      type="date"
                      value={selectedBirthDate}
                      onChange={(e) => setSelectedBirthDate(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl py-2 px-3 text-xs text-white focus:border-rose-500 focus:outline-hidden"
                    />
                  </div>
                </div>

                {selectedKycStatus !== "APPROVED" ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedKycStatus("APPROVED");
                    }}
                    className="w-full py-2 px-3 bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-sm text-center cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Validar y Aprobar Mayoría de Edad de Forma Directa</span>
                  </button>
                ) : (
                  <div className="p-2.5 bg-emerald-950/40 border border-emerald-500/30 rounded-xl text-[11px] text-emerald-300 flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Esta usuaria quedará registrada con Identidad y Mayoría de Edad confirmadas al guardar.</span>
                  </div>
                )}
              </div>

              <div className="p-3 bg-slate-950 border border-slate-800 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold text-white block">Permiso de Descarga VIP</span>
                  <span className="text-[11px] text-slate-500">
                    Habilita la descarga nativa de medios a este usuario.
                  </span>
                </div>
                <select
                  name="allowDownload"
                  defaultValue={editingUser.allowDownload.toString()}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white w-full sm:w-auto"
                >
                  <option value="0">Prohibida</option>
                  <option value="1">Autorizada</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Motivo de suspensión (si aplica)
                </label>
                <input
                  name="suspensionReason"
                  type="text"
                  defaultValue={editingUser.suspensionReason || ""}
                  placeholder="ej: Intento de descarga no autorizada detectado"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-xs text-white"
                />
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => setEditingUser(null)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="px-5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold shadow-md shadow-rose-600/30 cursor-pointer disabled:opacity-50"
                >
                  {loading ? "Guardando..." : "Guardar Cambios"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal para visualizar los contenidos y publicaciones de la creadora */}
      {contentModalUser && (
        <CreatorContentModal
          username={contentModalUser.username}
          displayName={contentModalUser.profile?.displayName}
          posts={contentModalUser.posts || []}
          onClose={() => setContentModalUser(null)}
        />
      )}
    </div>
  );
}
