# KONTENIDO.ONLINE — Growth Playbook 14 Días & Acquisition Engine

> **Alcance operativo:** Documento accionable de adquisición, viralidad y captación B2B/B2C alineado 1:1 con el stack real de Kontenido (`Next.js App Router`, `Drizzle/Turso`, `Cloudflare R2`, `KOIN 1:1 USDT`, `DolarAPI Paralelo`, `KOMESTIBLE/KOINCIDEN`, módulo `/agencia`).
> **Herramienta ejecutable compañera:** [`scripts/growth/campaign-tools.ts`](../scripts/growth/campaign-tools.ts) (`npx tsx scripts/growth/campaign-tools.ts`).

---

## 0. Auditoría Técnica de Adquisición (Estado Real del Repositorio)

Verificación directa sobre `src/`:

| Componente | Estado actual en `src/` | Impacto en Growth & Atribución |
|---|---|---|
| Captura de UTMs / Referidos | **Inexistente** (`rg "utm_\|referral\|ref=" src/` = 0 parámetros de tracking). [`src/app/registro/page.tsx`](../src/app/registro/page.tsx) solo lee `?rol=` / `?role=` / `?tipo=` y guarda cookies `intended_role` e `intended_country`. | **Prioridad 1:** usar el esquema UTM+`ref` estricto desde el Día 1 en enlaces externos y aplicar la especificación de captura de la Sección 5. |
| Catálogo y Umbral Social Proof | [`src/app/page.tsx`](../src/app/page.tsx) lista `users.role = 'CREATOR'` descendente por fecha. La sección **"Perfiles con Más Favoritos"** se activa solo cuando `totalCreatorRecords > 20`. | **Hito crítico Día 5:** superar los **21 perfiles de creadoras** publicados para desbloquear el carrusel social proof en el Home. |
| SEO & Link-in-Bio | [`src/app/[username]/page.tsx`](../src/app/[username]/page.tsx) genera OpenGraph/Twitter Card dinámica con avatar/banner y precio en KOIN. [`src/app/sitemap.ts`](../src/app/sitemap.ts) indexa solo `role = 'CREATOR' AND status = 'ACTIVE'`. | Cada creadora con KYC aprobado (`ACTIVE`) entra al `sitemap.xml` y tiene preview nativa al compartir en WhatsApp, X y Telegram. |
| Filtro Anti-Fuga | [`src/lib/contentFilter.ts`](../src/lib/contentFilter.ts) bloquea teléfonos (`+58`, `0412`–`0426`), correos, URLs externas (salvo `kontenido.online`) y menciones a WhatsApp/Telegram/IG/TikTok/OF/Zelle/PayPal en bios, posts, planes y chats. | Toda adquisición es **inbound** hacia `kontenido.online/<username>` o `/registro`; la retención de pagos queda blindada dentro de KOIN. |
| Funnel Gratuito Viral | [`src/actions/komestible.ts`](../src/actions/komestible.ts) (`KOMESTIBLE` + `KOINCIDEN`) permite subir hasta 6 fotos gratis, valorar 1–5, chatear gratis tras match mutuo y convertir de `CONSUMER` a `CREATOR` en 1 clic (`promoteToCreatorFromKomestibleAction`). | Motor de adquisición **Zero-CAC**: usuarios entran gratis, validan demanda con Likes/Notas y escalan a creadoras monetizadas. |
| Brecha Técnica Agencia Payout | [`docs/09_AGENCIAS.md`](./09_AGENCIAS.md) define `agencies.commission_pct` (`10.0%` por defecto) descontado del payout del creador, pero `requestPayoutAction` ([`src/actions/creator.ts`](../src/actions/creator.ts)) y [`src/lib/commissions.ts`](../src/lib/commissions.ts) aún solo calculan el tramo de plataforma. | Operar liquidaciones de agencia con la calculadora de [`campaign-tools.ts`](../scripts/growth/campaign-tools.ts) hasta cablear el split en `payouts`. |

---

## 1. Paquetes de Captación B2C (Creadoras) & B2B (Agencias)

### 1.1 Paquete B2C-VE: "De Cero a Primer Cobro en PagoMóvil o USDT en 48h" (Creadora Venezuela)

Diseñado para creadoras venezolanas con bloqueo de Stripe/OnlyFans o pérdida por tasas bancarias oficiales.

**Flujo de Onboarding Asistido (7 pasos verificados contra `/panel`):**
1. **Registro con Rol y País:** Enviar link rastreado `/registro?rol=creador&utm_...&ref=...`. Seleccionar país `🇻🇪 Venezuela` (`country = "VE"`), `@username` limpio (será su link en bio `kontenido.online/<usuario>`) y fecha de nacimiento `+18`.
2. **Identidad e Intereses KOMESTIBLE (`/panel/perfil?completar=1`):** Completar identidad (`MUJER` / `HOMBRE` / `PAREJA` / `TRANSGENERO`), intereses (`interestedIn`), subir **Avatar**, **Banner** y **Bio** (sin teléfonos, `@` ni links externos por `validateNoExternalContact`). Definir `subscriptionPriceKoin` inicial sugerido: **10 a 15 KOIN**.
3. **Verificación KYC Express (`/panel/kyc`):** Subir frente de cédula venezolana + reverso + selfie sosteniendo cédula mediante `CedulaOcrScanner`.
   - *Criterio de auto-aprobación instantánea (`src/actions/kyc.ts`):* OCR lee fecha de nacimiento `>= 18` coincidente con la declarada, ID legible (`>= 5` caracteres), confianza OCR `>= 45%` + marcadores/MRZ, 3 imágenes íntegras distintas y cédula no vinculada a cuenta `SUSPENDED`. Si falla algún parámetro, pasa a revisión manual en `/admin/kyc`.
