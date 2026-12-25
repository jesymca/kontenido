"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import {
  AlertOctagon,
  Bookmark,
  Building2,
  ChevronRight,
  Coins,
  Compass,
  ExternalLink,
  FileCheck,
  Flame,
  Heart,
  ImageIcon,
  LogIn,
  LogOut,
  Menu,
  MessageCircle,
  MessageCircleHeart,
  PlusCircle,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  User,
  UserPlus,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  buildDrawerNavigationSections,
  type DrawerIconKey,
  type DrawerLinkItem,
} from "@/lib/navigationCatalog";
import { sanitizeNavHref, sanitizeUsernameSlug } from "@/lib/urlSafety";
import type { SubscribedCreatorItem } from "./ConsumerPanelNav";

export const NAV_DRAWER_ID = "kontenido-nav-drawer";

interface NavDrawerContextValue {
  isOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}

const NavDrawerContext = createContext<NavDrawerContextValue | null>(null);

export function NavDrawerProvider({ children }: { children: React.ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const pathname = usePathname();

  const openDrawer = useCallback(() => setIsOpen(true), []);
  const closeDrawer = useCallback(() => setIsOpen(false), []);
  const toggleDrawer = useCallback(() => setIsOpen((prev) => !prev), []);

  useEffect(() => {
    setIsOpen(false);
  }, [pathname]);

  return (
    <NavDrawerContext.Provider
      value={{ isOpen, openDrawer, closeDrawer, toggleDrawer, triggerRef }}
    >
      {children}
    </NavDrawerContext.Provider>
  );
}

export function NavDrawerTrigger() {
  const ctx = useContext(NavDrawerContext);
  if (!ctx) return null;

  const { isOpen, toggleDrawer, triggerRef } = ctx;

  return (
    <button
      ref={triggerRef}
      type="button"
      onClick={toggleDrawer}
      aria-expanded={isOpen}
      aria-controls={NAV_DRAWER_ID}
      aria-label={isOpen ? "Cerrar menú de navegación" : "Abrir menú de navegación"}
      className={cn(
        "inline-flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 rounded-xl border transition shrink-0 cursor-pointer",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950",
        isOpen
          ? "bg-rose-600 border-rose-500 text-white shadow-md shadow-rose-600/30"
          : "bg-slate-900/90 border-slate-800 text-slate-200 hover:text-white hover:border-rose-500/50 hover:bg-slate-800"
      )}
    >
      <Menu className="w-5 h-5" aria-hidden="true" />
    </button>
  );
}

function renderDrawerIcon(key: DrawerIconKey, className: string) {
  switch (key) {
    case "compass":
      return <Compass className={className} aria-hidden="true" />;
    case "flame":
      return <Flame className={className} aria-hidden="true" />;
    case "heart_chat":
      return <MessageCircleHeart className={className} aria-hidden="true" />;
    case "user":
      return <User className={className} aria-hidden="true" />;
    case "sparkles":
      return <Sparkles className={className} aria-hidden="true" />;
    case "plus":
      return <PlusCircle className={className} aria-hidden="true" />;
    case "settings":
      return <Settings className={className} aria-hidden="true" />;
    case "coins":
      return <Coins className={className} aria-hidden="true" />;
    case "users":
      return <Users className={className} aria-hidden="true" />;
    case "message":
      return <MessageCircle className={className} aria-hidden="true" />;
    case "shield_check":
      return <ShieldCheck className={className} aria-hidden="true" />;
    case "file_check":
      return <FileCheck className={className} aria-hidden="true" />;
    case "wallet":
      return <Wallet className={className} aria-hidden="true" />;
    case "heart":
      return <Heart className={className} aria-hidden="true" />;
    case "bookmark":
      return <Bookmark className={className} aria-hidden="true" />;
    case "shield":
      return <Shield className={className} aria-hidden="true" />;
    case "building":
      return <Building2 className={className} aria-hidden="true" />;
    case "login":
      return <LogIn className={className} aria-hidden="true" />;
    case "user_plus":
      return <UserPlus className={className} aria-hidden="true" />;
    case "alert":
      return <AlertOctagon className={className} aria-hidden="true" />;
    case "image":
      return <ImageIcon className={className} aria-hidden="true" />;
  }
}

function getBadgeStyle(tone?: DrawerLinkItem["badgeTone"]): string {
  switch (tone) {
    case "emerald":
      return "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30";
    case "amber":
      return "bg-amber-500/20 text-amber-300 border border-amber-500/30";
    case "sky":
      return "bg-sky-500/20 text-sky-300 border border-sky-500/30";
    case "red":
      return "bg-red-500/20 text-red-300 border border-red-500/30";
    case "indigo":
      return "bg-indigo-500/20 text-indigo-300 border border-indigo-500/30";
    case "rose":
    default:
      return "bg-rose-600 text-white";
  }
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    "a[href]",
    "button:not([disabled])",
    "input:not([disabled])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    '[tabindex]:not([tabindex="-1"])',
  ].join(",");

  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) =>
      !el.hasAttribute("disabled") &&
      el.getAttribute("aria-hidden") !== "true" &&
      el.tabIndex !== -1
  );
}

