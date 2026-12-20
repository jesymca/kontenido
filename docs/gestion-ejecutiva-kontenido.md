# Gestión Ejecutiva, Gobernanza y Plan de Release — Kontenido.online

**Rol:** Release Manager / Documentación & Gobernanza  
**Repositorio auditado:** `/home/herrera/Descargas/kontenido`  
**Alcance:** Inventario de arquitectura y código, dependencias, matriz de variables de entorno, compatibilidad de esquemas Drizzle/Turso, checklist pre-merge a `main`/producción y plan de rollback operativo.

> [!CAUTION]
> **Hallazgo de Seguridad Bloqueante (Prioridad P0):** Existen credenciales por defecto de `SUPER_ADMIN` (correo real y contraseña literal en texto plano) hardcodeadas en archivos trackeados del repositorio ([`.env.example`](file:///home/herrera/Descargas/kontenido/.env.example#L25-L26), [`docs/.env.example`](file:///home/herrera/Descargas/kontenido/docs/.env.example#L21-L22), [`docs/07_SEGURIDAD_Y_MODERACION.md`](file:///home/herrera/Descargas/kontenido/docs/07_SEGURIDAD_Y_MODERACION.md#L4-L5) y [`src/lib/db/seed.ts`](file:///home/herrera/Descargas/kontenido/src/lib/db/seed.ts#L283-L284)). Asimismo, [`src/app/api/cron/payouts/route.ts`](file:///home/herrera/Descargas/kontenido/src/app/api/cron/payouts/route.ts#L21-L26) falla abierto (*fail-open*) si `CRON_SECRET` no está definido, y no existe `vercel.json` para programar el cron semanal.

---

## 1. Consolidado de Decisiones y Arquitectura Actual

### 1.1 Stack Tecnológico Verificado en Código

| Capa | Tecnología declarada en código | Implementación real verificada |
| :--- | :--- | :--- |
| **Framework & UI** | Next.js `16.4.5` (App Router) + React `19.3.1` (`^19.0.0`) + TypeScript `5.9.3` + Tailwind CSS `3.4.19` | `package.json`, `tsconfig.json` (`strict: true`, `ES2022`), `next.config.ts` |
| **Autenticación & RBAC** | NextAuth `5.0.0-beta.32` (JWT + `trustHost: true`) | Arquitectura Edge/Node desacoplada: [`src/auth.config.ts`](file:///home/herrera/Descargas/kontenido/src/auth.config.ts), [`src/auth.ts`](file:///home/herrera/Descargas/kontenido/src/auth.ts) (Credentials con `bcryptjs` + Google OAuth) y [`src/middleware.ts`](file:///home/herrera/Descargas/kontenido/src/middleware.ts). `auth()` deduplicado con `React.cache()` y resincronización DB cada `15_000` ms. |
| **Base de Datos & ORM** | Turso (LibSQL) `@libsql/client@0.14.0` + Drizzle ORM `0.38.4` | [`src/lib/db/index.ts`](file:///home/herrera/Descargas/kontenido/src/lib/db/index.ts) + **35 tablas** en [`src/lib/db/schema.ts`](file:///home/herrera/Descargas/kontenido/src/lib/db/schema.ts) + 4 inicializadores DDL runtime (`initChat.ts`, `initEmail.ts`, `initInteractions.ts`, `initKomestible.ts`). |
| **Almacenamiento Multimedia** | Cloudflare R2 vía `@aws-sdk/client-s3@3.1164.0` + `s3-request-presigner@3.1164.0` | [`src/lib/r2/index.ts`](file:///home/herrera/Descargas/kontenido/src/lib/r2/index.ts) y [`src/lib/r2/uploads.ts`](file:///home/herrera/Descargas/kontenido/src/lib/r2/uploads.ts). Subida híbrida: same-origin/multipart en `/api/uploads/direct` (chunks de 2.5 MiB) y URLs prefirmadas en `/api/uploads/presigned`. Servicio de lectura vía URLs prefirmadas y proxy `/api/media/[...path]`. |
| **Procesamiento Media & OCR** | `sharp@0.33.5`, HTML5 Canvas, `ffmpeg` CLI (en servidor) y Tesseract.js v5 (CDN en cliente) | [`src/lib/watermarkServer.ts`](file:///home/herrera/Descargas/kontenido/src/lib/watermarkServer.ts), [`src/app/api/media/watermark/route.ts`](file:///home/herrera/Descargas/kontenido/src/app/api/media/watermark/route.ts) y [`src/components/CedulaOcrScanner.tsx`](file:///home/herrera/Descargas/kontenido/src/components/CedulaOcrScanner.tsx#L107) (`cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js`). |
| **Correos Transaccionales** | API REST de Resend (`fetch` nativo) + persistencia en tabla `email_logs` | [`src/lib/email.ts`](file:///home/herrera/Descargas/kontenido/src/lib/email.ts) (`timeout: 8000ms`), gestionable en `/admin/correos`. |
| **Tasas & Pagos** | DolarAPI Venezuela (`https://ve.dolarapi.com/v1/dolares/`) + fallback en BD (`settings`) | [`src/lib/dolarapi.ts`](file:///home/herrera/Descargas/kontenido/src/lib/dolarapi.ts) (`revalidate: 180s`, timeout `2500ms`) + comisiones por nivel en [`src/lib/commissions.ts`](file:///home/herrera/Descargas/kontenido/src/lib/commissions.ts). |

### 1.2 Brechas Críticas entre Documentación Original (`docs/`) y Código Real (`src/`)

| Documento | Especificación documentada | Realidad verificada en el código | Impacto / Acción requerida |
| :--- | :--- | :--- | :--- |
| `00_MASTER_PROMPT.md` y `01_STACK_Y_ARQUITECTURA.md` | Next.js 14; NextAuth Credentials; *nunca pasar binarios por Vercel*; *todo acceso a R2 por presigned URL firmada*. | Next.js `16.4.5` + React 19; Credentials + Google OAuth; `/api/uploads/direct` sí recibe binarios (chunks de 2.5 MiB) vía Vercel; `/api/media/[...path]` sirve objetos de `BUCKETS.MEDIA` sin firma y con `Cache-Control: public`. | Actualizar arquitectura oficial y restringir `/api/media/[...path]` para no exponer `originalKey` de posts privados/de pago. |
| `04_BILLETERA_Y_PAGOS.md` | *"NUNCA se permite retiro libre por parte del creador. Solo cortes semanales aprobados por SUPER_ADMIN"*; fee fijo `platform_fee_pct`; cron diario `auto_renew` de suscripciones; solo 3 métodos de pago. | F12 implementó retiro libre bajo demanda ([`requestPayoutAction`](file:///home/herrera/Descargas/kontenido/src/actions/creator.ts#L552-L712)) desde 5.00 KOIN debitando `balanceKoin` inmediatamente. Coexiste con `/api/cron/payouts` que lee y resetea `totalEarnedKoin`. Hay comisiones escalonadas por nivel, `USDT_WALLET` multi-país y **no existe cron diario de `auto_renew`**. | **Riesgo contable alto:** `requestPayoutAction` y `/api/cron/payouts` usan campos distintos (`balanceKoin` vs `totalEarnedKoin`). Unificar política de retiros, eliminar o conciliar el cron semanal e implementar (o retirar del copy) `auto_renew`. |
| `05_VALIDACION_KYC.md` | Solo `CEDULA_VE`; si edad ≥ 18 pasa a `PENDING` para revisión humana; cron de eliminación de archivos KYC tras 90 días. | [`submitKycAction`](file:///home/herrera/Descargas/kontenido/src/actions/kyc.ts#L155-L382) realiza **auto-aprobación automática (`AUTO`)** (`kyc_auto_approve_enabled = "1"` por defecto) si OCR + Sharp pasan sin edición manual. Soporta `CEDULA_VE`, `NATIONAL_ID` y `PASSPORT`. **No existe cron de purga a 90 días.** | Validar implicación legal de KYC automático vs revisión humana e implementar cron de retención/purga 90 días en `kontenido-private`. |
| `06_ALMACENAMIENTO_R2.md` | Buckets `kontenido-media` y `kontenido-private`; preview con blur generado en servidor con Sharp; watermark video con FFmpeg. | [`src/lib/r2/index.ts`](file:///home/herrera/Descargas/kontenido/src/lib/r2/index.ts#L45-L51) usa fallback `"kontenido"` si faltan envs. [`src/app/[username]/page.tsx`](file:///home/herrera/Descargas/kontenido/src/app/%5Busername%5D/page.tsx#L472-L476) firma `firstMedia.originalKey` incluso cuando `!isUnlocked`. `signVideoWithFfmpeg` depende del binario `ffmpeg` del SO (no disponible en Vercel). | Definir buckets separados obligatorios, servir `previewKey` en contenido bloqueado y reemplazar/mover FFmpeg fuera de Vercel Serverless. |
| `07_SEGURIDAD_Y_MODERACION.md` | Rate limiting (Upstash/Edge); HTTPS forzado, HSTS y CSP estricta; credenciales semilla listadas en doc. | **No existe** rate limiting ni cabeceras HSTS/CSP en `next.config.ts` ni en `src/middleware.ts`. Se exponen credenciales literales en `docs/07` y otros 3 archivos. | Purgar credenciales de archivos trackeados, rotar contraseña en BD, añadir cabeceras de seguridad y rate limiting en auth/uploads/recargas. |
| `08_CONTRATOS_Y_LEGAL.md` | Generar PDF (`react-pdf` o `puppeteer`) y subirlo a `kontenido-private/creators/{id}/contracts/{version}.pdf`. | [`signContractAction`](file:///home/herrera/Descargas/kontenido/src/actions/kyc.ts#L410-L420) guarda `pdfKey` en BD pero **no genera ni sube ningún archivo PDF** a R2 (no hay `react-pdf` ni `puppeteer` en `package.json`). | Implementar generación real de PDF (p. ej. `pdf-lib`) o ajustar el flujo para no referenciar `pdfKey` inexistente en R2. |
| `10_ROADMAP_Y_ESTADO.md` | Documenta hasta F23 (2026-11-15) y reporta **23 tablas** en BD. | `schema.ts` contiene **35 tablas**. Faltan documentar módulos ya presentes en `src/`: **KOMESTIBLE** (fotos gratuitas, swipes, ratings), **KOINCIDEN** (matches y chat gratuito), **Resend** (`email_logs`, `/admin/correos`), **KYC Auto-Approve**, **Multi-País + `USDT_WALLET`** y **`/api/uploads/direct`**. | Actualizar roadmap/estado como línea base real previa al release. |

---

## 2. Auditoría de Dependencias y Configuración

### 2.1 Dependencias Críticas (`package.json` vs `package-lock.json`)

| Paquete | Rango `package.json` | Versión lockfile | Evaluación de riesgo |
| :--- | :--- | :--- | :--- |
| `next` | `^16.4.5` | `16.4.5` | Versión mayor reciente. Requiere probar `next build` y rutas dinámicas/middleware en cada upgrade. |
| `react` / `react-dom` | `^19.0.0` | `19.3.1` | React 19 estable. Posible fricción de `peerDependencies` si se agregan librerías de terceros no actualizadas. |
| `next-auth` | `5.0.0-beta.32` | `5.0.0-beta.32` | **Riesgo medio-alto:** Pre-release beta fijada. Cambios entre betas han alterado cookies (`authjs.*` vs `__Secure-authjs.*`) y comportamiento Edge. |
| `drizzle-orm` / `drizzle-kit` | `^0.38.4` / `^0.30.4` | `0.38.4` / `0.30.6` | Compatible con `@libsql/client@0.14.0`, pero **sin carpeta `./drizzle`** generada en el repo. |
| `@libsql/client` | `^0.14.0` | `0.14.0` | En `serverExternalPackages` de `next.config.ts`. Si falla `TURSO_DATABASE_URL`, hace fallback a `file:local.db`. |
| `@aws-sdk/client-s3` / `presigner` | `^3.750.0` | `3.1164.0` | [`src/lib/r2/index.ts`](file:///home/herrera/Descargas/kontenido/src/lib/r2/index.ts#L40-L42) desactiva cálculo automático de checksums (`WHEN_REQUIRED`) para evitar incompatibilidad con R2 PUT presigned (`>= 3.729`). |
| `sharp` | `^0.33.5` | `0.33.5` | Binario nativo en `serverExternalPackages`. Vigilar memoria en funciones serverless con imágenes grandes. |
| `zod` / `bcryptjs` / `tailwindcss` / `typescript` | `^3.24.2` / `^2.4.3` / `^3.4.17` / `^5.7.3` | `3.25.76` / `2.4.3` / `3.4.19` / `5.9.3` | Estables. `dotenv@^16.4.7` y `tsx@^4.19.2` están correctamente aislados en `devDependencies`. |

### 2.2 Hallazgos en Configuración (`next.config.ts`, `package.json`, Vercel, `tsconfig.json`, `.gitignore`)

1. **`vercel.json` inexistente (P0):** El archivo `/vercel.json` no existe en la raíz del proyecto. Como resultado, el cron `/api/cron/payouts` documentado para ejecutarse cada lunes a las `00:00 UTC` **nunca se ejecuta automáticamente en Vercel**.
2. **Script `npm run lint` inoperante y ausencia de CI gates (P1):** [`package.json`](file:///home/herrera/Descargas/kontenido/package.json#L9) define `"lint": "next lint"`, pero ni `eslint` ni `eslint-config-next` están instalados en `dependencies`/`devDependencies` ni existe archivo de configuración ESLint. Tampoco existen scripts de `typecheck` (`tsc --noEmit`) ni suite de tests automatizados.
3. **`ffmpeg` no disponible en Vercel Serverless (P1):** [`src/lib/watermarkServer.ts`](file:///home/herrera/Descargas/kontenido/src/lib/watermarkServer.ts#L154-L167) ejecuta `ffmpeg` vía `child_process.exec` en `/api/media/watermark`. En Vercel Functions estándar el binario `ffmpeg` no existe, por lo que el firmado server-side de videos fallará en producción.
4. **Falta de cabeceras de seguridad y redirección canónica en [`next.config.ts`](file:///home/herrera/Descargas/kontenido/next.config.ts) (P1):** No define `headers()` (`Strict-Transport-Security`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Content-Security-Policy`) ni redirección canónica entre apex (`kontenido.online`) y `www.kontenido.online`. `images.remotePatterns` solo cubre `**.r2.cloudflarestorage.com` y `lh3.googleusercontent.com`.
5. **Ausencia de `engines` en `package.json` (P2):** `@types/node` es `^22.13.4` y `tsconfig.json` usa `"target": "ES2022"`, pero falta `"engines": { "node": "22.x" }` para fijar el runtime en Vercel.
6. **Dependencia de CDN sin integridad SRI (P2):** [`CedulaOcrScanner.tsx`](file:///home/herrera/Descargas/kontenido/src/components/CedulaOcrScanner.tsx#L107) inyecta `tesseract.min.js` desde `cdn.jsdelivr.net` sin atributo `integrity` ni fallback si el CDN bloquea o cae.
7. **`.gitignore` y `tsconfig.json`:** `.gitignore` protege adecuadamente `.env`, `.env.local`, `.env.*.local`, `.env.production`, `.env.development`, `*.db`, `*.sqlite`, `.next/` y `.vercel`. `tsconfig.json` mantiene `"strict": true` y `"noEmit": true`.

---

## 3. Matriz Completa de Variables de Entorno

### 3.1 Hallazgos de Seguridad en Archivos Trackeados (Sin Reproducir Secretos)

1. **Credenciales `SUPER_ADMIN` expuestas en el código/documentación:**
   - [`src/lib/db/seed.ts`](file:///home/herrera/Descargas/kontenido/src/lib/db/seed.ts#L13) (comentario) y líneas [L283-L284](file:///home/herrera/Descargas/kontenido/src/lib/db/seed.ts#L283-L284) contienen como fallback un correo real y una contraseña literal hardcodeada.
   - [`src/lib/db/seed.ts`](file:///home/herrera/Descargas/kontenido/src/lib/db/seed.ts#L327-L338) actualiza `passwordHash` incluso cuando el `SUPER_ADMIN` ya existe; ejecutar `npm run db:seed` sin `SUPER_ADMIN_PASSWORD` sobrescribiría la contraseña de producción con el valor por defecto expuesto.
   - [`.env.example`](file:///home/herrera/Descargas/kontenido/.env.example#L25-L26), [`docs/.env.example`](file:///home/herrera/Descargas/kontenido/docs/.env.example#L21-L22), [`docs/07_SEGURIDAD_Y_MODERACION.md`](file:///home/herrera/Descargas/kontenido/docs/07_SEGURIDAD_Y_MODERACION.md#L4-L5) y [`docs/10_ROADMAP_Y_ESTADO.md`](file:///home/herrera/Descargas/kontenido/docs/10_ROADMAP_Y_ESTADO.md#L37) replican el correo real y/o la contraseña de ejemplo insegura.
2. **Inconsistencia de dominio canónico:** `.env.example` configura `https://www.kontenido.online`, mientras los fallbacks en `src/app/layout.tsx`, `src/app/robots.ts`, `src/app/sitemap.ts` y `src/app/[username]/page.tsx` usan `https://kontenido.online` (sin `www`), generando posible divergencia en metadatos Open Graph y callbacks OAuth si `NEXTAUTH_URL` no se define en todos los entornos de Vercel.

### 3.2 Matriz de Variables (`process.env.*` en código vs `.env.example`)

| Variable | Archivos y líneas de uso | Requerida en Prod | ¿En `.env.example`? | Riesgo operativo / seguridad si falta o es incorrecta |
| :--- | :--- | :--- | :--- | :--- |
| `TURSO_DATABASE_URL` | `src/lib/db/index.ts` (L9, L12), `drizzle.config.ts` (L13) | **Obligatoria** | Sí (L2) | En producción hace fallback a `file:local.db` (sistema efímero/solo lectura en Vercel -> fallo total de BD). En `drizzle-kit` falla por URL vacía. |
| `TURSO_AUTH_TOKEN` | `src/lib/db/index.ts` (L10), `drizzle.config.ts` (L14) | **Obligatoria** (BD remota) | Sí (L3) | Rechazo de autenticación (`401` / conexión denegada) contra Turso en producción y migraciones CLI. |
| `R2_ENDPOINT` | `src/lib/r2/index.ts` (L20) | Condicional (si falta `R2_ACCOUNT_ID`) | Sí (L9) | Si falta tanto `R2_ENDPOINT` como `R2_ACCOUNT_ID`, `isR2Configured()` devuelve `false` y fallan todas las subidas/lecturas R2. |
| `R2_ACCOUNT_ID` | `src/lib/r2/index.ts` (L21) | Condicional (si falta `R2_ENDPOINT`) | Sí (L6) | Usada para construir `https://<id>.r2.cloudflarestorage.com`. Sin ella ni `R2_ENDPOINT`, R2 queda inoperativo. |
| `R2_ACCESS_KEY_ID` | `src/lib/r2/index.ts` (L26) | **Obligatoria** | Sí (L7) | `isR2Configured()` devuelve `false`; `/api/uploads/*` retornan `500`, fallan descargas presigned, KYC y `/api/media/*`. |
| `R2_SECRET_ACCESS_KEY` | `src/lib/r2/index.ts` (L27) | **Obligatoria** | Sí (L8) | Igual que `R2_ACCESS_KEY_ID`: fallo completo del cliente S3 hacia R2. |
| `R2_BUCKET` | `src/lib/r2/index.ts` (L46, L49) | **Obligatoria** (si bucket ≠ `kontenido`) | Sí (L10) | Hace fallback al string `"kontenido"`. Si el bucket real es `kontenido-media`, fallan todas las operaciones S3 con `NoSuchBucket`. |
| `R2_BUCKET_PRIVATE` | `src/lib/r2/index.ts` (L48) | **Obligatoria** (aislamiento) | Sí (L11) | Hace fallback a `R2_BUCKET` o `"kontenido"`. **Riesgo crítico de privacidad:** mezclaría documentos KYC, respaldos y comprobantes en el bucket servido públicamente por `/api/media/[...path]`. |
| `AUTH_SECRET` | `src/auth.config.ts` (L11), `src/auth.ts` (L365) | **Obligatoria** (o `NEXTAUTH_SECRET`) | Sí (L14) | Sin `AUTH_SECRET` ni `NEXTAUTH_SECRET`, NextAuth v5 falla al firmar/verificar JWT y bloquea login/middleware en producción. |
| `NEXTAUTH_SECRET` | `src/auth.config.ts` (L11), `src/auth.ts` (L365) | Alias fallback | Sí (L15) | Respaldo si `AUTH_SECRET` no existe. Deben tener idéntico valor o consolidarse en `AUTH_SECRET` para evitar rotación accidental. |
| `NEXTAUTH_URL` | `src/lib/email.ts` (L37), `src/app/layout.tsx` (L8), `src/app/[username]/page.tsx` (L59), `src/app/robots.ts` (L4), `src/app/sitemap.ts` (L7) | **Obligatoria** (consistencia SEO/OAuth) | Sí (L17) | Fallback mixto a `https://kontenido.online` (sin `www`), generando URLs canónicas/sitemap/OG inconsistentes con `www.kontenido.online` y errores en callback OAuth si difiere de Google Console. |
| `NEXT_PUBLIC_APP_URL` | `src/lib/email.ts` (L36) | Opcional (Recomendada) | Sí (L24) | Fallback a `NEXTAUTH_URL` o `https://www.kontenido.online`. Si difiere de `NEXTAUTH_URL`, los CTAs de correos apuntan a un host distinto al de sesión. |
| `GOOGLE_CLIENT_ID` | `src/auth.ts` (L87, L90) | Condicional (OAuth activo) | Sí (L20) | Si falta o falta el secret, el proveedor Google no se registra silenciosamente y falla el inicio de sesión con Google. |
| `GOOGLE_CLIENT_SECRET` | `src/auth.ts` (L87, L91) | Condicional (OAuth activo) | Sí (L21) | Igual que `GOOGLE_CLIENT_ID`. |
| `CRON_SECRET` | `src/app/api/cron/payouts/route.ts` (L22-L23) | **Obligatoria (Crítica)** | Sí (L27) | **Fallo abierto de seguridad:** si falta o está vacía, cualquiera en internet puede invocar `GET /api/cron/payouts`, generar payouts y resetear `totalEarnedKoin = 0`. |
| `RESEND_API_KEY` | `src/lib/email.ts` (L24, L85) | **Obligatoria** (si correos activos) | Sí (L30) | No tumba la app, pero todos los correos (bienvenida, KYC, retiros) quedan en estado `FAILED` en `email_logs`. |
| `RESEND_FROM_EMAIL` | `src/lib/email.ts` (L34) | Opcional (Recomendada) | Sí (L31) | Fallback a `"webmaster@kontenido.online"`. Fallará en Resend si el dominio remitente no está verificado con DKIM/SPF. |
| `SUPER_ADMIN_EMAIL` | `src/lib/db/seed.ts` (L283) | Solo CLI `db:seed` | Sí (L25) | Usa fallback de correo personal hardcodeado en `seed.ts`. |
| `SUPER_ADMIN_PASSWORD` | `src/lib/db/seed.ts` (L284) | Solo CLI `db:seed` | Sí (L26) | Usa fallback literal inseguro en `seed.ts` y pisa la contraseña del admin existente si se re-ejecuta el seed. |
| `NODE_ENV` | `src/lib/db/index.ts` (L12) | Automática (Next/Vercel) | No (no definir manual) | Controla alerta en consola ante ausencia de `TURSO_DATABASE_URL`. |

**Variables en archivos `.env.example` sin referencia directa `process.env.*` en `src/`:**
- `AUTH_TRUST_HOST` (`.env.example` L16): Redundante con `trustHost: true` en `auth.config.ts` / `auth.ts` (aunque soportada nativamente por Auth.js).
- `R2_PUBLIC_PREVIEW_HOST` (`docs/.env.example` L10): Variable huérfana no usada en ningún archivo de `src/`.

---

## 4. Compatibilidad de Esquemas, Migraciones Reversibles y Riesgos DDL

### 4.1 Diagnóstico Actual del Esquema y Estado de Migraciones

1. **Ausencia de migraciones versionadas (`./drizzle/`):** [`drizzle.config.ts`](file:///home/herrera/Descargas/kontenido/drizzle.config.ts#L10) configura `out: "./drizzle"` y [`package.json`](file:///home/herrera/Descargas/kontenido/package.json#L10-L12) expone `db:generate` y `db:migrate`, pero la carpeta `drizzle/` **no existe**. El repositorio ha operado mediante `drizzle-kit push` manual + DDL en tiempo de ejecución.
2. **DDL en tiempo de ejecución (`initChat.ts`, `initEmail.ts`, `initInteractions.ts`, `initKomestible.ts`):** Se ejecutan desde decenas de Server Actions, páginas SSR, el callback `jwt` de [`src/auth.ts`](file:///home/herrera/Descargas/kontenido/src/auth.ts#L307) y `/api/cron/payouts`.
3. **Archivo `local.db` vacío (0 bytes) en la raíz:** Generado por el fallback `"file:local.db"` de [`src/lib/db/index.ts`](file:///home/herrera/Descargas/kontenido/src/lib/db/index.ts#L9); aunque ignorado por `*.db` en `.gitignore`, evidencia ejecuciones sin `TURSO_DATABASE_URL`.

### 4.2 Riesgos DDL y de Integridad Detectados

| Riesgo | Evidencia exacta | Impacto en producción |
| :--- | :--- | :--- |
| **Divergencia de `DEFAULT` entre DDL runtime y `schema.ts`** | [`initChat.ts`](file:///home/herrera/Descargas/kontenido/src/lib/db/initChat.ts#L53-L64) crea `agencies.status` con `DEFAULT 'ACTIVE'` y `agency_creators.status` con `DEFAULT 'ACCEPTED'`; [`schema.ts`](file:///home/herrera/Descargas/kontenido/src/lib/db/schema.ts#L537-L551) los define con `.default("PENDING")`. | Comportamiento distinto en aprobación de agencias/creadoras según si la tabla fue creada por `drizzle-kit push` o por `initChat.ts`. |
| **Silenciamiento ciego de errores DDL + falso positivo en caché** | `.catch(() => {})` en `initChat.ts` (L80), `initInteractions.ts` (L56/59/62) e `initKomestible.ts` (L57), seguido de `__kontenido*SchemaReady = true` en `globalThis`. | Un timeout de red, bloqueo SQLite o error de permisos en `ALTER TABLE` queda oculto y la instancia marca el esquema como listo, provocando errores `no such column` en queries posteriores. |
| **Fast-paths incompletos** | `initKomestible.ts` (L28-L36) no verifica `payment_methods.usdt_network` ni `komestible_photos`/`swipes`/`ratings`/`matches`. `initChat.ts` (L25-L32) no verifica `creator_subscription_plans` ni `messages`. | Si existe `koinciden_messages` pero falta `usdt_network`, el fast-path omite los `ALTER` pendientes. |
| **13 índices fuera de `schema.ts`** | `schema.ts` no declara `index()` / `uniqueIndex()`; los 13 índices (`idx_komestible_*`, `idx_profile_*`, `idx_chat_passes_*`, `idx_message_media_*`, `idx_email_logs_*`) solo existen en `init*.ts`. | `drizzle-kit push` o un futuro `drizzle-kit generate` detectará drift y puede intentar eliminar índices productivos (incluyendo índices `UNIQUE` de matches/swipes/ratings). |
| **Restricciones de `ALTER TABLE` en SQLite/Turso** | Dialect `turso` (`SQLite`). | `DROP COLUMN` falla sobre columnas con índices/FK/UNIQUE; cambios de `NOT NULL`, tipo o claves requieren recreación completa de tabla (`CREATE` temporal -> `INSERT SELECT` -> `DROP` -> `RENAME`), no revertible automáticamente sin plan previo. |
| **Latencia en cold starts y auth** | `ensureKomestibleSchema()` corre dentro del callback `jwt` de `auth.ts` cada vez que vence `JWT_DB_SYNC_TTL_MS` en instancias nuevas. | Agrega consultas `SELECT ... LIMIT 0` redundantes a Turso en rutas críticas autenticadas. |

### 4.3 Estrategia de Migraciones SQL Versionadas Reversibles y Backup en Turso

Adoptar el siguiente estándar obligatorio para todo cambio de esquema a partir de este release:

1. **Backup / Clon Point-in-Time Obligatorio en Turso antes de cualquier DDL:**
   - Crear clon de base de datos en Turso antes del despliegue:
     ```bash
     turso db create kontenido-backup-$(date +%Y%m%d-%H%M) --from-db <nombre-db-prod>
     ```
   - Adicionalmente, exportar respaldo lógico SQL cifrado fuera de la máquina de CI/producción (sin subir jamás al repositorio):
     ```bash
     turso db shell <nombre-db-prod> ".dump" > backup_pre_release.sql
     ```
2. **Establecer Línea Base Versionada (`./drizzle/`):**
   - Declarar en [`src/lib/db/schema.ts`](file:///home/herrera/Descargas/kontenido/src/lib/db/schema.ts) los 13 índices actualmente creados en `init*.ts` usando `index()` y `uniqueIndex()` de `drizzle-orm/sqlite-core`.
   - Alinear `DEFAULT` de `agencies.status` y `agency_creators.status` entre `schema.ts` e `initChat.ts`.
   - Generar la migración base (`npm run db:generate`) y validarla contra una copia de producción en Turso (`--from-db`) antes de aplicarla en producción con `npm run db:migrate`.
   - **Prohibir `drizzle-kit push` en producción:** solo se permite en bases locales de desarrollo.
3. **Patrón Expand-and-Contract + Par `up.sql` / `down.sql` por Cambio:**
   - Cada PR con cambios de esquema debe incluir:
     - Migración generada por Drizzle en `drizzle/XXXX_*.sql` (`UP`).
     - Script de reversión verificado en `drizzle/rollbacks/XXXX_down.sql` (`DOWN`).
   - **Regla de compatibilidad N / N-1 (Zero-Downtime & Rollback seguro):**
     - *Fase Expand (Release N):* Solo operaciones aditivas seguras (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN ... NULL` o con `DEFAULT` explícito, `CREATE INDEX IF NOT EXISTS`). La versión previa del código (`N-1`) debe seguir operando intacta si ocurre rollback de Vercel sin revertir BD.
     - *Fase Backfill:* Job idempotente por lotes que puebla columnas nuevas.
     - *Fase Contract (Release N+1):* Solo tras confirmar estabilidad de `N`, eliminar columnas/tablas obsoletas mediante migración dedicada.
   - **Procedimiento para cambios destructivos o de restricción en SQLite/Turso (`DOWN`):**
     - Si `up.sql` recrea una tabla, `down.sql` debe recrear la estructura original (`CREATE TABLE _rollback_tmp ...`, `INSERT INTO _rollback_tmp SELECT ...`, `DROP TABLE ...`, `ALTER TABLE ... RENAME TO ...`) o usar restauración inmediata del clon Turso si hubo pérdida de columna/datos.
4. **Retiro progresivo del DDL en runtime:**
   - Mantener `init*.ts` únicamente como verificación ligera de emergencia durante la transición, o reemplazarlos por un healthcheck explícito una vez `drizzle-kit migrate` forme parte del pipeline de release.

---

## 5. Checklist de Despliegue Pre-Merge a `main` / Producción

### A. Seguridad y Gobernanza (Bloqueantes P0)
- [ ] **Eliminar credenciales literales hardcodeadas:** Remover el correo real y la contraseña literal de `.env.example`, `docs/.env.example`, `docs/07_SEGURIDAD_Y_MODERACION.md` y `src/lib/db/seed.ts` (exigir `SUPER_ADMIN_EMAIL` y `SUPER_ADMIN_PASSWORD` desde entorno sin fallback literal y no sobrescribir `passwordHash` si el admin ya existe).
- [ ] **Rotar contraseña `SUPER_ADMIN` en Turso:** Si la cuenta administrativa en producción o staging usó la contraseña de ejemplo, rotarla inmediatamente con hash `bcrypt` costo 12.
- [ ] **Cerrar brecha de `/api/cron/payouts`:** Exigir `CRON_SECRET` obligatorio (*fail-closed*: retornar `500`/`401` si `process.env.CRON_SECRET` está ausente o no coincide).
- [ ] **Verificar buckets R2 separados:** Confirmar que `R2_BUCKET` (`kontenido-media`) y `R2_BUCKET_PRIVATE` (`kontenido-private`) son buckets distintos y que `/api/media/[...path]` no expone claves de `originalKey` sin validar suscripción/compra (o que las vistas previas bloqueadas usen `previewKey`).
- [ ] **Verificar ausencia de secretos en el diff:** Confirmar que `.env`, `*.db` (`local.db`) ydumps SQL no formen parte del commit ni del bundle.

### B. Configuración, Código y Calidad
- [ ] **Crear `/vercel.json`:** Declarar cron semanal `"path": "/api/cron/payouts"`, `"schedule": "0 0 * * 1"` (y validar que el plan de Vercel soporta la frecuencia/timeout requeridos).
- [ ] **Resolver conciliación financiera de Payouts:** Validar con negocio si coexisten retiros bajo demanda (`requestPayoutAction` sobre `balanceKoin`) y cortes automáticos (`/api/cron/payouts` sobre `totalEarnedKoin`) para evitar doble pago o descuadres.
- [ ] **Corregir pipeline de verificación local:** Instalar `eslint` + `eslint-config-next` (o ajustar script `lint`), ejecutar `npx tsc --noEmit` y `npm run build` sin errores.
- [ ] **Añadir cabeceras HTTP de seguridad en `next.config.ts`:** `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` / `frame-ancestors`, `Referrer-Policy` y `CSP` (permitiendo `cdn.jsdelivr.net` si se mantiene Tesseract CDN, `*.r2.cloudflarestorage.com` y Google OAuth).
- [ ] **Fijar `engines.node` (`"22.x"`)** en `package.json` y verificar en Vercel Project Settings -> Node.js Version.
- [ ] **Confirmar manejo de videos en Vercel:** Dado que `ffmpeg` no está instalado en Vercel Serverless, desactivar temporalmente invocación de `signVideoWithFfmpeg` en `/api/media/watermark` o delegar transcodificación a worker externo (Cloudflare Stream / contenedor dedicado).

### C. Base de Datos Turso (Pre-Deploy)
- [ ] **Tomar clon/snapshot de Turso:** `turso db create kontenido-backup-YYYYMMDD --from-db <db-prod>`.
- [ ] **Validar paridad de esquema en staging:** Probar migración generada (`drizzle-kit migrate`) sobre un clon de producción y verificar las 35 tablas + 13 índices + `settings` críticos (`kyc_auto_approve_enabled`, `fallback_usd_ves_rate`, reglas de comisión).
- [ ] **Aplicar migraciones SQL antes de promover código:** Ejecutar `TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... npm run db:migrate` (nunca `db:push` directo en producción).

### D. Variables de Entorno e Integraciones Externas (Vercel Dashboard)
- [ ] **Turso:** `TURSO_DATABASE_URL` (`libsql://...`), `TURSO_AUTH_TOKEN`.
- [ ] **Cloudflare R2:** `R2_ACCOUNT_ID`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_BUCKET_PRIVATE` + regla CORS en `kontenido-media` permitiendo `PUT` desde el dominio productivo para URLs prefirmadas.
- [ ] **Auth & Dominio:** `AUTH_SECRET` y `NEXTAUTH_SECRET` (mismo secreto ≥ 32 bytes), `NEXTAUTH_URL` y `NEXT_PUBLIC_APP_URL` alineados exactamente al dominio canónico (`https://www.kontenido.online`), `AUTH_TRUST_HOST=true`.
- [ ] **Google OAuth:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; verificar en Google Cloud Console el URI exacto `https://www.kontenido.online/api/auth/callback/google`.
- [ ] **Cron & Resend:** `CRON_SECRET` (secreto robusto ≥ 32 bytes), `RESEND_API_KEY`, `RESEND_FROM_EMAIL` (dominio verificado en Resend).

### E. Smoke Tests Post-Deploy
- [ ] Landing `/` y perfil público `/[username]` devuelven `200`, metadatos OG válidos, `robots.txt` y `sitemap.xml` apuntan al dominio canónico.
- [ ] Login con `Credentials` y flujo `Google OAuth` completan sesión y redirección sin error `UntrustedHost`.
- [ ] Subida de imagen (vía `/api/uploads/direct` y `/api/uploads/presigned`) y lectura vía `/api/media/*` funcionan en R2.
- [ ] Solicitud/prueba de envío de correo desde `/admin/correos` registra `SENT` en `email_logs`.
- [ ] `GET /api/cron/payouts` sin header `Authorization` devuelve `401` (y con `Bearer $CRON_SECRET` solo en entorno controlado/staging devuelve `200`).

---

## 6. Plan de Rollback Operativo Paso a Paso

### 6.1 Disparadores de Rollback Inmediato
Activar rollback si tras el despliegue ocurre cualquiera de los siguientes eventos:
1. Errores `500` sostenidos (>1% de peticiones) o fallos `SQLITE_ERROR` (`no such column` / `no such table`) en logs de Vercel.
2. Fallo masivo de autenticación (`/api/auth/*`, `UntrustedHost`, bucles de redirección en `src/middleware.ts`).
3. Corrupción financiera o ejecución indebida de `payouts` / `wallets`.
4. Bloqueo de subidas o exposición indebida de archivos de `kontenido-private`.

### 6.2 Procedimiento de Rollback Paso a Paso

#### Paso 1 — Contención de Tráfico Cron y Acciones Críticas (T+0 min)
1. En **Vercel -> Project Settings -> Environment Variables** (Production):
   - Si el incidente involucra el cron financiero, rotar o invalidar temporalmente `CRON_SECRET` (o pausar el cron en `vercel.json` en hotfix) para impedir ejecuciones programadas mientras se estabiliza.
   - Si el incidente involucra correos masivos defectuosos, pausar globalmente el envío desde `/admin/correos` (`global.enabled = false`) o remover temporalmente `RESEND_API_KEY`.
   - Si el incidente involucra auto-aprobación KYC anómala, fijar `kyc_auto_approve_enabled = "0"` en la tabla `settings` (panel `/admin/kyc` o SQL directo en Turso).

#### Paso 2 — Rollback Instantáneo de Aplicación en Vercel (T+1 a T+3 min)
1. Acceder a **Vercel Dashboard -> Deployments**.
2. Localizar el último deployment marcado como **Ready** anterior al release fallido (`N-1`).
3. Hacer clic en **⋮ -> Instant Rollback** (o **Promote to Production**).
4. **No rotar `AUTH_SECRET` / `NEXTAUTH_SECRET`** durante un rollback normal (rotarlo invalidaría las sesiones JWT activas de todos los usuarios conectados; solo rotar si hubo compromiso de secretos).
5. Si el release `N` modificó variables de entorno incompatibles con `N-1`, revertir dichas variables en **Vercel -> Environment Variables** y ejecutar **Redeploy** sobre `N-1` (Instant Rollback conserva las variables vigentes o requiere redeploy si cambiaron env vars).

#### Paso 3 — Evaluación y Rollback de Base de Datos Turso (T+3 a T+10 min)
Evaluar el tipo de cambio de esquema aplicado en `N`:

- **Escenario A (Migración aditiva compatible — preferido):**
  - Si `N` solo agregó tablas nuevas o columnas nullable/con `DEFAULT`, **NO ejecutar DDL destructivo** en Turso: la versión `N-1` seguirá funcionando sin errores. Registrar la migración como pendiente de limpieza posterior.
- **Escenario B (Migración incompatible con `N-1`, sin pérdida de datos):**
  1. Verificar en staging que el script inverso `drizzle/rollbacks/XXXX_down.sql` es idempotente.
  2. Ejecutar `down.sql` contra Turso:
     ```bash
     turso db shell <nombre-db-prod> < drizzle/rollbacks/XXXX_down.sql
     ```
  3. Eliminar el registro correspondiente de la tabla de control `__drizzle_migrations` si se utilizó `drizzle-kit migrate`.
- **Escenario C (Corrupción de datos, `DROP` accidental o incidente financiero grave):**
  1. Activar modo de contención (desplegar página de mantenimiento o pausar mutaciones críticas).
  2. Promover o restaurar desde el clon point-in-time creado en el pre-deploy:
     ```bash
     # Inspeccionar estado del backup
     turso db show kontenido-backup-YYYYMMDD
     # Obtener nueva URL/token si se hace switch al clon, o restaurar desde backup_pre_release.sql en DB nueva y actualizar TURSO_DATABASE_URL + TURSO_AUTH_TOKEN en Vercel
     turso db tokens create kontenido-backup-YYYYMMDD
     ```
  3. Actualizar `TURSO_DATABASE_URL` y `TURSO_AUTH_TOKEN` en Vercel Environment Variables y redeployar `N-1`.
  4. Conciliar manualmente cualquier transacción legítima (`wallet_transactions`, `payouts`, `purchases`) ocurrida en la ventana entre el backup y el rollback usando `audit_log` y los comprobantes en R2.

#### Paso 4 — Limpieza de Caché y Almacenamiento R2 (T+10 min)
1. Si se sirvieron respuestas erróneas en `/api/media/[...path]` (que emite `Cache-Control: public, max-age=86400`), purgar caché en **Vercel -> Data Cache / CDN Purge Everything**.
2. No eliminar objetos de R2 automáticamente durante el rollback (`temp_chunks/` o archivos nuevos permanecen inertes hasta verificar integridad referencial).

#### Paso 5 — Verificación Post-Rollback (T+12 a T+20 min)
Ejecutar y documentar evidencia en el ticket de incidente antes de cerrar el rollback:
- [ ] **Healthcheck de rutas públicas:** `/`, `/komestible`, `/[username]`, `/sitemap.xml`, `/robots.txt` responden `HTTP 200` sin errores en Vercel Logs.
- [ ] **Integridad de sesión y Middleware:** Login con credenciales y OAuth funcionan; `/admin`, `/panel`, `/cuenta` y `/agencia` aplican RBAC correctamente en `src/middleware.ts`.
- [ ] **Integridad de BD Turso:** Consultar conteos básicos (`users`, `wallets`, `payouts`, `subscriptions`) y verificar que las consultas Drizzle con relaciones (`/admin/usuarios`, `/admin/payouts`) no arrojan `SQLITE_ERROR`.
- [ ] **Integridad financiera y R2:** Confirmar saldo de prueba en `wallets`, visualización de medios en `/[username]` (con `getPresignedDownloadUrl` / `/api/media/*`) y envío de prueba en `/admin/correos`.
- [ ] **Post-Mortem:** Documentar causa raíz, ventana de impacto y correcciones en `docs/10_ROADMAP_Y_ESTADO.md` antes de intentar un nuevo merge a `main`.
