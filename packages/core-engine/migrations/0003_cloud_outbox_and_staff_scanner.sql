-- =============================================================================
-- RUBE-STOCK-POS v4.0 Additive Cloud Companion Outbox & Staff Scanner Store (0003)
-- Zero modifications to locked 0001_initial_v3_1_schema.sql or 0002_construction_materials.sql.
-- =============================================================================

CREATE TABLE IF NOT EXISTS cloud_sync_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    config_json TEXT NOT NULL,
    terminal_token_envelope_json TEXT,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS cloud_sync_outbox (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    outlet_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED_PERMANENT')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_retry_at TEXT NOT NULL,
    last_error TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    delivered_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_cloud_sync_outbox_status_retry
    ON cloud_sync_outbox(status, next_retry_at, created_at);

CREATE INDEX IF NOT EXISTS idx_cloud_sync_outbox_delivered_at
    ON cloud_sync_outbox(status, delivered_at);

CREATE TABLE IF NOT EXISTS staff_scanner_kv (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS staff_master_catalog (
    barcode_upper TEXT PRIMARY KEY,
    barcode TEXT NOT NULL,
    item_name TEXT NOT NULL,
    unit_name TEXT NOT NULL DEFAULT '',
    brand TEXT NOT NULL DEFAULT '',
    category_hint TEXT NOT NULL DEFAULT ''
);
