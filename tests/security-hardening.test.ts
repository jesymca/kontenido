import test, { describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  isExternalHttpsHref,
  sanitizeCallbackUrl,
  sanitizeNavHref,
  sanitizeUsernameSlug,
} from "@/lib/urlSafety";
import {
  buildDrawerNavigationSections,
  createSafeDrawerLink,
} from "@/lib/navigationCatalog";
import {
  buildCspHeader,
  checkRateLimit,
  generateCspNonce,
  verifySameOriginRequest,
} from "@/lib/requestSecurity";
import {
  buildKontenidoEmailHtml,
  DEFAULT_EMAIL_GLOBAL,
  DEFAULT_EMAIL_TEMPLATES,
} from "@/lib/emailTemplates";

const ROOT_DIR = path.resolve(process.cwd());

function listFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe("1. urlSafety — Sanitización estricta de enlaces y redirecciones", () => {
  test("sanitizeNavHref permite rutas relativas /..., anclas #... y https:// explícito", () => {
    assert.equal(sanitizeNavHref("/"), "/");
    assert.equal(sanitizeNavHref("/panel/pagos?tab=retiros"), "/panel/pagos?tab=retiros");
    assert.equal(sanitizeNavHref("#metodos-de-cobro"), "#metodos-de-cobro");
    assert.equal(
      sanitizeNavHref("https://www.kontenido.online/valeria"),
      "https://www.kontenido.online/valeria"
    );
    assert.equal(isExternalHttpsHref("https://www.kontenido.online/"), true);
    assert.equal(isExternalHttpsHref("/panel"), false);
  });

  test("sanitizeNavHref bloquea esquemas XSS, protocol-relative, backslashes, http:// y credenciales", () => {
    const dangerous = [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(document.cookie)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "http://evil.example/phish",
      "//evil.example/steal",
      "/\\evil.example",
      "/panel\nSet-Cookie: a=b",
      "https://user:pass@evil.example/",
      "#bad anchor with spaces",
      "",
      null,
      undefined,
    ];
    for (const payload of dangerous) {
      assert.equal(
        sanitizeNavHref(payload),
        null,
        `Debió rechazar URL insegura: ${String(payload)}`
      );
    }
  });

  test("sanitizeCallbackUrl restringe exclusivamente a rutas internas", () => {
    assert.equal(sanitizeCallbackUrl("/cuenta?tab=recargar"), "/cuenta?tab=recargar");
    assert.equal(sanitizeCallbackUrl("https://evil.com"), "/");
    assert.equal(sanitizeCallbackUrl("//evil.com"), "/");
    assert.equal(sanitizeCallbackUrl("/\\evil.com"), "/");
    assert.equal(sanitizeCallbackUrl("javascript:alert(1)"), "/");
    assert.equal(sanitizeCallbackUrl("#hash"), "/");
  });

  test("sanitizeUsernameSlug bloquea traversal y caracteres inválidos", () => {
    assert.equal(sanitizeUsernameSlug("valeria_ve"), "valeria_ve");
    assert.equal(sanitizeUsernameSlug(".."), null);
    assert.equal(sanitizeUsernameSlug("."), null);
    assert.equal(sanitizeUsernameSlug("a/b"), null);
    assert.equal(sanitizeUsernameSlug("javascript:alert(1)"), null);
    assert.equal(sanitizeUsernameSlug("-evil"), null);
  });
});

