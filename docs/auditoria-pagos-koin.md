# Auditoría de Seguridad Financiera, Pagos y Ledger KOIN — Kontenido.online

**Fecha:** 2026-12-20  
**Alcance:** Sistema de billetera KOIN (`wallets`, `wallet_transactions`), flujos de recarga USDT, compras PPV/VIP/Suscripciones/Chat/Mensajes, liquidación manual y cron semanal (`payouts`), conciliación `balanceKoin` vs `totalEarnedKoin`, control de acceso a medios R2/Watermark, uploads, autenticación/RBAC/Agencias/KYC/Anti-descarga.  
**Verificación post-parche:** `npx tsc --noEmit` (exit `0`) y `./node_modules/.bin/tsx --test --test-reporter=spec tests/ledger-integrity.test.ts` (**8/8 suites en PASS**, `0 fail`, `0 skipped`).

---

## 1. Resumen Ejecutivo

La auditoría línea por línea sobre el backend de Kontenido identificó **fallos críticos de integridad contable, condiciones de carrera (TOCTOU), bypass de paywall/KYC y escalación de privilegios**. Todos los vectores críticos (**P0**) en la capa servidor fueron parcheados de forma limpia sin alterar contratos de UI existentes ni la estructura actual de `src/lib/db/schema.ts`.

### Modelo contable unificado implementado
1. **`balanceKoin` (saldo disponible en billetera)**: refleja la liquidez real disponible del usuario (consumidor o creadora). Se acredita en recargas confirmadas, ventas recibidas y reembolsos de retiros fallidos; se debita atómicamente en compras, suscripciones, chat/mensajes PPV y al solicitar/liquidar retiros.
2. **`totalEarnedKoin` (volumen histórico bruto de la creadora)**: contador estrictamente **monotónico creciente** que acumula exclusivamente ventas generadas como creadora (posts PPV, suscripciones, pases de chat, desbloqueo de mensajes). **Nunca** se resetea ni disminuye tras retiros manuales ni en el cron semanal (preservando la progresión de tramos de comisión en `src/lib/commissions.ts`).
3. **Saldo retirable por creadora (`withdrawableKoin`)**: calculado atómicamente dentro de `getCreatorWithdrawableInTx` (`src/lib/ledger.ts:209`) y expuesto por `getCreatorWithdrawableSummary` (`src/lib/ledger.ts:254`) como:
   $$\text{withdrawableKoin} = \min\Big(\max(0, \text{balanceKoin}),\; \max(0, \text{totalEarnedKoin} - \sum_{\text{status} \neq \text{FAILED}} \text{payouts.grossKoin})\Big)$$
   Esto impide simultáneamente retirar recargas USDT propias sin ventas reales, retirar dos veces el mismo saldo entre retiro manual y cron semanal, o sobregirar la billetera.
4. **Invariante de libro mayor inmutable**: toda operación monetaria insertada como `CONFIRMED` en `wallet_transactions` usa signo consistente (**negativo** en débitos/compras/pases/retiros `CREATOR_PAYOUT`; **positivo** en `TOPUP_USDT`, `CREATOR_EARNING` y `REFUND`), garantizando:
   $$\text{wallets.balanceKoin} \equiv \sum_{\text{status='CONFIRMED'}} \text{wallet\_transactions.amountKoin}$$

---

## 2. Hallazgos Críticos (P0) y Parches Implementados

### P0-01 — Descuadre `balanceKoin` vs `totalEarnedKoin`, doble liquidación y reseteo destructivo en cron semanal
- **Evidencia previa:**
  - Las ventas en `subscribeToCreatorAction`, `buyPostAction`, `purchaseChatAccessAction` y `unlockMessageAction` acreditaban `totalEarnedKoin` / `balanceKoin` de forma inconsistente entre flujos y sin protección atómica de saldo.
  - `requestPayoutAction` en `src/actions/creator.ts` y `GET /api/cron/payouts` en `src/app/api/cron/payouts/route.ts` operaban sin exclusión mutua ni fórmula unificada de saldo retirable; el cron anterior además reseteaba `totalEarnedKoin = 0` tras liquidar (destruyendo el historial para comisiones en `src/lib/commissions.ts`) y carecía de idempotencia por semana ISO.
  - `CRON_SECRET` permitía fallos abiertos o comparaciones no seguras, y no existía flujo de reversión atómica cuando un retiro pasaba a `FAILED`.
