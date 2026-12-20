-- ============================================================================
-- KONTENIDO.ONLINE — Consultas de Salud Operativa y Observabilidad (Turso / SQLite)
-- Mapeado 1:1 a las tablas y columnas reales definidas en src/lib/db/schema.ts
-- Uso recomendado:
--   turso db shell <db-name> < scripts/qa/ops-health-queries.sql
--   o ejecución individual por bloque en consola LibSQL/Turso.
-- NOTA: Solo lecturas (SELECT). No modifica datos de producción.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. INTEGRIDAD DE BILLETERAS (Wallets con saldo negativo o faltantes)
-- Umbral alerta: > 0 filas (CRÍTICO / P0 inmediato)
-- ----------------------------------------------------------------------------
SELECT
  w.user_id,
  u.username,
  u.email,
  u.role,
  u.status,
  w.balance_koin,
  w.total_spent_usd,
  w.total_earned_koin,
  w.updated_at
FROM wallets w
LEFT JOIN users u ON u.id = w.user_id
WHERE w.balance_koin < -0.001
   OR w.total_spent_usd < -0.001
   OR w.total_earned_koin < -0.001
ORDER BY w.balance_koin ASC;

-- Usuarios activos/pendientes sin billetera asociada (huérfanos)
SELECT
  u.id AS user_id,
  u.username,
  u.email,
  u.role,
  u.status,
  u.created_at
FROM users u
LEFT JOIN wallets w ON w.user_id = u.id
WHERE w.user_id IS NULL
ORDER BY u.created_at DESC;

-- ----------------------------------------------------------------------------
-- 2. RECARGAS USDT PENDING VENCIDAS (> 30 min y > 24h) + POSIBLES DUPLICADOS
-- Fuente UI: /admin/recargas (wallet_transactions.type = 'TOPUP_USDT')
-- Umbral alerta: > 5 topups > 30 min (WARN) | > 0 topups > 24h o refs duplicadas (CRÍTICO)
-- ----------------------------------------------------------------------------
SELECT
  wt.id AS tx_id,
  wt.user_id,
  u.username,
  u.email,
  wt.amount_usdt,
  wt.amount_koin,
  wt.reference,
  wt.created_at,
  ROUND((julianday('now') - julianday(wt.created_at)) * 24.0 * 60.0, 1) AS pending_minutes,
  CASE
    WHEN julianday('now') - julianday(wt.created_at) >= 1.0 THEN 'SLA_BREACH_24H'
    WHEN (julianday('now') - julianday(wt.created_at)) * 24.0 * 60.0 >= 30.0 THEN 'OVER_30M'
    ELSE 'WITHIN_SLA'
  END AS sla_bucket
FROM wallet_transactions wt
INNER JOIN users u ON u.id = wt.user_id
WHERE wt.type = 'TOPUP_USDT'
  AND wt.status = 'PENDING'
  AND (julianday('now') - julianday(wt.created_at)) * 24.0 * 60.0 >= 30.0
ORDER BY wt.created_at ASC;

-- Detección de TX Hash / referencias repetidas en recargas (posible doble clic o fraude)
SELECT
  LOWER(TRIM(wt.reference)) AS normalized_reference,
  COUNT(*) AS occurrences,
  GROUP_CONCAT(wt.id || ':' || wt.status, ' | ') AS tx_ids_and_statuses,
  MIN(wt.created_at) AS first_seen,
  MAX(wt.created_at) AS last_seen
FROM wallet_transactions wt
WHERE wt.type = 'TOPUP_USDT'
  AND wt.reference IS NOT NULL
  AND TRIM(wt.reference) <> ''
GROUP BY LOWER(TRIM(wt.reference))
HAVING COUNT(*) > 1
ORDER BY occurrences DESC, last_seen DESC;

-- Tasa de abandono / expiración de recargas últimos 7 días
SELECT
  COUNT(*) AS total_topups_7d,
  SUM(CASE WHEN status = 'CONFIRMED' THEN 1 ELSE 0 END) AS confirmed_7d,
  SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected_7d,
  SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending_7d,
  SUM(CASE WHEN status = 'PENDING' AND (julianday('now') - julianday(created_at)) * 24.0 >= 24.0 THEN 1 ELSE 0 END) AS abandoned_gt_24h,
  ROUND(
    100.0 * SUM(CASE WHEN status = 'PENDING' AND (julianday('now') - julianday(created_at)) * 24.0 >= 24.0 THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0),
    2
  ) AS abandonment_pct
FROM wallet_transactions
WHERE type = 'TOPUP_USDT'
  AND julianday('now') - julianday(created_at) <= 7.0;

