"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Shield,
  Users,
  Award,
  Star,
  Coins,
  FileCheck,
  ImageIcon,
  DollarSign,
  AlertOctagon,
  Settings,
  ChevronRight,
  ChevronDown,
  Percent,
  Flame,
  Loader2,
  Mail,
  Building2,
  Menu,
} from "lucide-react";
import { sanitizeNavHref } from "@/lib/urlSafety";

const NAV_LINKS = [
  { href: "/admin", label: "Resumen Global", icon: Shield, exact: true },
  { href: "/admin/usuarios", label: "Usuarios y Roles", icon: Users },
  { href: "/agencia", label: "Panel de Agencias", icon: Building2 },
  { href: "/admin/komestible", label: "KOMESTIBLE & KOINCIDEN", icon: Flame },
  { href: "/admin/comisiones", label: "Comisiones de Creadoras", icon: Percent },
  { href: "/admin/niveles", label: "Niveles (0 a 100)", icon: Award },
  { href: "/admin/membresias", label: "Membresías VIP", icon: Star },
  { href: "/admin/recargas", label: "Validar Recargas USDT", icon: Coins },
  { href: "/admin/contenido", label: "Moderación de Contenido", icon: ImageIcon },
  { href: "/admin/kyc", label: "Validación KYC Cédula", icon: FileCheck },
  { href: "/admin/payouts", label: "Cortes Semanales", icon: DollarSign },
  { href: "/admin/infracciones", label: "Infracciones Anti-Descarga", icon: AlertOctagon },
  { href: "/admin/correos", label: "Sistema de Correos", icon: Mail },
  { href: "/admin/settings", label: "Configuración General", icon: Settings },
];

export default function AdminSidebarNav() {
  const pathname = usePathname();
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    setPendingHref(null);
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  const activeItem =
    NAV_LINKS.find((item) =>
      item.exact ? pathname === item.href : pathname.startsWith(item.href)
    ) || NAV_LINKS[0];

  const renderLinks = (onSelect?: () => void) => (
    <nav className="space-y-1" aria-label="Menú de administración">
      {NAV_LINKS.map((item) => {
        const safeHref = sanitizeNavHref(item.href);
        if (!safeHref) return null;

        const Icon = item.icon;
        const isCurrent = item.exact
          ? pathname === safeHref
          : pathname.startsWith(safeHref);
        const isPending = pendingHref === safeHref && !isCurrent;
        const isHighlighted = pendingHref ? pendingHref === safeHref : isCurrent;

        return (
          <Link
            key={safeHref}
            href={safeHref}
            prefetch={true}
            aria-current={isCurrent ? "page" : undefined}
            onClick={() => {
              if (!isCurrent) setPendingHref(safeHref);
              onSelect?.();
            }}
            className={`flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-xs font-semibold transition group min-w-0 ${
              isHighlighted
                ? "bg-rose-600/20 text-white border border-rose-500/40 font-bold"
                : "text-slate-300 hover:text-white hover:bg-slate-900 border border-transparent"
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Icon
                className={`w-4 h-4 shrink-0 transition ${
                  isHighlighted ? "text-rose-400" : "text-slate-400 group-hover:text-rose-400"
                }`}
              />
              <span className="truncate">{item.label}</span>
            </div>
            {isPending ? (
              <Loader2 className="w-3.5 h-3.5 text-rose-400 animate-spin shrink-0" />
            ) : (
              <ChevronRight
                className={`w-3.5 h-3.5 shrink-0 transition ${
                  isHighlighted
                    ? "text-rose-400 translate-x-0.5"
                    : "text-slate-600 group-hover:translate-x-0.5"
                }`}
              />
            )}
          </Link>
        );
      })}
    </nav>
  );

  return (
    <>
      {/* Selector colapsable en móvil (< md) para mostrar contenido inmediatamente */}
      <div className="md:hidden">
        <button
          type="button"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-expanded={mobileOpen}
          aria-controls="admin-mobile-sidebar-nav"
          className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl bg-slate-900 border border-slate-800 text-xs font-bold text-white hover:border-rose-500/40 transition cursor-pointer"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Menu className="w-4 h-4 text-rose-400 shrink-0" />
            <span className="truncate">Secciones Admin: {activeItem.label}</span>
          </span>
          <ChevronDown
            className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
              mobileOpen ? "rotate-180" : ""
            }`}
          />
        </button>

        {mobileOpen && (
          <div
            id="admin-mobile-sidebar-nav"
            className="mt-2 p-2 rounded-2xl bg-slate-950 border border-slate-800 shadow-xl max-h-[60vh] overflow-y-auto custom-scrollbar"
          >
            {renderLinks(() => setMobileOpen(false))}
          </div>
        )}
      </div>

      {/* Barra lateral fija en tablet/desktop (>= md) */}
      <div className="hidden md:block">{renderLinks()}</div>
    </>
  );
}