- **Parche implementado:**
  - Creación de [`src/lib/ledger.ts`](file:///home/herrera/Descargas/kontenido/src/lib/ledger.ts) con transacciones inmediatas en `runAtomicTx` (`src/lib/ledger.ts:128`), reintentos ante `SQLITE_BUSY`, configuración de WAL (`PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 5000` en `file:`, `src/lib/ledger.ts:84`) e índices únicos parciales (`ensureLedgerIndexes`, `src/lib/ledger.ts:76-91`):
    - `idx_wallet_tx_topup_ref_active` (`TOPUP_USDT` `PENDING`/`CONFIRMED` sobre `lower(trim(reference))`).
    - `idx_purchases_unique_post_buyer` (`POST` `COMPLETED` único por `(buyer_id, item_type, item_id)`).
    - `idx_audit_cron_week` (`entity = 'payouts_cron'` único por semana ISO en `audit_log`).
  - `requestCreatorPayout` (`src/lib/ledger.ts:1226`), `processPayout` (`src/lib/ledger.ts:1449`), `rejectPayout` (`src/lib/ledger.ts:1564`) y `runWeeklyPayouts` (`src/lib/ledger.ts:1683`):
    - Debitan atómicamente `balance_koin` mediante `debitWalletAtomicInTx` (`ROUND(balance_koin, 2) >= amount`, `src/lib/ledger.ts:169`) al crear el retiro manual o corte semanal, insertando registro negativo `CREATOR_PAYOUT` (`CONFIRMED`) y `audit_log`.
    - En `rejectPayout`, la transición condicional `status IN ('PENDING', 'PROCESSING') -> 'FAILED'` reembolsa `grossKoin` a `balanceKoin` y registra `REFUND` positivo + `audit_log`.
    - `runWeeklyPayouts` usa `getIsoWeekWindow` (`src/lib/ledger.ts:1659`), liquida únicamente `summary.withdrawableKoin`, es idempotente por semana (`audit_log.entityId = 'cron_week_<YYYY-Www>'`) y **nunca** disminuye `totalEarnedKoin`.
  - [`src/app/api/cron/payouts/route.ts`](file:///home/herrera/Descargas/kontenido/src/app/api/cron/payouts/route.ts#L8-L54): exige `CRON_SECRET` no vacío (fail-closed `500` si falta), compara con `crypto.timingSafeEqual` (`401` si no coincide) y delega en `runWeeklyPayouts()`.
  - [`src/actions/creator.ts`](file:///home/herrera/Descargas/kontenido/src/actions/creator.ts#L595-L643), [`src/actions/admin.ts`](file:///home/herrera/Descargas/kontenido/src/actions/admin.ts#L791-L860) (incluye nuevo `rejectPayoutAction`) y [`src/app/panel/pagos/page.tsx`](file:///home/herrera/Descargas/kontenido/src/app/panel/pagos/page.tsx#L30-L130) adaptados para usar `getCreatorWithdrawableSummary` y `ledger.ts`.

### P0-02 — Condiciones de carrera (TOCTOU), doble gasto, montos negativos/NaN y falsificación de entradas en Billetera/Comercio/Chat
- **Vectores cerrados:**
  1. **Recargas USDT (`submitTopup`, `confirmTopup`, `rejectTopup`):**
     - Validación estricta de monto finito `validatePositiveFiniteAmount` (`src/lib/ledger.ts:48`), referencia sin espacios (`6-128` chars `[A-Za-z0-9._:/-]+`), `proofKey` perteneciente al usuario (`creators/{id}/` o `topups/{id}/`), y bloqueo de duplicado de TX Hash bajo concurrencia por índice único + consulta dentro de `BEGIN IMMEDIATE` (`src/lib/ledger.ts:311`).
     - `confirmTopup` (`src/lib/ledger.ts:406`) y `rejectTopup` (`src/lib/ledger.ts:518`) verifican rol activo `SUPER_ADMIN` en DB y usan transición condicional `WHERE id = ? AND status = 'PENDING'` (`.returning()`), evitando doble acreditación concurrente o rechazo tras confirmar.
  2. **Compras (`buyVipMembership`, `subscribeToCreator`, `buyPost`, `purchaseChatAccess`, `unlockMessage`):**
     - Todas ejecutan validación de montos finitos, bloqueo de cuentas `SUSPENDED`, prohibición de auto-compra (`buyerId === creatorId`), verificación de estado activo/aprobado (`post.status === "APPROVED"`, `post.isDeleted === 0`, `creator.status !== "SUSPENDED"`), pertenencia estricta de `planId` (`plan.creatorId === creatorId`, `plan.isActive === 1`) y validación de que el comprador sea `senderId` o `receiverId` del mensaje PPV.
     - Débito atómico con `debitWalletAtomicInTx` (impide saldos negativos ante N peticiones simultáneas) y abono simultáneo a `balanceKoin` + `totalEarnedKoin` de la creadora más registro de `CREATOR_EARNING` e `audit_log`.
     - Delegado desde [`src/actions/wallet.ts`](file:///home/herrera/Descargas/kontenido/src/actions/wallet.ts#L11-L69), [`src/actions/commerce.ts`](file:///home/herrera/Descargas/kontenido/src/actions/commerce.ts#L11-L69) y [`src/actions/chat.ts`](file:///home/herrera/Descargas/kontenido/src/actions/chat.ts#L158-L418).
  3. **Envío de mensajes (`sendChatMessageAction`, [`src/actions/chat.ts:207-380`](file:///home/herrera/Descargas/kontenido/src/actions/chat.ts#L207)):**
     - Valida estado no suspendido de emisor/receptor, rango finito de `priceKoin`, filtro anti-contacto externo (`validateNoExternalContact` en `src/actions/chat.ts:286`) y pertenencia de claves `mediaKey` al emisor antes de insertar en `runAtomicTx`.

### P0-03 — IDOR entre creadoras en planes de suscripción y suplantación en endpoints
- **Evidencia:**
  - En `saveSubscriptionPlanAction`, enviar un `planId` ajeno permitía sobrescribir mediante `onConflictDoUpdate` un plan de otra creadora.
- **Parche implementado:**
  - [`src/actions/creator.ts:691-698`](file:///home/herrera/Descargas/kontenido/src/actions/creator.ts#L691-L698): antes del upsert verifica `existingPlan.creatorId === userId`; adicionalmente valida precio finito `> 0 && <= 100_000`, duración entera `1..3650` días y filtro anti-contacto externo.
  - [`src/lib/creatorTarget.ts:17-120`](file:///home/herrera/Descargas/kontenido/src/lib/creatorTarget.ts#L17): `resolveCreatorTarget` consulta el actor real en DB, bloquea `SUSPENDED` (actor y creadora gestionada), exige `agencies.status === "ACTIVE"` para `AGENCY` y retorna `creatorKycStatus` y `actorRole`.
  - [`src/lib/posts.ts:44-165`](file:///home/herrera/Descargas/kontenido/src/lib/posts.ts#L44) (consumido por `createPostAction` y [`src/app/api/posts/route.ts:10-39`](file:///home/herrera/Descargas/kontenido/src/app/api/posts/route.ts#L10)): fuerza `priceKoin = 0` en teasers públicos, restringe rango `0.10..100_000` en PPV, valida propiedad/normalización de cada `mediaKey` (`normalizeSafeMediaKey`), exige KYC aprobado para publicar directamente como `"APPROVED"` (si no, `"PENDING_REVIEW"` salvo `SUPER_ADMIN`) y guarda todo en `runAtomicTx`.

### P0-04 — Bypass total de Paywall, fuga de KYC/chat privados en `/api/media/[...path]`, IDOR en Watermark y RCE en `ffmpeg`
- **Evidencia:**
  - `GET /api/media/[...path]` servía cualquier objeto de `BUCKETS.MEDIA` sin autenticar sesión, sin verificar entitlements (`purchases`, `subscriptions`, `chat_passes`, `messages.is_unlocked`) y con `Cache-Control: public`. (Adicionalmente se detectó y eliminó un directorio duplicado `%5B...path%5D` creado por codificación URI de rutas durante la edición).
  - `POST /api/media/watermark` permitía solicitar firma sobre cualquier `key` de otro usuario con `username` arbitrario; `signVideoWithFfmpeg` usaba `exec` con concatenación en shell (**inyección de comandos / RCE**).
- **Parches implementados:**
  - [`src/lib/mediaAuth.ts`](file:///home/herrera/Descargas/kontenido/src/lib/mediaAuth.ts):
    - `normalizeSafeMediaKey` (`line 33`): rechaza `..`, `\\`, caracteres de control, null bytes y claves malformadas.
    - `isForbiddenPrivateKey` (`line 63`): bloquea siempre acceso vía `/api/media/*` a rutas `kyc/`, `topups/` o fuera de prefijos reconocidos.
    - `authorizeMediaAccess` (`line 98`): evalúa `mediaAssets`/`posts` (`isDeleted = 0`, `status = 'APPROVED'`, `isPublicTeaser`, `priceKoin === 0`, compra individual `POST` `COMPLETED` o suscripción activa `ACTIVE` con `endsAt > now`), `messageMedia`/`messages` (solo emisor, receptor si `priceKoin === 0 || isUnlocked === 1`, o `SUPER_ADMIN`), `profiles` (`avatarKey`/`bannerKey` públicos salvo dueño/admin), `komestiblePhotos` (usuarios autenticados no suspendidos) y soporte de agencia activa para sus creadoras gestionadas.
    - `authorizeWatermarkRequest` (`line 346`): valida propiedad del archivo y fuerza `targetUsername` real del dueño/agencia o formato estricto `/^[a-z0-9_]{3,30}$/`.
  - [`src/app/api/media/[...path]/route.ts:26-104`](file:///home/herrera/Descargas/kontenido/src/app/api/media/%5B...path%5D/route.ts#L26): exige `authorizeMediaAccess`, bloquea rendering inline de `image/svg+xml`, `text/html`, `application/xml`, etc. (forzando `application/octet-stream` + `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`) y aplica `Cache-Control: private, no-store` en activos privados.
  - [`src/app/api/media/watermark/route.ts:21-100`](file:///home/herrera/Descargas/kontenido/src/app/api/media/watermark/route.ts#L21): autentica usuario en DB (no suspendido) y valida `authorizeWatermarkRequest`.
  - [`src/lib/watermarkServer.ts:163-191`](file:///home/herrera/Descargas/kontenido/src/lib/watermarkServer.ts#L163): reemplaza `exec` de shell por `execFile("ffmpeg", [...])` eliminando inyección de comandos, y valida `sanitizeWatermarkUsername`.
  - [`src/lib/r2/uploads.ts:56-160`](file:///home/herrera/Descargas/kontenido/src/lib/r2/uploads.ts#L56) + [`src/app/api/uploads/direct/route.ts`](file:///home/herrera/Descargas/kontenido/src/app/api/uploads/direct/route.ts#L56) + [`src/app/api/uploads/presigned/route.ts`](file:///home/herrera/Descargas/kontenido/src/app/api/uploads/presigned/route.ts#L12): rechazan `SUSPENDED` en DB, bloquean MIME peligrosos (`image/svg+xml`, HTML), restringen PDFs a categoría `kyc`, validan `sizeBytes > 0` y acotan rutas R2 al `userId` autenticado.

### P0-05 — Escalación de privilegios, auto-reactivación desde `SUSPENDED`, bypass de KYC/+18 y Account Takeover OAuth
- **Parches implementados:**
  1. **NextAuth / OAuth / JWT ([`src/auth.ts`](file:///home/herrera/Descargas/kontenido/src/auth.ts), [`src/auth.config.ts`](file:///home/herrera/Descargas/kontenido/src/auth.config.ts), [`src/lib/session.ts`](file:///home/herrera/Descargas/kontenido/src/lib/session.ts)):**
     - Deshabilitado `allowDangerousEmailAccountLinking: false` (`src/auth.ts:92`), validación obligatoria de `googleProfile.email_verified === true` (`src/auth.ts:105`) y bloqueo de login Google para cuentas `SUPER_ADMIN` con `passwordHash` (`src/auth.ts:112`).
     - Eliminados campos privilegiados manipulables por el cliente en `trigger === "update"` (`src/auth.config.ts:34`).
     - Lookup de `getCurrentDbUser` (`src/lib/session.ts:13`) y `jwt` callback (`src/auth.ts:306`) priorizando `eq(users.id, idLookup)` sin mezclar con `or(email, id)`.
  2. **Auto-desuspensión y promoción ilegal de rol ([`src/actions/roleMode.ts`](file:///home/herrera/Descargas/kontenido/src/actions/roleMode.ts), [`src/app/panel/layout.tsx`](file:///home/herrera/Descargas/kontenido/src/app/panel/layout.tsx)):**
     - `activateCreatorModeAction` (`src/actions/roleMode.ts:38`) y `switchToConsumerModeAction` (`src/actions/roleMode.ts:161`) bloquean cuentas `SUSPENDED` en DB (cerrando auto-reactivación), y `activateCreatorModeAction` preserva estado `PENDING` si `kycStatus !== "APPROVED"` (`line 68`); `switchToConsumerModeAction` bloquea también retiros en `PROCESSING` (`line 178`). Igual protección aplicada en `upgradeToCreatorAction` (`src/app/panel/layout.tsx:52-63`).
  3. **Agencias ([`src/actions/agency.ts`](file:///home/herrera/Descargas/kontenido/src/actions/agency.ts)):**
     - `createAgencyForUserAction` (`line 38`) bloquea cuentas `SUSPENDED` y roles no autorizados (impidiendo que un `CONSUMER` se auto-promueva a `AGENCY` activa), y exige `agency.status === "ACTIVE"` en configuración/creación.
     - `createAgencyCreatorAction` (`line 184`) crea creadoras gestionadas en `status: "PENDING"`, `kycStatus: "NONE"`, `isPublished: 0` (cerrando bypass de verificación +18/KYC), dejando registro en `auditLog`.
  4. **KYC fail-safe ([`src/actions/kyc.ts`](file:///home/herrera/Descargas/kontenido/src/actions/kyc.ts), [`src/lib/db/initKomestible.ts`](file:///home/herrera/Descargas/kontenido/src/lib/db/initKomestible.ts), [`src/app/admin/kyc/page.tsx`](file:///home/herrera/Descargas/kontenido/src/app/admin/kyc/page.tsx)):**
     - `kyc_auto_approve_enabled` cambia su valor por defecto a `"0"` (`src/lib/db/initKomestible.ts:137`) y su evaluación exige estrictamente `autoSettingRow?.value === "1"` (`src/actions/kyc.ts:234`, `src/app/admin/kyc/page.tsx:28`).
     - `submitKycAction` (`src/actions/kyc.ts:153-298`) ignora señales OCR enviadas por el cliente y envía la solicitud a revisión manual (`PENDING`) validando claves R2 y bloqueando `SUSPENDED`.
  5. **Admin & Anti-descarga ([`src/actions/admin.ts`](file:///home/herrera/Descargas/kontenido/src/actions/admin.ts), [`src/actions/interactions.ts`](file:///home/herrera/Descargas/kontenido/src/actions/interactions.ts), [`src/app/api/security/infraction/route.ts`](file:///home/herrera/Descargas/kontenido/src/app/api/security/infraction/route.ts)):**
     - `requireSuperAdmin()` (`src/actions/admin.ts:36-48`) valida en DB `role === "SUPER_ADMIN" && status === "ACTIVE"`. `saveVipMembershipAction` y `toggleUserSuspensionAction` añaden validación de rangos y `audit_log`.
     - `POST /api/security/infraction` (`src/app/api/security/infraction/route.ts:20-93`) consulta `dbUser` real (en lugar de confiar solo en JWT cacheado), sanea `detectedAction`, valida FKs `postId`/`mediaAssetId` y ejecuta la suspensión + `audit_log` dentro de `runAtomicTx`.
     - `toggleProfileLikeAction` (`src/actions/interactions.ts:31-34`) bloquea actores y perfiles `SUSPENDED`.

---

## 3. Suite de Pruebas de Integridad Financiera

Archivo ejecutado: [`tests/ledger-integrity.test.ts`](file:///home/herrera/Descargas/kontenido/tests/ledger-integrity.test.ts) sobre una base SQLite/LibSQL temporal aislada usando el esquema exacto `src/lib/db/schema.ts` vía `pushSQLiteSchema`:

| Caso | Escenario verificado | Estado |
|---|---|---|
| **1. `submitTopup`** | Rechazo de montos `<= 0`/NaN/Infinity/micros, referencias inválidas, `proofKey` ajena y carrera concurrente de 5 requests con mismo TX Hash (solo 1 `PENDING`) | **PASS** |
| **2. `confirmTopup` & `rejectTopup`** | TOCTOU en 5 confirmaciones simultáneas (solo 1 acredita), imposibilidad de rechazar tras confirmar, conciliación `balanceKoin === SUM(CONFIRMED)` | **PASS** |
| **3. `buyPost`** | Bloqueo de posts no aprobados o eliminados, auto-compra, débito atómico al comprador + acreditación simultánea (`balanceKoin` + `totalEarnedKoin`) a creadora, prevención de doble gasto concurrente (`idx_purchases_unique_post_buyer`) | **PASS** |
| **4. `subscribeToCreator`** | Rechazo de `planId` inexistente o de otra creadora, prevención de doble cobro en 5 requests concurrentes, abono correcto al creador | **PASS** |
| **5. `purchaseChatAccess` & `unlockMessage`** | Idempotencia en pase de chat activo, rollback completo ante saldo insuficiente, prohibición de acceso a mensaje privado por un tercero, cero doble cobro concurrente en PPV | **PASS** |
| **6. `buyVipMembership`** | Compras concurrentes con saldo exacto para 1 membresía impiden saldo negativo (1 éxito, resto saldo insuficiente) | **PASS** |
| **7. Conciliación retiros + Cron + `CRON_SECRET`** | Carrera de 5 retiros manuales de 60 KOIN (solo 1 pasa, `totalEarnedKoin` permanece intacto), rechazo fail-closed (`500` sin `CRON_SECRET`, `401` con token inválido), cron semanal liquida saldo retirable restante (`40` KOIN sin resetear `totalEarnedKoin`), segunda ejecución en la misma semana ISO es idempotente (`alreadyExecuted: true`, `payoutsCreated: 0`), `processPayout` concurrente solo marca `PAID` una vez y `rejectPayout` reembolsa atómicamente con `REFUND` positivo manteniendo `balanceKoin === SUM(CONFIRMED)` | **PASS** |
| **8. `authorizeMediaAccess` & `authorizeWatermarkRequest`** | Bloqueo de rutas `kyc/` y traversal `..`, cierre de paywall para no compradores (`403`), acceso tras compra/suscripción, privacidad de media en chat PPV (bloqueado a terceros y antes del desbloqueo), y prevención de IDOR / spoofing en watermark | **PASS** |

Comandos ejecutados tras el último cambio en código:
```bash
./node_modules/.bin/tsx --test --test-reporter=spec tests/ledger-integrity.test.ts && npx tsc --noEmit
```
Resultado observado: `tests 8 | pass 8 | fail 0 | skipped 0 | duration_ms 1712.67` y `npx tsc --noEmit` con código de salida `0`.

---

## 4. Hallazgos Pendientes (P1 / P2 — Requieren UI o Migración Formal de Esquema)

| Prioridad | Ubicación / Área | Descripción y Recomendación |
|---|---|---|
| **P1** | [`src/app/[username]/page.tsx:230,472-476`](file:///home/herrera/Descargas/kontenido/src/app/%5Busername%5D/page.tsx#L230) | La consulta de posts filtra `isDeleted = 0` sin restringir `status = 'APPROVED'` (para visitantes no dueños/admin), y genera URL prefirmada de 60s para `firstMedia.originalKey` antes de comprobar `isUnlocked` (aunque no la renderiza en JSX bloqueado). Filtrar `status = 'APPROVED'` para visitantes y solo firmar `originalKey` cuando `isUnlocked === true`. |
| **P1** | [`src/app/page.tsx:336-455`](file:///home/herrera/Descargas/kontenido/src/app/page.tsx#L336) | Los listados del directorio principal consultan `role = 'CREATOR'` sin filtrar `status = 'ACTIVE'` / `ne(status, 'SUSPENDED')` ni `isPublished = 1`. |
| **P1** | [`src/components/AdminPayoutsList.tsx:262`](file:///home/herrera/Descargas/kontenido/src/components/AdminPayoutsList.tsx#L262) | El backend ya expone [`rejectPayoutAction`](file:///home/herrera/Descargas/kontenido/src/actions/admin.ts#L843) para revertir retiros `PENDING`/`PROCESSING`, pero la UI administrativa aún no muestra botón de rechazo/reembolso ni acción para retiros en estado `PROCESSING`. |
| **P1** | [`src/actions/auth.ts:119-126`](file:///home/herrera/Descargas/kontenido/src/actions/auth.ts#L119) y registro email | El registro tradicional con credenciales no exige verificación por token de correo antes de permitir autenticación; aunque se cerró `allowDangerousEmailAccountLinking`, se recomienda añadir verificación de email (`emailVerified`) obligatoria. |
| **P1** | [`src/app/agencia/page.tsx`](file:///home/herrera/Descargas/kontenido/src/app/agencia/page.tsx) | La ruta de página permite renderizar el onboarding aunque el usuario autenticado tenga rol `CONSUMER`/`CREATOR` (bloqueado ya en `createAgencyForUserAction`, pendiente redirección en Server Component). |
| **P1** | [`src/middleware.ts:26-65`](file:///home/herrera/Descargas/kontenido/src/middleware.ts#L26) | El middleware omite `/api/*`; todo endpoint API nuevo que se añada en el futuro debe validar sesión y estado real `users.status !== 'SUSPENDED'` en servidor/DB (tal como ya hacen `/api/media/*`, `/api/uploads/*`, `/api/posts` y `/api/security/infraction`). |
| **P2** | [`src/lib/db/schema.ts`](file:///home/herrera/Descargas/kontenido/src/lib/db/schema.ts) / Drizzle Migrations | Actualmente el repositorio carece de carpeta `drizzle/` de migraciones versionadas y los índices únicos críticos del ledger (`idx_wallet_tx_topup_ref_active`, `idx_purchases_unique_post_buyer`, `idx_audit_cron_week`) se crean idempotente en tiempo de ejecución mediante `ensureLedgerIndexes`. Conviene versionarlos en `schema.ts` + migración Drizzle y añadir una columna separada `earned_balance_koin` para desacoplar saldo recargado de saldo retirable por ventas a nivel de esquema. |
| **P2** | Verificación KYC en servidor | `kyc_auto_approve_enabled` quedó en modo fail-safe (`"0"`, revisión manual obligatoria). Si se desea auto-aprobación real +18 en el futuro, debe integrarse un proveedor KYC externo en servidor con validación de firma/webhook (nunca campos OCR del `FormData` del cliente). |