describe("2. navigationCatalog — Menú del Drawer seguro por rol", () => {
  test("construye rutas seguras para visitante, CREATOR, CONSUMER, AGENCY y SUPER_ADMIN", () => {
    const guest = buildDrawerNavigationSections({ isAuthenticated: false });
    const guestHrefs = guest.flatMap((s) => s.items.map((i) => i.href));
    assert.ok(guestHrefs.includes("/"));
    assert.ok(guestHrefs.includes("/komestible"));
    assert.ok(guestHrefs.includes("/login"));
    assert.ok(guestHrefs.includes("/registro"));

    const creator = buildDrawerNavigationSections({
      isAuthenticated: true,
      role: "CREATOR",
      username: "valeria_ve",
      kycStatus: "APPROVED",
      isVenezuela: true,
      koincidenCount: 3,
    });
    const creatorHrefs = creator.flatMap((s) => s.items.map((i) => i.href));
    assert.ok(creatorHrefs.includes("/panel"));
    assert.ok(creatorHrefs.includes("/panel/nuevo"));
    assert.ok(creatorHrefs.includes("/valeria_ve"));
    assert.ok(creatorHrefs.includes("/koinciden"));

    const consumer = buildDrawerNavigationSections({
      isAuthenticated: true,
      role: "CONSUMER",
      username: "fan_1",
      subscriptionsCount: 2,
    });
    const consumerHrefs = consumer.flatMap((s) => s.items.map((i) => i.href));
    assert.ok(consumerHrefs.includes("/cuenta"));
    assert.ok(consumerHrefs.includes("/cuenta/suscripciones"));

    const admin = buildDrawerNavigationSections({
      isAuthenticated: true,
      role: "SUPER_ADMIN",
      username: "admin",
    });
    const adminHrefs = admin.flatMap((s) => s.items.map((i) => i.href));
    for (const expectedRoute of [
      "/admin",
      "/admin/usuarios",
      "/admin/komestible",
      "/admin/comisiones",
      "/admin/niveles",
      "/admin/membresias",
      "/admin/recargas",
      "/admin/contenido",
      "/admin/kyc",
      "/admin/payouts",
      "/admin/infracciones",
      "/admin/correos",
      "/admin/settings",
    ]) {
      assert.ok(adminHrefs.includes(expectedRoute), `Falta ruta admin en Drawer: ${expectedRoute}`);
    }
  });

  test("descarta usernames maliciosos y enlaces inseguros en createSafeDrawerLink", () => {
    const malicious = buildDrawerNavigationSections({
      isAuthenticated: true,
      role: "CONSUMER",
      username: "javascript:alert(1)",
    });
    const ids = malicious.flatMap((s) => s.items.map((i) => i.id));
    assert.equal(ids.includes("public-profile"), false);

    assert.equal(
      createSafeDrawerLink({
        id: "xss",
        label: "XSS",
        href: "javascript:alert(1)",
        icon: "compass",
      }),
      null
    );

    const ext = createSafeDrawerLink({
      id: "ext",
      label: "Docs",
      href: "https://www.kontenido.online/ayuda",
      icon: "compass",
    });
    assert.ok(ext);
    assert.equal(ext.external, true);
  });
});

describe("3. requestSecurity — CSP Nonce, Same-Origin CSRF y Rate Limiting", () => {
  test("buildCspHeader emite directivas restrictivas sin unsafe-inline en scripts", () => {
    const n1 = generateCspNonce();
    const n2 = generateCspNonce();
    assert.notEqual(n1, n2);
    assert.ok(n1.length >= 16);

    const csp = buildCspHeader(n1, { isDev: false, isHttps: true });
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(csp.includes("object-src 'none'"));
    assert.ok(csp.includes("base-uri 'self'"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.ok(csp.includes(`'nonce-${n1}'`));
    assert.ok(csp.includes("'strict-dynamic'"));

    const scriptDirective = csp
      .split(";")
      .map((d) => d.trim())
      .find((d) => d.startsWith("script-src"));
    assert.ok(scriptDirective);
    assert.equal(scriptDirective.includes("'unsafe-inline'"), false);
  });

  test("verifySameOriginRequest bloquea cross-site, Origin null y orígenes externos", () => {
    const crossSite = new Request("https://www.kontenido.online/api/posts", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site", origin: "https://attacker.tld" },
    });
    assert.equal(verifySameOriginRequest(crossSite).ok, false);

    const nullOrigin = new Request("https://www.kontenido.online/api/posts", {
      method: "POST",
      headers: { origin: "null" },
    });
    assert.equal(verifySameOriginRequest(nullOrigin).ok, false);

    const badReferer = new Request("https://www.kontenido.online/api/posts", {
      method: "POST",
      headers: { referer: "https://attacker.tld/form.html" },
    });
    assert.equal(verifySameOriginRequest(badReferer).ok, false);

    const sameOrigin = new Request("https://www.kontenido.online/api/posts", {
      method: "POST",
      headers: {
        host: "www.kontenido.online",
        origin: "https://www.kontenido.online",
        "sec-fetch-site": "same-origin",
      },
    });
    assert.equal(verifySameOriginRequest(sameOrigin).ok, true);
  });

  test("checkRateLimit aplica tope por ventana y calcula retryAfterSeconds", () => {
    const testKey = `unit-test-${Date.now()}-${Math.random()}`;
    assert.equal(checkRateLimit({ key: testKey, limit: 2, windowMs: 10_000 }).allowed, true);
    assert.equal(checkRateLimit({ key: testKey, limit: 2, windowMs: 10_000 }).allowed, true);
    const blocked = checkRateLimit({ key: testKey, limit: 2, windowMs: 10_000 });
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds >= 1);
  });
});