4. **Firma de Contrato Digital (`/panel/contrato`):** Aceptación electrónica v1.0 (`signContractAction`) con nombre completo y cédula.
5. **Configuración de Cobros (`/panel/pagos`):** Dar de alta al menos 2 métodos en `payment_methods`:
   - `PAGOMOVIL` o `BANK_TRANSFER` (cualquiera de los **30 bancos Sudeban** en tabla `banks`) → liquida en **Bs. a tasa Paralelo en tiempo real** (`ve.dolarapi.com/v1/dolares/`).
   - `BINANCE` o `USDT_WALLET` (TRC20/BEP20/ERC20/POLYGON/SOLANA) → liquida en USDT (`1 KOIN = 1 USDT`).
   - *Mínimo de retiro:* **5.00 KOIN** (`requestPayoutAction`).
6. **Arquitectura de Oferta (`/panel/suscripciones`, `/panel/nuevo`, `/panel/mensajes`):**
   - Crear **3 planes de suscripción** escalonados (ej.: *30 días = 12 KOIN*, *90 días = 30 KOIN*, *180 días = 55 KOIN*).
   - Publicar **1 muestra gratuita** (`isPublicTeaser = 1`) + **3 posts exclusivos de suscripción** (`priceKoin = 0`) + **1 pack PPV individual** (`priceKoin = 8–20 KOIN`).
   - Fijar pase de chat (`chatPriceKoin = 5 KOIN`, `chatDurationHours = 168`) y enviar mensajes PPV bloqueados dentro del chat privado.
7. **Semilla Orgánica en KOMESTIBLE (`/komestible`):** Subir **3 fotos** gratuitas en `KOMESTIBLE` (con `caption` llamativo sin contacto externo) para captar Likes, calificaciones 1–5 y convertir tráfico gratuito a `kontenido.online/<usuario>`.

---

### 1.2 Paquete B2C-INTL: "Creadora Global / Creadora IA 100% USDT"

Dirigido a creadoras de Colombia, México, Argentina, España, EE. UU. o perfiles **IA declarados** (`profiles.is_ai_generated = 1`, badge visible en catálogo y perfil).

- **Registro:** `/registro?rol=creador` eligiendo país internacional (`CO`, `MX`, `AR`, `ES`, `US`, `OTHER`).
- **KYC:** Pasaporte o documento nacional (el motor OCR valida MRZ ICAO `ocrMrzValid` o marcadores).
- **Cobro Directo:** 100% en `BINANCE` o `USDT_WALLET` sin conversión a bolívares (`1 KOIN = 1 USDT`, mínimo de retiro `5.00 KOIN`).
- **Posicionamiento:** En perfiles IA, activar transparencia `isAiGenerated = 1` desde el perfil para evitar rechazos de moderación y destacar en el catálogo.

---

### 1.3 Paquete B2B-AGENCY: Propuesta Comercial y Onboarding para Agencias (`/agencia`)

#### Ventajas Técnicas Reales para el Pitch B2B
1. **Panel Multi-Perfil sin fricción operativa (`/agencia` y `/agencia/creadoras/[id]`):** Una sola cuenta `AGENCY` crea y administra múltiples perfiles de creadoras (`Mujer`, `Hombre`, `Pareja`, `Transgénero`) desde un dashboard consolidado, operando perfil, publicaciones con respaldo en R2, 3 planes de suscripción, tarifas de chat y mensajería PPV 1-a-1 mediante `resolveCreatorTarget` sin duplicar cuentas ni contraseñas.
2. **Badge Distintivo de Agencia en Todo el Catálogo (`badgeText`, `badgeColor`, `showBadge`):** Cada perfil representado luce el badge degradado de la agencia tanto en las tarjetas del Home (`/`) como en la cabecera de su perfil público (`/[username]`), con 5 estilos nativos (`Índigo & Rosa VIP`, `Dorado Elite`, `Esmeralda & Cian`, `Fucsia Neón`, `Obsidiana & Violeta`).
3. **Publicación Inmediata de Talento (`createAgencyCreatorAction`):** Al estar la agencia `ACTIVE`, cada nuevo perfil creado dentro del panel nace publicado (`isPublished = 1`, `status = "ACTIVE"`), listo para facturar desde el minuto 1.
4. **Cobro en Venezuela (PagoMóvil / 30 Bancos a Paralelo DolarAPI) o Cripto Global (Binance / USDT):** Resuelve el cuello de botella financiero de las agencias venezolanas y mixtas.
5. **Comisión Configurable (`agencies.commissionPct`):** Arranca en **10.0%** por defecto sobre el payout de la creadora (`docs/09_AGENCIAS.md`), mientras la comisión de plataforma baja de **20% → 15% → 10%** por volumen acumulado de cada perfil (`src/lib/commissions.ts`).

#### Niveles de Paquete B2B (Captación Primeros 14 Días)

| Nivel B2B | Tamaño Cartera | Beneficios de Activación Asistida (Sprint 14D) | Meta Mensual Bruta Estimada | Ingreso Agencia (`10%` s/payout) |
|---|---|---|---|---|
| **Starter Agency** | 3 a 5 perfiles | Onboarding asistido 1-a-1 en `/agencia`, diseño de `badgeText` + copy de bio anti-fuga, 1 sesión de auditoría de precios (`10–15 KOIN` sub + `5 KOIN` chat). | 600 – 1,200 KOIN | **48 – 102 KOIN/mes** |
| **Scale Agency** | 6 a 15 perfiles | Todo Starter + carga guiada de primeros 3 posts/perfil + kit de enlaces UTM por modelo + prioridad en revisión de contenido/retiros. | 1,800 – 4,500 KOIN | **153 – 396 KOIN/mes** |
| **Studio Partner** | 16+ perfiles | Todo Scale + soporte directo operativo para migración desde OF/Telegram, parametrización de `commissionPct` personalizada con `SUPER_ADMIN`, seguimiento semanal de nivel 31–61+. | 6,000+ KOIN | **510 – 540+ KOIN/mes** |