-- ----------------------------------------------------------------------------
-- 3. PAYOUTS PENDING ANTIGUOS, FAILED Y SALUD DE CRON (/api/cron/payouts)
-- Fuente UI: /admin/payouts y /panel/pagos
-- Umbral alerta: > 0 FAILED | PENDING > 72h | última corrida cron > 8 días
-- ----------------------------------------------------------------------------
SELECT
  p.id AS payout_id,
  p.creator_id,
  u.username,
  u.country,
  p.gross_koin,
  p.fee_koin,
  p.net_koin,
  p.fee_pct,
  p.usd_rate_ves,
  p.amount_ves,
  p.status,
  p.payment_method_id,
  p.created_at,
  ROUND((julianday('now') - julianday(p.created_at)) * 24.0, 1) AS age_hours
FROM payouts p
INNER JOIN users u ON u.id = p.creator_id
WHERE (p.status IN ('PENDING', 'PROCESSING') AND (julianday('now') - julianday(p.created_at)) * 24.0 >= 48.0)
   OR p.status = 'FAILED'
ORDER BY p.created_at ASC;

-- Últimas ejecuciones del cron semanal /api/cron/payouts registradas en audit_log
SELECT
  id,
  action,
  entity_id,
  meta,
  created_at,
  ROUND((julianday('now') - julianday(created_at)) * 24.0, 1) AS hours_since_run
FROM audit_log
WHERE action = 'WEEKLY_PAYOUTS_GENERATED'
ORDER BY created_at DESC
LIMIT 10;

-- Desbalance entre saldo retenido en payouts PENDING vs wallet_transactions CREATOR_PAYOUT PENDING
SELECT
  p.creator_id,
  u.username,
  COUNT(DISTINCT p.id) AS pending_payout_rows,
  ROUND(COALESCE(SUM(p.gross_koin), 0), 2) AS sum_payouts_gross_koin,
  (
    SELECT ROUND(COALESCE(ABS(SUM(wt.amount_koin)), 0), 2)
    FROM wallet_transactions wt
    WHERE wt.user_id = p.creator_id
      AND wt.type = 'CREATOR_PAYOUT'
      AND wt.status = 'PENDING'
  ) AS sum_tx_creator_payout_pending
FROM payouts p
INNER JOIN users u ON u.id = p.creator_id
WHERE p.status = 'PENDING'
GROUP BY p.creator_id, u.username
HAVING ABS(sum_payouts_gross_koin - COALESCE(sum_tx_creator_payout_pending, 0)) > 0.05;

-- ----------------------------------------------------------------------------
-- 4. SALUD DE CORREOS TRANSACCIONALES (Resend / email_logs)
-- Fuente UI: /admin/correos
-- Umbral alerta: > 5% FAILED en 24h o >= 3 fallos consecutivos de una plantilla
-- ----------------------------------------------------------------------------
SELECT
  template_key,
  COUNT(*) AS total_24h,
  SUM(CASE WHEN status = 'SENT' THEN 1 ELSE 0 END) AS sent_24h,
  SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed_24h,
  SUM(CASE WHEN status = 'SKIPPED' THEN 1 ELSE 0 END) AS skipped_24h,
  ROUND(100.0 * SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 2) AS failure_rate_pct
FROM email_logs
WHERE julianday('now') - julianday(created_at) <= 1.0
GROUP BY template_key
ORDER BY failed_24h DESC, total_24h DESC;

-- Últimos correos FAILED con detalle de error
SELECT
  id,
  to_email,
  template_key,
  subject,
  error_message,
  meta,
  created_at
FROM email_logs
WHERE status = 'FAILED'
ORDER BY created_at DESC
LIMIT 50;

-- ----------------------------------------------------------------------------
-- 5. COLA Y LATENCIA DE VALIDACIÓN KYC (/admin/kyc)
-- Umbral alerta: PENDING > 24h | discrepancia users.kyc_status vs kyc_documents.status
-- ----------------------------------------------------------------------------
SELECT
  k.id AS kyc_id,
  k.user_id,
  u.username,
  u.country,
  k.document_type,
  k.verification_mode,
  k.ocr_confidence,
  k.age_verified,
  k.auto_check_summary,
  k.created_at,
  ROUND((julianday('now') - julianday(k.created_at)) * 24.0, 1) AS wait_hours
FROM kyc_documents k
INNER JOIN users u ON u.id = k.user_id
WHERE k.status = 'PENDING'
ORDER BY k.created_at ASC;