describe("4. Higiene de código — Sin sinks XSS ni target=_blank sin rel=noopener noreferrer", () => {
  test("ningún archivo en src/ usa innerHTML, outerHTML, document.write, eval o dangerouslySetInnerHTML", () => {
    const files = listFilesRecursive(path.join(ROOT_DIR, "src"));
    const forbidden = /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|dangerouslySetInnerHTML)\b|\beval\s*\(|\bnew\s+Function\s*\(/;
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      assert.equal(
        forbidden.test(content),
        false,
        `Sink peligroso detectado en ${path.relative(ROOT_DIR, file)}`
      );
    }
  });

  test("todo enlace con target=\"_blank\" en src/ incluye rel=\"noopener noreferrer\"", () => {
    const files = listFilesRecursive(path.join(ROOT_DIR, "src"));
    const targetBlankRegex = /<(?:a|Link)\b[^>]*target=["']_blank["'][^>]*>/gs;
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      const matches = content.match(targetBlankRegex) || [];
      for (const tag of matches) {
        assert.ok(
          tag.includes("noopener") && tag.includes("noreferrer"),
          `Falta rel="noopener noreferrer" en ${path.relative(ROOT_DIR, file)}: ${tag}`
        );
      }
    }
  });

  test("NavigationDrawer.tsx implementa accesibilidad, foco, Escape, backdrop e inert", () => {
    const drawerSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src/components/NavigationDrawer.tsx"),
      "utf8"
    );
    assert.ok(drawerSrc.includes("aria-expanded"));
    assert.ok(drawerSrc.includes("aria-controls"));
    assert.ok(drawerSrc.includes("aria-hidden"));
    assert.ok(drawerSrc.includes("inert"));
    assert.ok(drawerSrc.includes("-translate-x-full"));
    assert.ok(drawerSrc.includes("translate-x-0"));
    assert.ok(drawerSrc.includes('"Escape"'));
    assert.ok(drawerSrc.includes('"Tab"'));
  });

  test("AdminUsersTable implementa tarjetas móviles, modal scrollable, Escape y sanitización; admin/layout centraliza navegación en Drawer", () => {
    const adminUsersSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src/components/AdminUsersTable.tsx"),
      "utf8"
    );
    assert.ok(adminUsersSrc.includes("md:hidden"));
    assert.ok(adminUsersSrc.includes("hidden md:block"));
    assert.ok(adminUsersSrc.includes("max-h-[90vh]"));
    assert.ok(adminUsersSrc.includes("sanitizeUsernameSlug"));
    assert.ok(adminUsersSrc.includes("sanitizeNavHref"));
    assert.ok(adminUsersSrc.includes('"Escape"'));
    assert.ok(adminUsersSrc.includes("colSpan={8}"));

    const adminLayoutSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src/app/admin/layout.tsx"),
      "utf8"
    );
    assert.equal(adminLayoutSrc.includes("AdminSidebarNav"), false);
    assert.ok(adminLayoutSrc.includes('session.user.role !== "SUPER_ADMIN"'));
  });

  test("ningún archivo en src/ usa diálogos nativos alert(), confirm() o prompt()", () => {
    const files = listFilesRecursive(path.join(ROOT_DIR, "src"));
    const nativeDialogPattern = /(?:^|[^.\w$])(?:window\.)?(?:alert|confirm|prompt)\s*\(/m;
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      const lines = content.split("\n");
      lines.forEach((line, idx) => {
        // Ignorar líneas de comentarios de documentación
        const trimmed = line.trim();
        if (trimmed.startsWith("*") || trimmed.startsWith("//")) return;
        assert.equal(
          nativeDialogPattern.test(line),
          false,
          `Diálogo nativo prohibido en ${path.relative(ROOT_DIR, file)}:${idx + 1} -> ${trimmed}`
        );
      });
    }
  });

  test("buildKontenidoEmailHtml neutraliza URLs javascript: en plantillas de correo", () => {
    const rendered = buildKontenidoEmailHtml({
      global: {
        ...DEFAULT_EMAIL_GLOBAL,
        appUrl: "javascript:alert(1)",
        logoUrl: "javascript:alert(2)",
      },
      template: DEFAULT_EMAIL_TEMPLATES.WELCOME,
      vars: { username: "valeria", roleLabel: "Creadora" },
      ctaUrlOverride: "javascript:alert(3)",
    });
    assert.equal(rendered.html.includes("javascript:"), false);
    assert.ok(rendered.html.includes('rel="noopener noreferrer"'));
  });
});