#### Plantilla de Propuesta Comercial B2B (Lista para Enviar por WhatsApp / DM / Email)

```text
Asunto / Apertura: Monetiza tus modelos en Venezuela y Global (PagoMóvil a Paralelo o USDT) desde un solo panel — KONTENIDO

Hola [Nombre / Agencia],

Estamos activando el primer bloque de Agencias Aliadas en KONTENIDO.online y vimos el trabajo de [Nombre Agencia] con talento en [ciudad / red].

¿Qué resuelve KONTENIDO para tu agencia desde hoy?
1. Cero bloqueos de cobro: tus fans recargan en USDT (1 KOIN = 1 USDT) y tú o tus modelos liquidan directo en PagoMóvil / 30 bancos de Venezuela a tasa Paralelo en tiempo real (DolarAPI) o en Binance / Wallet USDT.
2. Un solo panel multi-perfil (/agencia): creas perfiles, subes fotos/videos, configuras hasta 3 planes de suscripción, cobras por pase de chat (ej. 5 KOIN / 7 días) y envías PPV privados desde un único workspace (/agencia/creadoras/[id]).
3. Branding de tu agencia en todo el catálogo: badge personalizado con el nombre y color de tu agencia visible en el directorio principal y en cada perfil público (kontenido.online/<modelo>).
4. Comisión de plataforma decreciente por nivel: 20% inicial (Nv 0–30), baja a 15% (Nv 31–60) y llega a solo 10% (Nv 61–100), manteniendo tu 10% de comisión de agencia configurable.
5. Seguridad total: contenido servido desde R2 privado con URLs de 60s–900s, marca de agua y suspensión automática ante intentos de descarga no autorizada.

Te ofrezco activación asistida hoy para subir tus primeros [3/5] perfiles en menos de 30 minutos:
👉 Registra tu agencia aquí: [PEGAR_URL_CON_UTM_Y_REF_GENERADA_CON_CAMPAIGN_TOOLS]

Si me confirmas por aquí, te paso el checklist de alta y te ayudamos a configurar el badge y los precios de tus primeras modelos hoy mismo.
```

---

## 2. Calculadora y Tabla Real de Reparto (`src/lib/commissions.ts` + `agencies.commissionPct`)

### Reglas Exactas en Código
- **Progresión de Nivel por Volumen (`getCreatorCommissionTier`):**
  - `earnedLevel = Math.min(100, Math.floor(Math.max(0, totalEarnedKoin) / 25))` (**1 nivel por cada 25 KOIN** acumulados).
  - `currentLevel = Math.min(100, Math.max(creatorLevel ?? 0, earnedLevel))` (respeta asignación superior manual de `SUPER_ADMIN`).
- **Tramos por Defecto (`DEFAULT_COMMISSION_RULES`):**
  - **Tramo 1 (Nivel 0–30 | 0–774 KOIN acumulados):** `20%` comisión plataforma.
  - **Tramo 2 (Nivel 31–60 | 775–1,524 KOIN acumulados):** `15%` comisión plataforma.
  - **Tramo 3 (Nivel 61–100 | ≥1,525 KOIN acumulados):** `10%` comisión plataforma.
- **Comisión de Agencia (`agencies.commissionPct` = 10% por defecto):**
  - Según `docs/09_AGENCIAS.md`, se descuenta del payout del creador (`agencyCut = payoutBeforeAgencyKoin * (commissionPct / 100)`).

### Tabla Real Verificada con `npx tsx scripts/growth/campaign-tools.ts`
*(Tasa de referencia fallback de `src/lib/dolarapi.ts`: `1,030.88 Bs./USDT`; `1 KOIN = 1 USDT`)*

| Escenario | Nivel / Tramo | Bruto (KOIN) | Fee Plataforma | Payout Base (KOIN) | Agencia (`10%` s/payout) | Neto Creadora (KOIN / USDT) | Neto Creadora (VES @ 1.030,88) | Retención Real Creadora |
|---|---|---|---|---|---|---|---|---|
| **Tramo 1 — Independiente** | Nv 4 (100 KOIN hist.) | 100.00 | 20% (20.00) | 80.00 | 0.00 | **80.00** | **Bs. 82.470,40** | **80.0%** |
| **Tramo 1 — Con Agencia** | Nv 4 (100 KOIN hist.) | 100.00 | 20% (20.00) | 80.00 | 8.00 (Bs. 8.247,04) | **72.00** | **Bs. 74.223,36** | **72.0%** |
| **Tramo 2 — Independiente** | Nv 36 (900 KOIN hist.) | 250.00 | 15% (37.50) | 212.50 | 0.00 | **212.50** | **Bs. 219.062,00** | **85.0%** |
| **Tramo 2 — Con Agencia** | Nv 36 (900 KOIN hist.) | 250.00 | 15% (37.50) | 212.50 | 21.25 (Bs. 21.906,20) | **191.25** | **Bs. 197.155,80** | **76.5%** |
| **Tramo 3 — Independiente** | Nv 68 (1,700 KOIN hist.) | 1,000.00 | 10% (100.00) | 900.00 | 0.00 | **900.00** | **Bs. 927.792,00** | **90.0%** |
| **Tramo 3 — Con Agencia** | Nv 68 (1,700 KOIN hist.) | 1,000.00 | 10% (100.00) | 900.00 | 90.00 (Bs. 92.779,20) | **810.00** | **Bs. 835.012,80** | **81.0%** |

#### Simulación Cartera B2B de 5 Perfiles (`Velvet Models VIP`, `commissionPct = 10%`)
Con 5 creadoras facturando `400 + 250 + 180 + 120 + 80 = 1,030.00 KOIN/mes`:
- Fee Plataforma agregado: **153.50 KOIN**
- Ingreso neto Agencia: **87.65 KOIN / USDT** (**Bs. 90.356,63**)
- Neto acumulado Creadoras: **788.85 KOIN / USDT**

