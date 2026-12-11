-- =============================================================================
-- RUBE-STOCK-POS v4.0 Additive Migration 0004: AR Active Slip Lock Separation
-- Fixes R2-M05: Removes column-level UNIQUE on append-only `ar_payment_legs.slip_trans_ref_hash`
-- (preserving both immutable triggers) and introduces `ar_active_slip_locks` so reversed AR
-- payment slips can be unlocked and legitimately reused while active slips stay strictly unique.
-- Zero modifications to locked 0001_initial_v3_1_schema.sql, 0002, or 0003.
-- =============================================================================

CREATE TABLE IF NOT EXISTS ar_payment_legs_v4 (
    id TEXT PRIMARY KEY,
    ar_payment_id TEXT NOT NULL REFERENCES ar_payments(id) ON DELETE RESTRICT,
    payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'PROMPTPAY_QR', 'CARD', 'BANK_TRANSFER')),
    amount_satang INTEGER NOT NULL CHECK (amount_satang > 0),
    slip_trans_ref_hash TEXT,
    linked_cash_movement_id TEXT REFERENCES cash_drawer_movements(id)
);

INSERT INTO ar_payment_legs_v4 (
    id, ar_payment_id, payment_method, amount_satang, slip_trans_ref_hash, linked_cash_movement_id
)
SELECT
    id, ar_payment_id, payment_method, amount_satang, slip_trans_ref_hash, linked_cash_movement_id
FROM ar_payment_legs;

DROP TRIGGER IF EXISTS trg_prevent_ar_payment_legs_mutation;
DROP TRIGGER IF EXISTS trg_prevent_ar_payment_legs_delete;
DROP TABLE ar_payment_legs;
ALTER TABLE ar_payment_legs_v4 RENAME TO ar_payment_legs;

CREATE INDEX IF NOT EXISTS idx_ar_payment_legs_payment ON ar_payment_legs(ar_payment_id);
CREATE INDEX IF NOT EXISTS idx_ar_payment_legs_slip_hash
    ON ar_payment_legs(slip_trans_ref_hash)
    WHERE slip_trans_ref_hash IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS trg_prevent_ar_payment_legs_mutation
BEFORE UPDATE ON ar_payment_legs
BEGIN
    SELECT RAISE(ABORT, 'Immutable Ledger Violation: ar_payment_legs cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_prevent_ar_payment_legs_delete
BEFORE DELETE ON ar_payment_legs
BEGIN
    SELECT RAISE(ABORT, 'Immutable Ledger Violation: ar_payment_legs cannot be deleted');
END;

CREATE TABLE IF NOT EXISTS ar_active_slip_locks (
    slip_trans_ref_hash TEXT PRIMARY KEY,
    ar_payment_id TEXT NOT NULL REFERENCES ar_payments(id) ON DELETE RESTRICT,
    ar_receipt_number TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_ar_active_slip_locks_payment ON ar_active_slip_locks(ar_payment_id);

INSERT OR IGNORE INTO ar_active_slip_locks (slip_trans_ref_hash, ar_payment_id, ar_receipt_number)
SELECT apl.slip_trans_ref_hash, ap.id, ap.ar_receipt_number
FROM ar_payment_legs apl
JOIN ar_payments ap ON ap.id = apl.ar_payment_id
WHERE apl.slip_trans_ref_hash IS NOT NULL
  AND ap.entry_kind = 'ORIGINAL'
  AND NOT EXISTS (
      SELECT 1 FROM ar_payments rev WHERE rev.reversal_of_payment_id = ap.id
  );