-- Desincronización de estado KYC entre users y último documento kyc_documents
SELECT
  u.id AS user_id,
  u.username,
  u.role,
  u.status AS user_status,
  u.kyc_status AS user_kyc_status,
  k.status AS latest_doc_status,
  k.verification_mode,
  k.created_at AS doc_created_at
FROM users u
INNER JOIN kyc_documents k ON k.user_id = u.id
WHERE k.created_at = (
  SELECT MAX(k2.created_at)
  FROM kyc_documents k2
  WHERE k2.user_id = u.id
)
  AND u.kyc_status <> k.status;

-- ----------------------------------------------------------------------------
-- 6. INFRACCIONES ANTI-DESCARGA Y USUARIOS SUSPENDIDOS RECIENTES
-- Fuente UI: /admin/infracciones y /admin/usuarios
-- Umbral alerta: >= 10 infracciones/hora o >= 3 por misma IP en 1h
-- ----------------------------------------------------------------------------
SELECT
  u.id AS user_id,
  u.username,
  u.email,
  u.role,
  u.status,
  u.suspension_reason,
  u.updated_at,
  (
    SELECT COUNT(*)
    FROM download_infractions di
    WHERE di.user_id = u.id
  ) AS total_infractions
FROM users u
WHERE u.status = 'SUSPENDED'
  AND julianday('now') - julianday(u.updated_at) <= 7.0
ORDER BY u.updated_at DESC;

-- Picos de download_infractions por hora e IP en las últimas 24h
SELECT
  strftime('%Y-%m-%d %H:00', di.created_at) AS hour_bucket,
  di.detected_action,
  COALESCE(di.ip_address, 'unknown') AS ip_address,
  COUNT(*) AS events_count,
  COUNT(DISTINCT di.user_id) AS distinct_users
FROM download_infractions di
WHERE julianday('now') - julianday(di.created_at) <= 1.0
GROUP BY hour_bucket, di.detected_action, ip_address
ORDER BY hour_bucket DESC, events_count DESC;

-- ----------------------------------------------------------------------------
-- 7. INCONSISTENCIAS ENTRE purchases, subscriptions, chat_passes Y wallet_transactions
-- Nota: En commerce.ts/chat.ts:
--   - POST -> wallet_transactions (type='PURCHASE', reference='POST_' || substr(item_id, 1, 8))
--   - CHAT_ACCESS -> wallet_transactions (type='PURCHASE', reference='CHAT_' || substr(creator_id, 1, 8))
--   - MESSAGE_PPV -> wallet_transactions (type='PURCHASE', reference='MSG_' || substr(item_id, 1, 8))
-- Umbral alerta: > 0 filas en cualquiera de las validaciones siguientes
-- ----------------------------------------------------------------------------
-- 7a. Compras COMPLETED sin transacción PURCHASE CONFIRMED equivalente (mismo comprador, monto y fecha ±5 min)
SELECT
  p.id AS purchase_id,
  p.buyer_id,
  u.username AS buyer_username,
  p.creator_id,
  p.item_type,
  p.item_id,
  p.price_koin,
  p.created_at
FROM purchases p
INNER JOIN users u ON u.id = p.buyer_id
WHERE p.status = 'COMPLETED'
  AND p.item_type IN ('POST', 'PACKAGE', 'CHAT_ACCESS', 'MESSAGE_PPV')
  AND NOT EXISTS (
    SELECT 1
    FROM wallet_transactions wt
    WHERE wt.user_id = p.buyer_id
      AND wt.type = 'PURCHASE'
      AND wt.status = 'CONFIRMED'
      AND ABS(wt.amount_koin - p.price_koin) < 0.01
      AND ABS(julianday(wt.created_at) - julianday(p.created_at)) * 86400.0 <= 300.0
  )
ORDER BY p.created_at DESC;

-- 7b. Transacciones PURCHASE CONFIRMED sin registro correspondiente en purchases
SELECT
  wt.id AS tx_id,
  wt.user_id,
  u.username,
  wt.amount_koin,
  wt.reference,
  wt.notes,
  wt.created_at
FROM wallet_transactions wt
INNER JOIN users u ON u.id = wt.user_id
WHERE wt.type = 'PURCHASE'
  AND wt.status = 'CONFIRMED'
  AND NOT EXISTS (
    SELECT 1
    FROM purchases p
    WHERE p.buyer_id = wt.user_id
      AND p.status = 'COMPLETED'
      AND ABS(p.price_koin - wt.amount_koin) < 0.01
      AND ABS(julianday(wt.created_at) - julianday(p.created_at)) * 86400.0 <= 300.0
  )