> **Comando para recalcular con tasa DolarAPI en vivo en cualquier momento:**
> `npx tsx scripts/growth/campaign-tools.ts --mode=payout --gross=250 --earned=900 --agency=10 --live-rate --country=VE`

---

## 3. Matriz de Ganchos Cortos (TikTok / Reels / Shorts / X)

> **Regla de cumplimiento:** En videos/posts públicos de TikTok/IG/YouTube evitar palabras prohibidas por el algoritmo de la red de origen; llevar la promesa a **monetización directa, suscripciones, comunidad VIP y pagos sin bloqueos en Venezuela / USDT**. El link de destino siempre incluye UTMs + `ref`.

| ID | Canal / Formato | Segmento Objetivo | Gancho (0–3s) | Prueba de Valor (3–18s en pantalla) | CTA Directo (18–25s) | `utm_content` |
|---|---|---|---|---|---|---|
| **H01** | TikTok / Reel (22s) | Creadora VE | *"Si vendes contenido en Venezuela y pierdes dinero cambiando saldo o con cuentas bloqueadas, mira esto."* | Grabación de `/panel/pagos`: mostrar `1 KOIN = 1 USDT` + cálculo automático a PagoMóvil en Bs. a tasa Paralelo de DolarAPI (30 bancos nacionales). | *"Abre tu perfil en 2 minutos con el link de mi bio y cobra desde 5 KOIN."* -> `/registro?rol=creador` | `hook_pagomovil_01` |
| **H02** | TikTok / Short (20s) | Creadora VE / Intl | *"¿Tu plataforma actual te quita el 20% para siempre y además te retiene los dólares?"* | Mostrar tabla de niveles de `/panel/pagos`: empiezas en 20%, subes cada 25 KOIN hasta bajar a **15%** y luego **10% de comisión** (te quedas el **90%**). | *"Mientras más vendes, menos pagas. Regístrate en KONTENIDO."* -> `/registro?rol=creador` | `hook_comision_10pct_02` |
| **H03** | Reel / TikTok (25s) | Creadora con miedo a filtraciones | *"Por esto dejé de vender packs por Telegram/WhatsApp y me pasé a link protegido."* | Mostrar `/[username]` con candado + blur, marca de agua `KONTENIDO` inferior derecha y alerta de suspensión por inspección/descarga (`download_infractions`). | *"Vende tus fotos y packs con protección anti-descargas en kontenido.online/<tu_nombre>."* -> `/registro?rol=creador` | `hook_antidescargas_03` |
| **H04** | X (Thread + Video 15s) | Creadora VE & Diáspora | *"Tu propio link `kontenido.online/tu_usuario` con vista previa VIP al compartirlo en X o WhatsApp."* | Captura real de tarjeta OpenGraph de `/[username]` al pegar el link en X/WhatsApp + botones de Chat Pago (`5 KOIN / 7 días`) y 3 planes de suscripción. | *"Reserva tu `@usuario` antes que lo tomen."* -> `/registro?rol=creador` | `hook_linkinbio_og_04` |
| **H05** | TikTok / Reel (20s) | Creadoras nuevas sin audiencia | *"¿No tienes seguidores todavía? Esta sección gratuita te trae tráfico sin pagar anuncios."* | Screen-record de `/komestible`: subir foto gratis -> recibir notas 1–5 🔥 y Likes ❤️ -> match en `/koinciden` -> botón **"Perfilarme como Creadora"**. | *"Sube 3 fotos gratis en KOMESTIBLE hoy y convierte tus Likes en suscriptores."* -> `/komestible` | `hook_komestible_05` |
| **H06** | Short / X (22s) | Creadora IA (`isAiGenerated`) | *"¿Creas modelos con Inteligencia Artificial y te cierran cuentas por no etiquetarlas?"* | Mostrar badge nativo **"Inteligencia Artificial (IA)"** en `HomePage` y aviso de transparencia en `/[username]` + cobro 100% directo en USDT. | *"Monetiza tu proyecto IA legalmente y cobra en USDT desde cualquier país."* -> `/registro?rol=creador` | `hook_creador_ia_06` |
| **H07** | TikTok / Reel (24s) | Creadora que vende por chat | *"Deja de regalar conversación en DM: cobra por acceso al chat y por cada foto privada."* | Mostrar `/panel/mensajes`: fan paga `chatPriceKoin` por pase de 7 días (168h) y desbloquea fotos/videos PPV dentro del mismo hilo. | *"Activa tu tarifa de chat en 1 clic desde KONTENIDO."* -> `/registro?rol=creador` | `hook_chat_ppv_07` |
| **H08** | X / LinkedIn / DM Video (30s) | Agencias B2B | *"Si manejas 3 o más modelos en Venezuela y todavía usas 10 hojas de cálculo y 5 teléfonos..."* | Demo rápida de `/agencia` -> crear perfil + badge degradado de agencia visible en catálogo + `/agencia/creadoras/[id]` gestionando posts, planes y chats desde un solo login. | *"Activa tu cuenta de Agencia hoy con 10% configurable y cobra en Bs. o USDT."* -> `/registro?rol=agencia` | `hook_agencia_panel_08` |
| **H09** | X / Telegram (Post texto + card) | Agencias B2B | *"Tu marca de agencia visible en cada perfil del catálogo principal + pagos a paralelo o Binance."* | Captura del selector de gradientes en `AgencyPanelClient` (`Dorado Elite`, `Fucsia Neón`, `Índigo & Rosa`) y tarjeta del Home con el badge activo. | *"Escríbenos o crea tu panel en `/registro?rol=agencia`."* -> `/registro?rol=agencia` | `hook_agencia_badge_09` |
| **H10** | TikTok / Reel (18s) | Fans / Tráfico Masivo | *"La única app donde subes fotos gratis, valoras perfiles del 1 al 5 y si hacen match chatean gratis."* | Swipe rápido en `KomestibleSwipeDeck` + modal de Match en `/koinciden` + chat gratuito en vivo. | *"Entra gratis a KOMESTIBLE ahora, enlace en bio."* -> `/komestible` | `hook_fan_komestible_10` |
| **H11** | X / Telegram (Post directo) | Fans / Consumidores | *"Recarga KOIN con USDT (1:1) sin tarjetas rechazadas y desbloquea creadoras reales verificadas."* | Mostrar badge `Verificada` (KYC cédula aprobado), filtro por categorías (`Mujeres`, `Hombres`, `Parejas`, `Transgénero`) y packs individuales sin suscripción forzosa. | *"Explora el catálogo y recarga desde 10 KOIN."* -> `/registro?rol=consumidor` | `hook_fan_usdt_11` |
| **H12** | Reel / Story Creadora | Fans de Creadora (Bio CTA) | *"Todo mi contenido privado y chat directo está en un solo lugar (no respondo DMs aquí)."* | Mostrar preview de post bloqueado en `kontenido.online/<username>` + muestra gratuita (`isPublicTeaser`) + botón de pase mensual o trimestral. | *"Toca el link de mi perfil: `kontenido.online/<usuario>`."* -> `/<username>` | `bio_cta_vip_12` |

