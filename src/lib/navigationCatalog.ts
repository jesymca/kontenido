import { isExternalHttpsHref, sanitizeNavHref, sanitizeUsernameSlug } from "./urlSafety";

export type DrawerIconKey =
  | "compass"
  | "flame"
  | "heart_chat"
  | "user"
  | "sparkles"
  | "plus"
  | "settings"
  | "coins"
  | "users"
  | "message"
  | "shield_check"
  | "file_check"
  | "wallet"
  | "heart"
  | "bookmark"
  | "shield"
  | "building"
  | "login"
  | "user_plus"
  | "alert"
  | "image";

export interface DrawerLinkItem {
  id: string;
  label: string;
  href: string;
  icon: DrawerIconKey;
  exact?: boolean;
  highlight?: boolean;
  badge?: string;
  badgeTone?: "rose" | "emerald" | "amber" | "sky" | "red" | "indigo";
  external?: boolean;
}

export interface DrawerSection {
  id: string;
  title: string;
  items: DrawerLinkItem[];
}

export interface DrawerNavInput {
  isAuthenticated: boolean;
  role?: string | null;
  username?: string | null;
  kycStatus?: "NONE" | "PENDING" | "APPROVED" | "REJECTED" | string | null;
  isVenezuela?: boolean;
  koincidenCount?: number;
  subscriptionsCount?: number;
}

/**
 * Normaliza y valida un ítem de navegación antes de renderizarlo en el cajón.
 * Descarta automáticamente cualquier enlace que no cumpla `sanitizeNavHref`.
 */
export function createSafeDrawerLink(
  item: Omit<DrawerLinkItem, "external">
): DrawerLinkItem | null {
  const safeHref = sanitizeNavHref(item.href);
  if (!safeHref) return null;

  return {
    ...item,
    label: String(item.label).trim(),
    href: safeHref,
    external: isExternalHttpsHref(safeHref),
  };
}

function compactSafeLinks(
  candidates: Array<Omit<DrawerLinkItem, "external"> | null | false | undefined>
): DrawerLinkItem[] {
  const result: DrawerLinkItem[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const safe = createSafeDrawerLink(candidate);
    if (safe) result.push(safe);
  }
  return result;
}

/**
 * Construye las secciones de navegación del Navigation Drawer según sesión y rol.
 * Todas las rutas pasan por validación estricta anti-XSS / anti-open-redirect.
 */