ORDER BY wt.created_at DESC;

-- 7c. Compras duplicadas por doble clic / condición de carrera (mismo buyer, item_type e item_id)
SELECT
  buyer_id,
  item_type,
  item_id,
  COUNT(*) AS duplicate_count,
  ROUND(SUM(price_koin), 2) AS total_charged_koin,
  MIN(created_at) AS first_at,
  MAX(created_at) AS last_at
FROM purchases
WHERE status = 'COMPLETED'
  AND item_type IN ('POST', 'PACKAGE', 'MESSAGE_PPV')
GROUP BY buyer_id, item_type, item_id
HAVING COUNT(*) > 1
ORDER BY duplicate_count DESC, last_at DESC;

-- 7d. Suscripciones duplicadas activas simultáneamente para el mismo par (subscriber_id, creator_id)
SELECT
  s.subscriber_id,
  u_sub.username AS subscriber_username,
  s.creator_id,
  u_cre.username AS creator_username,
  COUNT(*) AS active_sub_count,
  ROUND(SUM(s.price_koin_snapshot), 2) AS total_charged_koin,
  MIN(s.created_at) AS first_at,
  MAX(s.created_at) AS last_at
FROM subscriptions s
INNER JOIN users u_sub ON u_sub.id = s.subscriber_id
INNER JOIN users u_cre ON u_cre.id = s.creator_id
WHERE s.status = 'ACTIVE'
  AND s.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
GROUP BY s.subscriber_id, s.creator_id
HAVING COUNT(*) > 1;

-- 7e. Suscripciones o pases de chat expirados cuya columna status sigue en 'ACTIVE'
SELECT
  'SUBSCRIPTION' AS entity_type,
  id,
  subscriber_id AS buyer_id,
  creator_id,
  ends_at,
  status
FROM subscriptions
WHERE status = 'ACTIVE'
  AND ends_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
UNION ALL
SELECT
  'CHAT_PASS' AS entity_type,
  id,
  buyer_id,
  creator_id,
  ends_at,
  status
FROM chat_passes
WHERE status = 'ACTIVE'
  AND ends_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
ORDER BY ends_at ASC;

-- 7f. Reconciliación global por usuario: recargas confirmadas + ajustes - gastos - retiros vs balance_koin
-- Útil para detectar derivas por concurrencia o actualizaciones parciales sin transacción SQL
SELECT
  w.user_id,
  u.username,
  u.role,
  ROUND(w.balance_koin, 2) AS current_balance_koin,
  ROUND(
    COALESCE((
      SELECT SUM(CASE
        WHEN wt.type IN ('TOPUP_USDT', 'CONVERSION', 'REFUND', 'ADJUSTMENT') AND wt.status = 'CONFIRMED' THEN wt.amount_koin
        WHEN wt.type IN ('PURCHASE', 'SUBSCRIPTION', 'VIP_MEMBERSHIP') AND wt.status = 'CONFIRMED' THEN -ABS(wt.amount_koin)
        WHEN wt.type = 'CREATOR_PAYOUT' AND wt.status IN ('PENDING', 'CONFIRMED') THEN -ABS(wt.amount_koin)
        ELSE 0
      END)
      FROM wallet_transactions wt
      WHERE wt.user_id = w.user_id
    ), 0),
    2
  ) AS ledger_net_from_txs,
  ROUND(w.total_earned_koin, 2) AS total_earned_koin,
  ROUND(w.total_spent_usd, 2) AS total_spent_usd
FROM wallets w
INNER JOIN users u ON u.id = w.user_id
ORDER BY w.updated_at DESC
LIMIT 100;

-- ----------------------------------------------------------------------------
-- 8. MODERACIÓN, KOMESTIBLE Y CONFIGURACIÓN CRÍTICA (DolarAPI Fallback)
-- ----------------------------------------------------------------------------
SELECT
  key,
  value,
  updated_at
FROM settings
WHERE key IN (
  'fallback_usd_ves_rate',
  'kyc_auto_approve_enabled',
  'komestible_enabled',
  'komestible_male_likes_limit',
  'komestible_require_moderation'
)
ORDER BY key;

SELECT
  (SELECT COUNT(*) FROM moderation_flags WHERE status = 'OPEN') AS open_moderation_flags,
  (SELECT COUNT(*) FROM komestible_photos WHERE status = 'PENDING' AND is_active = 1) AS pending_komestible_photos,
  (SELECT COUNT(*) FROM posts WHERE status = 'PENDING_REVIEW' AND is_deleted = 0) AS pending_review_posts;