---

## 4. Esquema UTM Obligatorio Estandarizado

### 4.1 Diccionario Normativo (Enforced por `scripts/growth/campaign-tools.ts`)

Todos los enlaces externos de campaña, bio de creadoras y outreach B2B deben seguir formato **estricto `lowercase` `snake_case`**, sin espacios, sin tildes y **cero PII** (nunca teléfonos o correos en parámetros).

| Parámetro | Obligatorio | Formato / Enum Permitido | Ejemplos Válidos |
|---|---|---|---|
| `utm_source` | **Sí** | `tiktok` \| `instagram` \| `youtube` \| `x` \| `telegram` \| `whatsapp` \| `facebook` \| `reddit` \| `agency_direct` \| `creator_bio` \| `komestible_share` | `tiktok`, `instagram`, `x`, `whatsapp` |
| `utm_medium` | **Sí** | `short_video` \| `reel` \| `story` \| `bio_link` \| `post` \| `dm_outreach` \| `whatsapp_outreach` \| `referral_link` \| `qr_print` \| `community` | `short_video`, `bio_link`, `dm_outreach` |
| `utm_campaign` | **Sí** | `/^[a-z0-9]+(?:_[a-z0-9]+)*$/` | `sprint14_creadoras_ve`, `b2b_agencias_lanzamiento`, `komestible_viral_ve` |
| `utm_content` | **Sí** | `/^[a-z0-9]+(?:_[a-z0-9]+)*$/` (ID de gancho o pieza) | `hook_pagomovil_01`, `pitch_badge_multipanel_01`, `bio_cta_vip_10koin` |
| `utm_term` | Recomendado | `/^[a-z0-9]+(?:_[a-z0-9]+)*$/` (segmento/dolor) | `creador_ve_sin_bloqueos`, `agencia_ve_multi`, `discovery_gratis` |
| `ref` | **Sí** | `/^[a-z0-9_]{3,30}$/` (username o código partner no reservado) | `kontenido_growth`, `partner_b2b_01`, `sofia_ccs` |
| `rol` | Solo en `/registro` | `creador` \| `consumidor` \| `agencia` | `creador`, `agencia` |

### 4.2 URLs Listas para Copiar (Validadas con `campaign-tools.ts`)

1. **TikTok Creadoras Venezuela (`/registro?rol=creador`):**
   ```text
   https://kontenido.online/registro?rol=creador&utm_source=tiktok&utm_medium=short_video&utm_campaign=sprint14_creadoras_ve&utm_content=hook_pagomovil_01&utm_term=creador_ve_sin_bloqueos&ref=kontenido_growth
   ```
2. **Instagram Reels Creadoras Internacional (`/registro?rol=creador`):**
   ```text
   https://kontenido.online/registro?rol=creador&utm_source=instagram&utm_medium=reel&utm_campaign=sprint14_creadoras_intl&utm_content=hook_usdt_90pct_02&utm_term=creador_latam_usdt&ref=kontenido_growth
   ```
3. **Outreach X / WhatsApp Agencias B2B (`/registro?rol=agencia`):**
   ```text
   https://kontenido.online/registro?rol=agencia&utm_source=whatsapp&utm_medium=whatsapp_outreach&utm_campaign=b2b_agencias_ve&utm_content=pitch_badge_01&utm_term=agencia_multi&ref=b2b_partner_ccs
   ```
4. **Embudo Viral KOMESTIBLE (`/komestible`):**
   ```text
   https://kontenido.online/komestible?utm_source=tiktok&utm_medium=short_video&utm_campaign=komestible_viral_ve&utm_content=hook_match_gratis_01&utm_term=discovery_gratis&ref=komestible_club
   ```
5. **Link en Bio de Creadora Individual (`/[username]`):**
   ```text
   https://kontenido.online/sofia_ccs?utm_source=instagram&utm_medium=bio_link&utm_campaign=creator_bio_alwayson&utm_content=bio_cta_vip_10koin&utm_term=fan_directo&ref=sofia_ccs
   ```

### 4.3 Especificación Técnica de Captura en `/registro` y Persistencia en BD

*(Para implementar en el siguiente sprint de ingeniería sin alterar código hoy)*