export function buildDrawerNavigationSections(input: DrawerNavInput): DrawerSection[] {
  const {
    isAuthenticated,
    role,
    username,
    kycStatus = "NONE",
    isVenezuela = true,
    koincidenCount = 0,
    subscriptionsCount = 0,
  } = input;

  const safeUsername = sanitizeUsernameSlug(username);
  const sections: DrawerSection[] = [];

  // 1. Exploración pública y comunidad
  const exploreItems = compactSafeLinks([
    {
      id: "home",
      label: "Explorar Creadoras",
      href: "/",
      icon: "compass",
      exact: true,
    },
    {
      id: "komestible",
      label: "KOMESTIBLE (Gratis)",
      href: "/komestible",
      icon: "flame",
      highlight: true,
    },
    isAuthenticated
      ? {
          id: "koinciden",
          label: "KOINCIDEN",
          href: "/koinciden",
          icon: "heart_chat",
          badge: koincidenCount > 0 ? String(koincidenCount) : undefined,
          badgeTone: "rose",
        }
      : null,
    isAuthenticated && safeUsername
      ? {
          id: "public-profile",
          label: "Mi Perfil Público",
          href: `/${safeUsername}`,
          icon: "user",
          exact: true,
        }
      : null,
  ]);

  if (exploreItems.length > 0) {
    sections.push({
      id: "explore",
      title: "Explorar",
      items: exploreItems,
    });
  }

  // 2. Visitantes sin sesión
  if (!isAuthenticated) {
    const authItems = compactSafeLinks([
      {
        id: "login",
        label: "Iniciar Sesión",
        href: "/login",
        icon: "login",
        exact: true,
      },
      {
        id: "register",
        label: "Crear Cuenta",
        href: "/registro",
        icon: "user_plus",
        highlight: true,
        exact: true,
      },
      {
        id: "register-creator",
        label: "Soy Creador / Creadora",
        href: "/registro?rol=creador",
        icon: "sparkles",
        exact: true,
      },
      {
        id: "register-agency",
        label: "Soy una Agencia",
        href: "/registro?rol=agencia",
        icon: "building",
        exact: true,
      },
    ]);

    sections.push({
      id: "account-guest",
      title: "Acceso a KONTENIDO",
      items: authItems,
    });
    return sections;
  }

  // 3. Sección principal según rol autenticado
  if (role === "CREATOR") {
    const kycBadge =
      kycStatus === "APPROVED"
        ? "Verificada"
        : kycStatus === "PENDING"
        ? "En Revisión"
        : "Pendiente";
    const kycTone = kycStatus === "APPROVED" ? "emerald" : "amber";

    sections.push({
      id: "creator-studio",
      title: "Estudio de Creadora",
      items: compactSafeLinks([
        {
          id: "panel",
          label: "Mi Estudio",
          href: "/panel",
          icon: "sparkles",
          exact: true,
        },
        {
          id: "panel-new",
          label: "Subir Contenido",
          href: "/panel/nuevo",
          icon: "plus",
          highlight: true,
        },
        {
          id: "panel-profile",
          label: "Perfil y Portada",
          href: "/panel/perfil",
          icon: "settings",
        },
        {
          id: "panel-payouts",
          label: isVenezuela ? "Retiros (Bs. / USDT)" : "Retiros (USDT)",
          href: "/panel/pagos",
          icon: "coins",
        },
        {
          id: "panel-subs",
          label: "Membresías de Clientes",
          href: "/panel/suscripciones",
          icon: "users",
        },
        {
          id: "panel-messages",
          label: "Mensajería",
          href: "/panel/mensajes",
          icon: "message",
        },
        {
          id: "panel-kyc",
          label: "Verificación (KYC)",
          href: "/panel/kyc",
          icon: "shield_check",
          badge: kycBadge,
          badgeTone: kycTone,
        },
        {
          id: "panel-contract",
          label: "Contrato Legal",
          href: "/panel/contrato",
          icon: "file_check",
        },
      ]),
    });

    sections.push({
      id: "creator-fan-mode",
      title: "Modo Fan y Billetera",
      items: compactSafeLinks([
        {
          id: "cuenta",
          label: "Billetera y VIP",
          href: "/cuenta",
          icon: "wallet",
          exact: true,
        },
        {
          id: "cuenta-subs",
          label: "Mis Suscripciones",
          href: "/cuenta/suscripciones",
          icon: "heart",
        },
        {
          id: "cuenta-favs",
          label: "Mis Favoritos",
          href: "/cuenta/favoritos",
          icon: "bookmark",
        },
        {
          id: "cuenta-messages",
          label: "Mensajes Privados",
          href: "/cuenta/mensajes",
          icon: "message",
        },
      ]),
    });
  } else if (role === "CONSUMER") {
    sections.push({
      id: "consumer-wallet",
      title: "Mi Cuenta y Billetera",
      items: compactSafeLinks([
        {
          id: "cuenta",
          label: "Billetera KOIN y VIP",
          href: "/cuenta",
          icon: "wallet",
          exact: true,
        },
        {
          id: "cuenta-subs",
          label: `Mis Suscripciones (${subscriptionsCount})`,
          href: "/cuenta/suscripciones",
          icon: "heart",
        },
        {
          id: "cuenta-favs",
          label: "Mis Favoritos",
          href: "/cuenta/favoritos",
          icon: "bookmark",
        },
        {
          id: "cuenta-messages",
          label: "Mensajes Privados",
          href: "/cuenta/mensajes",
          icon: "message",
        },
        {
          id: "activate-studio",
          label: "Crear y Vender Contenido",
          href: "/panel",
          icon: "sparkles",
          highlight: true,
          exact: true,
        },
      ]),
    });
  } else if (role === "AGENCY") {
    sections.push({
      id: "agency-panel",
      title: "Gestión de Agencia",
      items: compactSafeLinks([
        {
          id: "agencia",
          label: "Panel de Agencia",
          href: "/agencia",
          icon: "building",
        },
        {
          id: "cuenta",
          label: "Billetera KOIN",
          href: "/cuenta",
          icon: "wallet",
          exact: true,
        },
      ]),
    });
  } else if (role === "SUPER_ADMIN") {
    sections.push({
      id: "admin-panel",
      title: "Administración",
      items: compactSafeLinks([
        {
          id: "admin-home",
          label: "Resumen Global",
          href: "/admin",
          icon: "shield",
          exact: true,
          badgeTone: "red",
        },
        {
          id: "admin-users",
          label: "Usuarios y Roles",
          href: "/admin/usuarios",
          icon: "users",
        },
        {
          id: "agencia",
          label: "Panel de Agencias",
          href: "/agencia",
          icon: "building",
        },
        {
          id: "admin-komestible",
          label: "KOMESTIBLE & KOINCIDEN",
          href: "/admin/komestible",
          icon: "flame",
        },
        {
          id: "admin-commissions",
          label: "Comisiones de Creadoras",
          href: "/admin/comisiones",
          icon: "coins",
        },
        {
          id: "admin-levels",
          label: "Niveles (0 a 100)",
          href: "/admin/niveles",
          icon: "sparkles",
        },
        {
          id: "admin-vip",
          label: "Membresías VIP",
          href: "/admin/membresias",
          icon: "sparkles",
        },
        {
          id: "admin-topups",
          label: "Validar Recargas USDT",
          href: "/admin/recargas",
          icon: "coins",
        },
        {
          id: "admin-content",
          label: "Moderación de Contenido",
          href: "/admin/contenido",
          icon: "image",
        },
        {
          id: "admin-kyc",
          label: "Validación KYC Cédula",
          href: "/admin/kyc",
          icon: "shield_check",
        },
        {
          id: "admin-payouts",
          label: "Cortes Semanales",
          href: "/admin/payouts",
          icon: "coins",
        },
        {
          id: "admin-infractions",
          label: "Infracciones Anti-Descarga",
          href: "/admin/infracciones",
          icon: "alert",
        },
        {
          id: "admin-emails",
          label: "Sistema de Correos",
          href: "/admin/correos",
          icon: "message",
        },
        {
          id: "admin-settings",
          label: "Configuración General",
          href: "/admin/settings",
          icon: "settings",
        },
        {
          id: "panel",
          label: "Estudio (/panel)",
          href: "/panel",
          icon: "sparkles",
          exact: true,
        },
      ]),
    });
  }

  return sections;
}