export interface NavigationDrawerProps {
  user: {
    username: string;
    role?: string;
    level: number;
    balanceKoin: number;
    kycStatus?: "NONE" | "PENDING" | "APPROVED" | "REJECTED";
    vipBadgeText?: string | null;
  } | null;
  subscriptions: SubscribedCreatorItem[];
  koincidenCount: number;
  isVenezuela: boolean;
  signOutAction: () => Promise<void>;
}

/**
 * Cajón de navegación lateral izquierdo accesible y endurecido contra XSS/Tabnabbing.
 * - Oculto off-screen con `-translate-x-full` + `inert` + `aria-hidden`
 * - Cierre completo por botón, backdrop, tecla `Escape` y selección de enlace
 * - Gestión y trampa de foco por teclado (`Tab` / `Shift+Tab`)
 */
export default function NavigationDrawer({
  user,
  subscriptions,
  koincidenCount,
  isVenezuela,
  signOutAction,
}: NavigationDrawerProps) {
  const ctx = useContext(NavDrawerContext);
  const pathname = usePathname();
  const drawerRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  const isOpen = ctx?.isOpen ?? false;
  const closeDrawer = ctx?.closeDrawer ?? (() => {});
  const triggerRef = ctx?.triggerRef;

  // Sincronizar atributo `inert` en el DOM para impedir tabulación a enlaces ocultos
  useEffect(() => {
    const el = drawerRef.current;
    if (!el) return;
    el.inert = !isOpen;
  }, [isOpen]);

  // Gestión de foco al abrir/cerrar y bloqueo de scroll del cuerpo
  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";

      const rafId = window.requestAnimationFrame(() => {
        if (closeButtonRef.current) {
          closeButtonRef.current.focus();
        } else if (drawerRef.current) {
          const focusables = getFocusableElements(drawerRef.current);
          focusables[0]?.focus();
        }
      });

      return () => {
        window.cancelAnimationFrame(rafId);
        document.body.style.overflow = previousOverflow;
      };
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const rafId = window.requestAnimationFrame(() => {
        triggerRef?.current?.focus();
      });
      return () => window.cancelAnimationFrame(rafId);
    }
  }, [isOpen, triggerRef]);

  // Cierre por Escape y trampa de foco (Tab / Shift+Tab) mientras el cajón está abierto
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeDrawer();
        return;
      }

      if (e.key === "Tab" && drawerRef.current) {
        const focusables = getFocusableElements(drawerRef.current);
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === first || !drawerRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !drawerRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, closeDrawer]);

  const sections = buildDrawerNavigationSections({
    isAuthenticated: Boolean(user),
    role: user?.role,
    username: user?.username,
    kycStatus: user?.kycStatus,
    isVenezuela,
    koincidenCount,
    subscriptionsCount: subscriptions.length,
  });

  const walletHref =
    sanitizeNavHref(user?.role === "CREATOR" ? "/panel/pagos" : "/cuenta") || "/cuenta";

  const safeSubscribedLinks = subscriptions
    .slice(0, 8)
    .map((sub) => {
      const slug = sanitizeUsernameSlug(sub.username);
      const href = slug ? sanitizeNavHref(`/${slug}`) : null;
      if (!slug || !href) return null;
      return {
        creatorId: sub.creatorId,
        username: slug,
        displayName: (sub.displayName || slug).slice(0, 40),
        href,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  return (
    <>
      {/* Backdrop semitransparente */}
      <div
        aria-hidden="true"
        onClick={closeDrawer}
        className={cn(
          "fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm transition-opacity duration-300",
          isOpen ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        )}
      />

      {/* Panel off-canvas izquierdo */}
      <aside
        ref={drawerRef}
        id={NAV_DRAWER_ID}
        role="dialog"
        aria-modal={isOpen ? "true" : undefined}
        aria-label="Menú de navegación principal"
        aria-hidden={!isOpen}
        inert={!isOpen}
        className={cn(
          "fixed inset-y-0 left-0 z-[60] w-[85vw] max-w-[320px] sm:w-80",
          "bg-slate-950 border-r border-slate-800 shadow-2xl shadow-black/80",
          "flex flex-col transition-transform duration-300 ease-out",
          isOpen ? "translate-x-0 pointer-events-auto" : "-translate-x-full pointer-events-none"
        )}
      >
        {/* Cabecera del Cajón */}
        <div className="flex items-center justify-between gap-3 px-4 py-3.5 border-b border-slate-800/90 bg-slate-950 shrink-0">
          <Link
            href="/"
            onClick={closeDrawer}
            className="flex items-center gap-2 min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 rounded-lg"
          >
            <Image
              src="/img/favicon.svg"
              alt="KONTENIDO"
              width={28}
              height={28}
              className="w-7 h-7 rounded-lg shrink-0"
            />
            <span className="text-sm font-black tracking-tight text-white truncate">
              KONTENIDO
            </span>
          </Link>

          <button
            ref={closeButtonRef}
            type="button"
            onClick={closeDrawer}
            aria-label="Cerrar menú de navegación"
            className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 hover:text-white hover:border-rose-500/50 hover:bg-slate-800 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Resumen de usuario autenticado */}
        {user && (
          <div className="px-4 py-3 border-b border-slate-800/80 bg-slate-900/60 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-black text-white truncate">
                  @{user.username}
                </p>
                <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-bold text-slate-200">
                    Lv.{user.level}
                  </span>
                  {user.role && (
                    <span className="px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-[10px] font-bold text-rose-300 uppercase">
                      {user.role === "SUPER_ADMIN"
                        ? "Admin"
                        : user.role === "CREATOR"
                        ? "Creadora"
                        : user.role === "AGENCY"
                        ? "Agencia"
                        : "Consumidor"}
                    </span>
                  )}
                  {user.vipBadgeText && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/30 text-[10px] font-black text-amber-300 uppercase">
                      {user.vipBadgeText}
                    </span>
                  )}
                </div>
              </div>

              <Link
                href={walletHref}
                onClick={closeDrawer}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 hover:bg-amber-500/20 transition text-xs font-bold shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                <Coins className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{user.balanceKoin.toFixed(2)} KOIN</span>
              </Link>
            </div>
          </div>
        )}

        {/* Lista de enlaces */}
        <nav
          aria-label="Navegación del cajón"
          className="flex-1 overflow-y-auto px-3 py-4 space-y-5 custom-scrollbar"
        >
          {sections.map((section) => (
            <div key={section.id} className="space-y-1.5">
              <p className="px-3 text-[10px] font-black uppercase tracking-wider text-slate-500">
                {section.title}
              </p>
              <ul className="space-y-1">
                {section.items.map((item) => {
                  const isActive = item.exact
                    ? pathname === item.href
                    : pathname.startsWith(item.href);

                  const linkClassName = cn(
                    "flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-xs font-semibold transition",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500",
                    isActive
                      ? "bg-rose-600 text-white shadow-md shadow-rose-600/25 font-bold"
                      : item.highlight
                      ? "bg-rose-600/15 text-rose-300 border border-rose-500/30 hover:bg-rose-600 hover:text-white"
                      : "text-slate-300 hover:text-white hover:bg-slate-900"
                  );

                  const innerContent = (
                    <>
                      <span className="flex items-center gap-2.5 min-w-0">
                        {renderDrawerIcon(item.icon, "w-4 h-4 shrink-0")}
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        {item.badge && (
                          <span
                            className={cn(
                              "px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none",
                              getBadgeStyle(item.badgeTone)
                            )}
                          >
                            {item.badge}
                          </span>
                        )}
                        {item.external ? (
                          <ExternalLink className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 opacity-50" aria-hidden="true" />
                        )}
                      </span>
                    </>
                  );

                  return (
                    <li key={item.id}>
                      {item.external ? (
                        <a
                          href={item.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={closeDrawer}
                          className={linkClassName}
                        >
                          {innerContent}
                        </a>
                      ) : (
                        <Link
                          href={item.href}
                          onClick={closeDrawer}
                          aria-current={isActive ? "page" : undefined}
                          className={linkClassName}
                        >
                          {innerContent}
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

          {/* Perfiles suscritos rápidos (Consumidor) */}
          {user?.role === "CONSUMER" && safeSubscribedLinks.length > 0 && (
            <div className="space-y-1.5">
              <p className="px-3 text-[10px] font-black uppercase tracking-wider text-amber-400/90">
                Tus Creadoras Suscritas
              </p>
              <ul className="space-y-1">
                {safeSubscribedLinks.map((sub) => {
                  const isActive = pathname === sub.href;
                  return (
                    <li key={sub.creatorId}>
                      <Link
                        href={sub.href}
                        onClick={closeDrawer}
                        aria-current={isActive ? "page" : undefined}
                        className={cn(
                          "flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-semibold transition",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400",
                          isActive
                            ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                            : "text-slate-300 hover:text-white hover:bg-slate-900"
                        )}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="w-5 h-5 rounded-full bg-gradient-to-tr from-rose-500 to-amber-500 text-[10px] font-black text-white flex items-center justify-center uppercase shrink-0">
                            {sub.displayName.charAt(0)}
                          </span>
                          <span className="truncate">{sub.displayName}</span>
                        </span>
                        <ChevronRight className="w-3.5 h-3.5 opacity-50 shrink-0" aria-hidden="true" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </nav>

        {/* Pie del cajón: Cerrar Sesión */}
        {user && (
          <div className="p-3 border-t border-slate-800/90 bg-slate-950 shrink-0">
            <form action={signOutAction}>
              <button
                type="submit"
                onClick={closeDrawer}
                className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-slate-900 hover:bg-red-950/60 border border-slate-800 hover:border-red-500/40 text-slate-300 hover:text-red-300 text-xs font-bold transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
                <span>Cerrar Sesión</span>
              </button>
            </form>
          </div>
        )}
      </aside>
    </>
  );
}