1. **Captura First-Touch en Cliente (`/`, `/[username]`, `/komestible`, `/registro`):**
   - Añadir un componente ligero en `RootLayout` (o `src/app/registro/page.tsx` + middleware) que al detectar `utm_source` o `ref` en `searchParams`, persista una cookie `kontenido_attribution` (`JSON` firmado o sanitizado, `max-age=2592000` = 30 días, `SameSite=Lax; Secure`, política **First-Touch con override si viene `ref` explícito en `/registro`**).
   - En `src/app/registro/page.tsx`:
     - Leer `searchParams.get("utm_source")`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `ref` (con fallback a la cookie `kontenido_attribution`).
     - Para flujo **Google OAuth** (`handleGoogleSignUp`): además de `intended_role` y `intended_country`, escribir `intended_ref` e `intended_utm` (`max-age=1800`) para que `src/auth.ts` (`signIn` callback) los guarde al crear el usuario.
     - Para flujo **Email/Password** (`handleSubmit`): inyectar campos ocultos `utmSource`, `utmMedium`, `utmCampaign`, `utmContent`, `utmTerm`, `referralCode` en el `FormData` enviado a `registerCreatorAction`, `registerConsumerAction` y `registerAgencyAction`.
2. **Validación Server-Side en `src/actions/auth.ts`:**
   - Parsear y sanitizar con Zod (misma regex `/^[a-z0-9_]{3,30}$/` para `ref` y snake_case para `utm_*`).
   - Resolver `referrerUserId` buscando `users.username = ref` (o `users.referralCode = ref`).
   - Capturar `ipAddress = headers().get("x-forwarded-for")` y `userAgent = headers().get("user-agent")` en el momento del alta para alimentar las reglas anti-fraude.

---

## 5. Mecánica de Referidos Resistente al Abuso

### 5.1 Reglas Anti-Fraude Estrictas (Verificadas contra `src/lib/db/schema.ts`)

| Vector de Abuso | Regla de Bloqueo Verificable contra Esquema Actual | Acción del Sistema |
|---|---|---|
| **Auto-referido directo o por alias de email** | Bloquear si `referrer.id === referred.id`, si `canonicalEmail(referrer.email) === canonicalEmail(referred.email)` (normalizando `+tag` y puntos en Gmail), o si `ref` no existe / está `SUSPENDED`. | Rechazar atribución (`status = 'REJECTED_FRAUD'`). |
| **Granjas de cuentas con misma Cédula/Documento KYC** | `src/actions/kyc.ts` ya consulta `kycDocuments.extractedCedula`. Agregar índice único sobre `normalized_doc_hash` (`SHA256(country + ":" + cleanDocDigits)`) en `referral_attributions`: **máximo 1 bono de referido en toda la historia por persona física verificada**. | Si el hash ya recibió recompensa previa o estuvo vinculado a cuenta `SUSPENDED`, anular bono. |
| **Subcuentas internas de Agencia (`@agency.kontenido.local`)** | En `src/actions/agency.ts`, `createAgencyCreatorAction` crea perfiles con `email` `*.@agency.kontenido.local`, `passwordHash = null` y `kycStatus = 'APPROVED'` heredado sin documento propio en `kyc_documents`. **Estas subcuentas NO son elegibles como referidos bonificables.** | Excluir cualquier usuario sin fila `APPROVED` propia en `kyc_documents` o con `passwordHash IS NULL` sin OAuth real. |
| **Mismo dispositivo / IP / Método de cobro** | Cruzar `signupIp`, `deviceHash`, `creator_contracts.ipAddress` y `payment_methods` (`phone` PagoMóvil, `idDocument`, `accountNumber`, `binanceEmail`). Si coinciden con el referidor o con otra cuenta referida en los últimos 90 días, bloquear auto-pago. | Marcar `status = 'REJECTED_FRAUD'` y registrar en `audit_log`. |
| **Cuentas fantasma (registro sin actividad real)** | Cero bonos por registro simple. La recompensa pasa por 3 estados obligatorios: `PENDING_KYC` → `MATURING` → `ELIGIBLE`/`CREDITED`. | Nunca acreditar KOIN al momento de `register*Action`. |
| **Wash-trading (referidor compra a su referido para liberar bono)** | Verificar que las transacciones de compra/suscripción o `TOPUP_USDT` que califican al referido no provengan del `referrerUserId`, ni compartan `ip_address`, `deviceHash`, ni el mismo `wallet_transactions.reference` (TX Hash). | Descontar ventas circulares del cálculo de calificación. |

### 5.2 Eventos Calificadores ("Qualifying Events") y Ventanas de Maduración

| Rol del Referido | Requisitos Mínimos de Activación (AND estricto) | Ventana de Maduración | Bono Sugerido (Configurable en `settings`) |
|---|---|---|---|
| **Creadora (`CREATOR`)** | 1. `users.status = 'ACTIVE'` + fila propia `kyc_documents.status = 'APPROVED'` (`ageVerified = 1`).<br>2. Contrato firmado en `creator_contracts`.<br>3. Al menos `1` post en `posts` con `status = 'APPROVED' AND isDeleted = 0`.<br>4. Al menos **10.00 KOIN** en ventas reales (`purchases`/`subscriptions`) de compradores no vinculados al referidor. | **14 días** tras alcanzar los 10 KOIN, sin `moderation_flags` abiertos ni `REFUNDED`. | **5.00 KOIN** para el referidor + reducción acelerada de 4 niveles (`+100 KOIN` virtuales solo para cálculo de tier o **5 KOIN** en wallet al referido tras 1er payout). |
| **Consumidor (`CONSUMER`)** | 1. `users.status = 'ACTIVE'`.<br>2. **1ra recarga USDT `CONFIRMED`** en `wallet_transactions` (`type = 'TOPUP_USDT'`, `status = 'CONFIRMED'`, `amountUsdt >= 15.00`) validada por `SUPER_ADMIN` con TX Hash único.<br>3. Al menos `1` consumo interno (`SUBSCRIPTION`, `PURCHASE`, `CHAT_ACCESS` o `VIP_MEMBERSHIP`). | **7 días** post-confirmación sin suspensión (`download_infractions = 0`). | **2.00 KOIN** al referidor + **2.00 KOIN** de saldo promocional no retirable al referido (solo gastable en plataforma). |
| **Agencia (`AGENCY`)** | 1. `agencies.status = 'ACTIVE'`.<br>2. Al menos **3 perfiles publicados** (`isPublished = 1`) con contenido `APPROVED`.<br>3. Facturación combinada confirmada `>= 100.00 KOIN` de compradores externos no vinculados. | **14 días** desde la primera venta confirmada. | **15.00 KOIN** al partner B2B referidor. |

> **Regla financiera clave:** Los bonos otorgados a `CONSUMER` o crédito promocional deben marcarse como no retirables directamente hasta circular en plataforma; solo las ganancias orgánicas de `CREATOR` / `AGENCY` son liquidables en `payouts` (evita arbitraje de extracción de liquidez).

### 5.3 Diseño de Tablas y Campos Propuestos sobre `src/lib/db/schema.ts`

```ts
// 1) Columnas adicionales propuestas en `users` (src/lib/db/schema.ts):
// referralCode: text("referral_code").unique(), // Por defecto igual a username normalizado
// referredByUserId: text("referred_by_user_id"), // Self-ref al usuario referidor
// utmSource: text("utm_source"),
// utmMedium: text("utm_medium"),
// utmCampaign: text("utm_campaign"),
// utmContent: text("utm_content"),
// utmTerm: text("utm_term"),
// signupIp: text("signup_ip"),
// signupDeviceHash: text("signup_device_hash"),

// 2) Nueva tabla `referral_attributions`:
export const referralAttributions = sqliteTable("referral_attributions", {
  id: text("id").primaryKey(),
  referrerUserId: text("referrer_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  referredUserId: text("referred_user_id")
    .notNull()
    .unique() // 1 referido solo puede ser atribuido una vez (First-Touch inmutable)
    .references(() => users.id, { onDelete: "cascade" }),
  referredRole: text("referred_role", { enum: ["CREATOR", "CONSUMER", "AGENCY"] }).notNull(),
  referralCode: text("referral_code").notNull(),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  utmContent: text("utm_content"),
  utmTerm: text("utm_term"),
  signupIp: text("signup_ip"),
  deviceHash: text("device_hash"),
  normalizedDocHash: text("normalized_doc_hash"), // Índice único parcial cuando status = 'CREDITED'
  qualifyingEventType: text("qualifying_event_type"), // 'TOPUP_USDT_CONFIRMED' | 'CREATOR_FIRST_SALES' | 'AGENCY_VOLUME'
  qualifyingEventId: text("qualifying_event_id"), // walletTransactions.id o payout/order id
  qualifyingAmountKoin: real("qualifying_amount_koin").notNull().default(0.0),
  rewardKoin: real("reward_koin").notNull().default(0.0),
  status: text("status", {
    enum: ["PENDING_VERIFICATION", "MATURING", "ELIGIBLE", "CREDITED", "REJECTED_FRAUD", "EXPIRED"],
  })
    .notNull()
    .default("PENDING_VERIFICATION"),
  maturesAt: text("matures_at"), // ISO timestamp fin de ventana 7d/14d
  creditedAt: text("credited_at"),
  rejectionReason: text("rejection_reason"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
```

*(Nota de integración: ampliar el enum `walletTransactions.type` con `"REFERRAL_BONUS"` y registrar cada cambio de estado en `audit_log` con `entity = "referral_attributions"`).*

---

## 6. Plan Operativo Día 1 a Día 14 (Sprint de Adquisición)

| Día | Foco | Acciones Concretas en el Stack Real | Canal / Asset | Meta Diaria Verificable |
|---|---|---|---|---|
| **Día 1** | Setup de Links, Precios y Seed Visual | Generar todas las URLs UTM+`ref` con `campaign-tools.ts`; validar que `komestible_enabled=1`, `kyc_auto_approve_enabled=1` y tasa fallback en `settings`; preparar 3 perfiles demo reales con `isPublicTeaser=1` + 3 planes + PagoMóvil. | `campaign-tools.ts` + `/admin/settings` | 100% URLs validadas + 3 perfiles base listos |
| **Día 2** | Ola 1 Outreach Agencias B2B | Enviar Pitch B2B (`H08`, `H09`) por WhatsApp/X a **20 agencias/managers de modelos en VE y CO**. Ofrecer alta asistida en `/agencia` + configuración en vivo de `badgeText` y `badgeColor`. | WhatsApp / X DM (`utm_campaign=b2b_agencias_lanzamiento`) | 20 contactos -> 5 llamadas/demos -> 2 agencias registradas |
| **Día 3** | Onboarding Primeras Agencias + Creadoras VE | Asistir a las primeras agencias en crear 3–5 perfiles c/u en `/agencia` y configurar planes/chat en `/agencia/creadoras/[id]`. Publicar **H01 (PagoMóvil/Paralelo)** y **H02 (Comisión 20→10%)** en TikTok/Reels. | `/agencia`, TikTok, IG Reels | +8 perfiles creados, 100% con avatar/banner/teaser |
| **Día 4** | Empuje Creadoras Independientes + KYC | Outreach directo a 30 micro-creadoras VE/LATAM (X/IG) usando **H03 (Anti-descargas)** y **H04 (Link en bio OG)**. Acompañar escaneo en `/panel/kyc` + firma `/panel/contrato` + alta en `/panel/pagos`. | X DM, IG DM, `/panel/kyc` | +7 creadoras `kycStatus=APPROVED` + `ACTIVE` en `sitemap.ts` |
| **Día 5** | **Hito Social Proof (>20 Creadoras)** | Completar al menos **22 perfiles de `CREATOR` publicados** para activar automáticamente la sección **"Perfiles con Más Favoritos"** en `src/app/page.tsx`. Motivar a creadoras a compartir su `/[username]` con UTMs `creator_bio`. | `HomePage` (`/`), `/[username]` | `totalCreatorRecords >= 22`; bloque *Top Favoritos* activo |
| **Día 6** | Lanzamiento Embudo Viral KOMESTIBLE | Activar **H05** y **H10** en TikTok/Reels/Shorts dirigiendo a `/komestible`. Creadoras activas suben 3 fotos gratuitas en `KOMESTIBLE` para captar swipes orgánicos y redirigir fans a su `/[username]`. | TikTok, Shorts, `/komestible` | +40 registros `CONSUMER` gratuitos; ≥60 fotos activas en KOMESTIBLE |
| **Día 7** | Auditoría Mitad de Sprint + 1er Corte | Revisar conversiones por `utm_content` (en logs/cookies mientras se despliega BD), detectar cuellos en `/panel/kyc` o `/admin/recargas`, ajustar tarifa `subscriptionPriceKoin` de perfiles con visitas sin compra. | `/admin/kyc`, `/admin/recargas` | 1ras recargas `TOPUP_USDT` `CONFIRMED` + 1ras suscripciones |
| **Día 8** | Ola 2 B2B + Segmento Creadoras IA | Lanzar **H06 (Creadoras IA transparentes)** en comunidades X/Telegram + segunda ronda a **25 agencias** usando casos reales de los perfiles publicados en el Home con su Badge de Agencia visible. | X, Telegram, WhatsApp (`b2b_agencias_ve`) | +2 agencias nuevas; +5 perfiles IA o internacionales USDT |
| **Día 9** | Activación de Chat Pago y PPV | Entrenar a las 15 creadoras más activas en fijar `chatPriceKoin` (3–5 KOIN) y enviar 1 campaña de mensaje PPV bloqueado (`CreatorChatRoom`) a sus suscriptores/compradores de chat. | `/panel/mensajes`, `/agencia/creadoras/[id]` | ≥30% creadoras con primera venta de chat/PPV |
| **Día 10** | Conversión `KOMESTIBLE` → `CREATOR` | Campaña interna/email a usuarios `CONSUMER` en KOMESTIBLE con ≥10 Likes recibidos invitando a activar **"Perfilarme como Creadora"** (`promoteToCreatorFromKomestibleAction`) + link a `/panel/kyc`. | Email Resend / `/komestible` | ≥5 conversiones `CONSUMER` → `CREATOR` iniciando KYC |
| **Día 11** | Prueba Social de Primeros Retiros | Asistir las primeras solicitudes `requestPayoutAction` (`>= 5 KOIN`) de creadoras iniciales, aprobar en `/admin/payouts` con `transactionRef` real y convertir capturas (anonimizadas) en prueba visual para **H01**. | `/panel/pagos`, `/admin/payouts`, TikTok/X | ≥5 payouts `PAID` (PagoMóvil + USDT) documentados |
| **Día 12** | Escalado de Ganadores Creativos | Duplicar producción de variantes sobre los 2 ganchos con mejor CTR (`utm_content` ganador) para TikTok/Reels/X; activar co-marketing con 5 creadoras top pidiendo story con link `kontenido.online/<username>?utm_source=instagram&utm_medium=story`. | TikTok, IG Stories, X | ≥10 stories externas con link directo + UTM |
| **Día 13** | Limpieza Anti-Abuso y Retención Fans | Auditar en `/admin/recargas` y `/admin/infracciones` intentos de fraude o cuentas fantasma; ofrecer membresía VIP a usuarios `HOMBRE` en KOMESTIBLE que agotaron su límite diario de Likes (`vipUnlimited`). | `/admin/membresias`, `/komestible` | 1ras ventas `VIP_MEMBERSHIP`; 0 fraudes impagos |
| **Día 14** | Cierre de Sprint & Escalado Mes 1 | Consolidar métricas de los 14 días, liquidar semana 2, ajustar `DEFAULT_COMMISSION_RULES` / `komestible_male_likes_limit` si aplica, y priorizar despliegue en `src/` de captura `utm_*`/`ref` + tabla `referral_attributions`. | `campaign-tools.ts`, `/admin` | Reporte cierre 14D + backlog técnico priorizado |

---

## 7. Métricas Objetivo (KPIs del Sprint de 14 Días)

| Métrica | Meta Día 7 | Meta Día 14 | Fuente de Verificación en BD |
|---|---|---|---|
| **Creadoras Publicadas Totales** | **≥ 22** (desbloquea *Top Favoritos*) | **≥ 45** (≥30 independientes + ≥15 vía agencias) | `users WHERE role='CREATOR'` + `profiles.is_published=1` |
| **Tasa Activación KYC Creadoras** | ≥ 65% | ≥ 75% | `users WHERE role='CREATOR' AND kyc_status='APPROVED'` |
| **Agencias Activas con ≥3 Perfiles** | **2 agencias** | **5 agencias** | `agencies` + `agency_creators` (`status='ACCEPTED'`) |
| **Usuarios Registrados KOMESTIBLE** | ≥ 80 | ≥ 250 | `komestible_photos` + `komestible_swipes` |
| **Conversión KOMESTIBLE → Creadora** | ≥ 3 | ≥ 10 | `users` convertidos vía `promoteToCreatorFromKomestibleAction` |
| **Consumidores con Recarga `CONFIRMED` (≥10 USDT)** | ≥ 15 | ≥ 50 | `wallet_transactions WHERE type='TOPUP_USDT' AND status='CONFIRMED'` |
| **GMV Bruto Acumulado (KOIN)** | ≥ 350 KOIN | ≥ 1,500 KOIN | Suma de `subscriptions` + `purchases` + `chat_passes` + `VIP` |
| **Primeros Retiros Liquidados (`PAID`)** | ≥ 3 | ≥ 12 | `payouts WHERE status='PAID'` |
| **Tasa de Fraude en Referidos Acreditados** | 0% | **0%** (100% retenido en maduración/revisión) | `audit_log` + futuras filas `referral_attributions` |
