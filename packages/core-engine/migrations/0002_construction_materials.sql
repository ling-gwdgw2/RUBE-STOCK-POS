-- =============================================================================
-- RUBE-STOCK-POS v3.2 Construction Materials Additive Extension Schema (0002)
-- All monetary columns use INTEGER Satang (TH) / Minor (LA).
-- All stock/area/conversion quantities use INTEGER MilliUnit (x1,000).
-- All payload weights use INTEGER Grams. Margins use INTEGER BasisPoints (x10,000).
-- Zero modifications to locked 0001_initial_v3_1_schema.sql.
-- =============================================================================

-- 1. Construction Product Specs, Yard Zone/Bin, Weight, Area Coverage & Floor Margin
CREATE TABLE IF NOT EXISTS variant_construction_specs (
    variant_id TEXT PRIMARY KEY REFERENCES item_variants(id) ON DELETE CASCADE,
    brand TEXT NOT NULL DEFAULT '',
    spec_summary TEXT NOT NULL DEFAULT '',
    dimension_text TEXT NOT NULL DEFAULT '',
    yard_station TEXT NOT NULL DEFAULT 'NONE' CHECK (
        yard_station IN ('NONE', 'CEMENT_SAND', 'STEEL_PIPE', 'PAINT_HARDWARE', 'TIMBER_ROOF')
    ),
    bin_location TEXT NOT NULL DEFAULT '',
    weight_grams_per_base_unit INTEGER NOT NULL DEFAULT 0 CHECK (weight_grams_per_base_unit >= 0),
    coverage_milli_per_unit INTEGER NOT NULL DEFAULT 0 CHECK (coverage_milli_per_unit >= 0),
    allow_cut_to_length INTEGER NOT NULL DEFAULT 0 CHECK (allow_cut_to_length IN (0, 1)),
    cutting_fee_per_cut_satang INTEGER NOT NULL DEFAULT 0 CHECK (cutting_fee_per_cut_satang >= 0),
    require_serial_or_lot INTEGER NOT NULL DEFAULT 0 CHECK (require_serial_or_lot IN (0, 1)),
    default_warranty_days INTEGER NOT NULL DEFAULT 0 CHECK (default_warranty_days >= 0),
    min_margin_bps INTEGER NOT NULL DEFAULT 0 CHECK (min_margin_bps >= 0),
    block_below_cost INTEGER NOT NULL DEFAULT 1 CHECK (block_below_cost IN (0, 1)),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_var_specs_brand ON variant_construction_specs(brand);

-- 2. Multi-UOM Packs per Base Variant (PO Receiving + POS Selling)
CREATE TABLE IF NOT EXISTS variant_uom_packs (
    id TEXT PRIMARY KEY,
    variant_id TEXT NOT NULL REFERENCES item_variants(id) ON DELETE CASCADE,
    uom_name TEXT NOT NULL,
    conversion_factor_milli INTEGER NOT NULL CHECK (conversion_factor_milli > 0),
    barcode TEXT UNIQUE,
    retail_price_satang INTEGER NOT NULL CHECK (retail_price_satang >= 0),
    contractor_price_satang INTEGER CHECK (contractor_price_satang >= 0),
    wholesale_price_satang INTEGER CHECK (wholesale_price_satang >= 0),
    can_sell INTEGER NOT NULL DEFAULT 1 CHECK (can_sell IN (0, 1)),
    can_purchase INTEGER NOT NULL DEFAULT 1 CHECK (can_purchase IN (0, 1)),
    is_default_sell INTEGER NOT NULL DEFAULT 0 CHECK (is_default_sell IN (0, 1)),
    is_default_purchase INTEGER NOT NULL DEFAULT 0 CHECK (is_default_purchase IN (0, 1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE(variant_id, uom_name)
);
CREATE INDEX IF NOT EXISTS idx_uom_packs_variant ON variant_uom_packs(variant_id, active);

-- 3. Quantity-Break & 3-Tier Pricing Rules
CREATE TABLE IF NOT EXISTS variant_price_tiers (
    id TEXT PRIMARY KEY,
    variant_id TEXT NOT NULL REFERENCES item_variants(id) ON DELETE CASCADE,
    uom_pack_id TEXT REFERENCES variant_uom_packs(id) ON DELETE CASCADE,
    price_tier TEXT NOT NULL CHECK (price_tier IN ('RETAIL', 'CONTRACTOR', 'WHOLESALE')),
    min_qty_milli INTEGER NOT NULL DEFAULT 1000 CHECK (min_qty_milli > 0),
    unit_price_satang INTEGER NOT NULL CHECK (unit_price_satang >= 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    UNIQUE(variant_id, uom_pack_id, price_tier, min_qty_milli)
);
CREATE INDEX IF NOT EXISTS idx_price_tiers_lookup ON variant_price_tiers(variant_id, price_tier, active);
CREATE UNIQUE INDEX IF NOT EXISTS idx_price_tiers_uniq_norm
    ON variant_price_tiers(variant_id, COALESCE(uom_pack_id, ''), price_tier, min_qty_milli);

-- 4. Customers & Multi-Site Contractor Projects
CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    customer_code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    contact_person TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    tax_id TEXT NOT NULL DEFAULT '',
    branch_code TEXT NOT NULL DEFAULT '00000',
    billing_address TEXT NOT NULL DEFAULT '',
    default_site_address TEXT NOT NULL DEFAULT '',
    price_tier TEXT NOT NULL DEFAULT 'RETAIL' CHECK (price_tier IN ('RETAIL', 'CONTRACTOR', 'WHOLESALE')),
    credit_enabled INTEGER NOT NULL DEFAULT 0 CHECK (credit_enabled IN (0, 1)),
    credit_limit_satang INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit_satang >= 0),
    payment_term_days INTEGER NOT NULL DEFAULT 30 CHECK (payment_term_days >= 0),
    notes TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_customers_search ON customers(active, name, phone);

CREATE TABLE IF NOT EXISTS customer_projects (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    project_code TEXT NOT NULL,
    project_name TEXT NOT NULL,
    site_address TEXT NOT NULL DEFAULT '',
    site_contact_name TEXT NOT NULL DEFAULT '',
    site_contact_phone TEXT NOT NULL DEFAULT '',
    project_budget_satang INTEGER NOT NULL DEFAULT 0 CHECK (project_budget_satang >= 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE(customer_id, project_code)
);
CREATE INDEX IF NOT EXISTS idx_customer_projects_cust ON customer_projects(customer_id, active);

-- 5. Quotations (QT-YYYYMMDD-XXXX)
CREATE TABLE IF NOT EXISTS quotations (
    id TEXT PRIMARY KEY,
    quote_number TEXT NOT NULL UNIQUE,
    outlet_id TEXT NOT NULL REFERENCES outlets(id),
    customer_id TEXT REFERENCES customers(id),
    project_id TEXT REFERENCES customer_projects(id),
    customer_name_snapshot TEXT NOT NULL DEFAULT '',
    project_name_snapshot TEXT NOT NULL DEFAULT '',
    site_address TEXT NOT NULL DEFAULT '',
    price_tier_applied TEXT NOT NULL DEFAULT 'RETAIL' CHECK (price_tier_applied IN ('RETAIL', 'CONTRACTOR', 'WHOLESALE')),
    tax_mode TEXT NOT NULL DEFAULT 'INCLUSIVE' CHECK (tax_mode IN ('NONE', 'INCLUSIVE', 'EXCLUSIVE')),
    subtotal_satang INTEGER NOT NULL CHECK (subtotal_satang >= 0),
    discount_satang INTEGER NOT NULL DEFAULT 0 CHECK (discount_satang >= 0),
    cutting_fee_total_satang INTEGER NOT NULL DEFAULT 0 CHECK (cutting_fee_total_satang >= 0),
    delivery_fee_satang INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_satang >= 0),
    delivery_fee_taxable INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_taxable IN (0, 1)),
    tax_satang INTEGER NOT NULL DEFAULT 0 CHECK (tax_satang >= 0),
    total_satang INTEGER NOT NULL CHECK (total_satang >= 0),
    estimated_weight_grams INTEGER NOT NULL DEFAULT 0 CHECK (estimated_weight_grams >= 0),
    valid_until_iso TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'CONVERTED', 'EXPIRED', 'CANCELLED')),
    converted_sales_order_id TEXT REFERENCES sales_orders(id),
    notes TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_quotations_outlet ON quotations(outlet_id, created_at);

CREATE TABLE IF NOT EXISTS quotation_items (
    id TEXT PRIMARY KEY,
    quotation_id TEXT NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
    variant_id TEXT NOT NULL REFERENCES item_variants(id),
    uom_pack_id TEXT REFERENCES variant_uom_packs(id) ON DELETE SET NULL,
    sold_uom_name TEXT NOT NULL,
    sold_qty_milli INTEGER NOT NULL CHECK (sold_qty_milli > 0),
    conversion_factor_milli INTEGER NOT NULL DEFAULT 1000 CHECK (conversion_factor_milli > 0),
    base_qty_milli INTEGER NOT NULL CHECK (base_qty_milli > 0),
    sold_unit_price_satang INTEGER NOT NULL CHECK (sold_unit_price_satang >= 0),
    cut_instructions TEXT NOT NULL DEFAULT '',
    cutting_fee_satang INTEGER NOT NULL DEFAULT 0 CHECK (cutting_fee_satang >= 0),
    line_total_satang INTEGER NOT NULL CHECK (line_total_satang >= 0),
    notes TEXT NOT NULL DEFAULT ''
);

-- 6. Sales Order Construction Extension Metadata (1:1 with sales_orders & sales_order_items)
CREATE TABLE IF NOT EXISTS sales_order_construction_meta (
    sales_order_id TEXT PRIMARY KEY REFERENCES sales_orders(id) ON DELETE CASCADE,
    customer_id TEXT REFERENCES customers(id),
    project_id TEXT REFERENCES customer_projects(id),
    customer_name_snapshot TEXT NOT NULL DEFAULT '',
    customer_tax_id_snapshot TEXT NOT NULL DEFAULT '',
    customer_branch_code_snapshot TEXT NOT NULL DEFAULT '00000',
    customer_address_snapshot TEXT NOT NULL DEFAULT '',
    project_name_snapshot TEXT NOT NULL DEFAULT '',
    price_tier_applied TEXT NOT NULL DEFAULT 'RETAIL' CHECK (price_tier_applied IN ('RETAIL', 'CONTRACTOR', 'WHOLESALE')),
    merchandise_subtotal_satang INTEGER NOT NULL DEFAULT 0 CHECK (merchandise_subtotal_satang >= 0),
    cutting_fee_total_satang INTEGER NOT NULL DEFAULT 0 CHECK (cutting_fee_total_satang >= 0),
    delivery_fee_satang INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_satang >= 0),
    delivery_fee_taxable INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_taxable IN (0, 1)),
    total_weight_grams INTEGER NOT NULL DEFAULT 0 CHECK (total_weight_grams >= 0),
    site_address TEXT NOT NULL DEFAULT '',
    truck_driver_note TEXT NOT NULL DEFAULT '',
    document_type TEXT NOT NULL DEFAULT 'ABB_RECEIPT' CHECK (document_type IN ('ABB_RECEIPT', 'FULL_TAX_INVOICE')),
    full_tax_invoice_no TEXT UNIQUE,
    payment_terms_mode TEXT NOT NULL DEFAULT 'IMMEDIATE' CHECK (payment_terms_mode IN ('IMMEDIATE', 'DEPOSIT', 'CREDIT_AR')),
    quotation_id TEXT REFERENCES quotations(id),
    credit_warning_bypassed INTEGER NOT NULL DEFAULT 0 CHECK (credit_warning_bypassed IN (0, 1))
);

CREATE TABLE IF NOT EXISTS sales_order_item_uom_meta (
    sales_order_item_id TEXT PRIMARY KEY REFERENCES sales_order_items(id) ON DELETE CASCADE,
    uom_pack_id TEXT REFERENCES variant_uom_packs(id) ON DELETE SET NULL,
    sold_uom_name TEXT NOT NULL,
    sold_qty_milli INTEGER NOT NULL CHECK (sold_qty_milli > 0),
    conversion_factor_milli INTEGER NOT NULL DEFAULT 1000 CHECK (conversion_factor_milli > 0),
    sold_unit_price_satang INTEGER NOT NULL CHECK (sold_unit_price_satang >= 0),
    cut_instructions TEXT NOT NULL DEFAULT '',
    cutting_fee_satang INTEGER NOT NULL DEFAULT 0 CHECK (cutting_fee_satang >= 0),
    serial_or_lot_tag TEXT NOT NULL DEFAULT '',
    warranty_until_iso TEXT,
    tint_formula_code TEXT NOT NULL DEFAULT '',
    bin_location_snapshot TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_soi_uom_serial_tint ON sales_order_item_uom_meta(serial_or_lot_tag, tint_formula_code);

-- 7. Partial Delivery Notes (DN-YYYYMMDD-XXXX)
CREATE TABLE IF NOT EXISTS delivery_orders (
    id TEXT PRIMARY KEY,
    delivery_number TEXT NOT NULL UNIQUE,
    sales_order_id TEXT NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
    outlet_id TEXT NOT NULL REFERENCES outlets(id),
    customer_id TEXT REFERENCES customers(id),
    project_id TEXT REFERENCES customer_projects(id),
    trip_sequence INTEGER NOT NULL CHECK (trip_sequence >= 1),
    site_address TEXT NOT NULL DEFAULT '',
    driver_or_plate TEXT NOT NULL DEFAULT '',
    receiver_name TEXT NOT NULL DEFAULT '',
    trip_weight_grams INTEGER NOT NULL DEFAULT 0 CHECK (trip_weight_grams >= 0),
    status TEXT NOT NULL DEFAULT 'DISPATCHED' CHECK (status IN ('PENDING_PICKING', 'DISPATCHED', 'DELIVERED', 'CANCELLED')),
    linked_yard_ticket_id TEXT REFERENCES kitchen_orders(id),
    notes TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    delivered_at TEXT,
    idempotency_key TEXT
);
CREATE INDEX IF NOT EXISTS idx_delivery_orders_so ON delivery_orders(sales_order_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_orders_idem ON delivery_orders(idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS delivery_order_items (
    id TEXT PRIMARY KEY,
    delivery_order_id TEXT NOT NULL REFERENCES delivery_orders(id) ON DELETE CASCADE,
    sales_order_item_id TEXT NOT NULL REFERENCES sales_order_items(id) ON DELETE CASCADE,
    variant_id TEXT NOT NULL REFERENCES item_variants(id),
    sold_uom_name TEXT NOT NULL,
    delivered_sold_qty_milli INTEGER NOT NULL CHECK (delivered_sold_qty_milli > 0),
    delivered_base_qty_milli INTEGER NOT NULL CHECK (delivered_base_qty_milli > 0),
    cut_instructions_snapshot TEXT NOT NULL DEFAULT '',
    bin_location_snapshot TEXT NOT NULL DEFAULT ''
);

-- 8. Accounts Receivable (Deposit + Credit AR + Multi-Invoice Allocations + Split Legs + WHT)
CREATE TABLE IF NOT EXISTS ar_invoices (
    id TEXT PRIMARY KEY,
    sales_order_id TEXT NOT NULL UNIQUE REFERENCES sales_orders(id) ON DELETE CASCADE,
    outlet_id TEXT NOT NULL REFERENCES outlets(id),
    customer_id TEXT NOT NULL REFERENCES customers(id),
    project_id TEXT REFERENCES customer_projects(id),
    invoice_number TEXT NOT NULL UNIQUE,
    invoice_kind TEXT NOT NULL CHECK (invoice_kind IN ('DEPOSIT_BALANCE', 'CREDIT_AR')),
    billed_satang INTEGER NOT NULL CHECK (billed_satang > 0),
    paid_satang INTEGER NOT NULL DEFAULT 0 CHECK (paid_satang >= 0),
    wht_settled_satang INTEGER NOT NULL DEFAULT 0 CHECK (wht_settled_satang >= 0),
    discount_settled_satang INTEGER NOT NULL DEFAULT 0 CHECK (discount_settled_satang >= 0),
    credit_note_satang INTEGER NOT NULL DEFAULT 0 CHECK (credit_note_satang >= 0),
    balance_satang INTEGER NOT NULL CHECK (balance_satang >= 0),
    due_date_iso TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PARTIAL', 'PAID', 'VOIDED')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_ar_invoices_customer ON ar_invoices(customer_id, status, due_date_iso);

CREATE TABLE IF NOT EXISTS ar_payments (
    id TEXT PRIMARY KEY,
    ar_receipt_number TEXT NOT NULL UNIQUE,
    entry_kind TEXT NOT NULL DEFAULT 'ORIGINAL' CHECK (entry_kind IN ('ORIGINAL', 'REVERSAL')),
    reversal_of_payment_id TEXT UNIQUE REFERENCES ar_payments(id),
    customer_id TEXT NOT NULL REFERENCES customers(id),
    outlet_id TEXT NOT NULL REFERENCES outlets(id),
    terminal_id TEXT NOT NULL REFERENCES pos_terminals(id),
    shift_id TEXT NOT NULL REFERENCES pos_shifts(id),
    cash_or_bank_received_satang INTEGER NOT NULL CHECK (cash_or_bank_received_satang >= 0),
    wht_deducted_satang INTEGER NOT NULL DEFAULT 0 CHECK (wht_deducted_satang >= 0),
    wht_certificate_ref TEXT NOT NULL DEFAULT '',
    settlement_discount_satang INTEGER NOT NULL DEFAULT 0 CHECK (settlement_discount_satang >= 0),
    total_settled_satang INTEGER NOT NULL CHECK (total_settled_satang > 0),
    notes TEXT NOT NULL DEFAULT '',
    received_by TEXT NOT NULL REFERENCES users(id),
    authorized_by_manager_id TEXT REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    idempotency_key TEXT
);
CREATE INDEX IF NOT EXISTS idx_ar_payments_shift ON ar_payments(shift_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ar_payments_idem ON ar_payments(idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS ar_payment_legs (
    id TEXT PRIMARY KEY,
    ar_payment_id TEXT NOT NULL REFERENCES ar_payments(id) ON DELETE RESTRICT,
    payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'PROMPTPAY_QR', 'CARD', 'BANK_TRANSFER')),
    amount_satang INTEGER NOT NULL CHECK (amount_satang > 0),
    slip_trans_ref_hash TEXT UNIQUE,
    linked_cash_movement_id TEXT REFERENCES cash_drawer_movements(id)
);

CREATE TABLE IF NOT EXISTS ar_payment_allocations (
    ar_payment_id TEXT NOT NULL REFERENCES ar_payments(id) ON DELETE RESTRICT,
    ar_invoice_id TEXT NOT NULL REFERENCES ar_invoices(id) ON DELETE RESTRICT,
    allocated_satang INTEGER NOT NULL CHECK (allocated_satang > 0),
    wht_share_satang INTEGER NOT NULL DEFAULT 0 CHECK (wht_share_satang >= 0),
    discount_share_satang INTEGER NOT NULL DEFAULT 0 CHECK (discount_share_satang >= 0),
    PRIMARY KEY (ar_payment_id, ar_invoice_id)
);

CREATE TABLE IF NOT EXISTS ar_billing_statements (
    id TEXT PRIMARY KEY,
    statement_number TEXT NOT NULL UNIQUE,
    outlet_id TEXT NOT NULL REFERENCES outlets(id),
    customer_id TEXT NOT NULL REFERENCES customers(id),
    project_id TEXT REFERENCES customer_projects(id),
    issue_date_iso TEXT NOT NULL,
    due_date_iso TEXT NOT NULL,
    total_balance_satang INTEGER NOT NULL CHECK (total_balance_satang > 0),
    status TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED', 'SETTLED', 'CANCELLED')),
    notes TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS ar_billing_statement_items (
    statement_id TEXT NOT NULL REFERENCES ar_billing_statements(id) ON DELETE CASCADE,
    ar_invoice_id TEXT NOT NULL REFERENCES ar_invoices(id) ON DELETE RESTRICT,
    snapshot_balance_satang INTEGER NOT NULL CHECK (snapshot_balance_satang > 0),
    PRIMARY KEY (statement_id, ar_invoice_id)
);

-- 9. Partial Returns & Credit Notes (CN-YYYYMMDD-XXXX with Discount Proration & Condition)
CREATE TABLE IF NOT EXISTS sales_returns (
    id TEXT PRIMARY KEY,
    credit_note_number TEXT NOT NULL UNIQUE,
    entry_kind TEXT NOT NULL DEFAULT 'ORIGINAL' CHECK (entry_kind IN ('ORIGINAL', 'REVERSAL')),
    reversal_of_return_id TEXT UNIQUE REFERENCES sales_returns(id),
    sales_order_id TEXT NOT NULL REFERENCES sales_orders(id) ON DELETE RESTRICT,
    outlet_id TEXT NOT NULL REFERENCES outlets(id),
    terminal_id TEXT NOT NULL REFERENCES pos_terminals(id),
    shift_id TEXT NOT NULL REFERENCES pos_shifts(id),
    customer_id TEXT REFERENCES customers(id),
    refund_method TEXT NOT NULL CHECK (refund_method IN ('CASH', 'BANK_TRANSFER', 'AR_CREDIT_OFFSET')),
    gross_items_return_satang INTEGER NOT NULL CHECK (gross_items_return_satang >= 0),
    prorated_bill_discount_satang INTEGER NOT NULL DEFAULT 0 CHECK (prorated_bill_discount_satang >= 0),
    restocking_fee_satang INTEGER NOT NULL DEFAULT 0 CHECK (restocking_fee_satang >= 0),
    subtotal_refund_satang INTEGER NOT NULL CHECK (subtotal_refund_satang >= 0),
    tax_refund_satang INTEGER NOT NULL DEFAULT 0 CHECK (tax_refund_satang >= 0),
    total_refund_satang INTEGER NOT NULL CHECK (total_refund_satang > 0),
    reason TEXT NOT NULL,
    linked_cash_movement_id TEXT REFERENCES cash_drawer_movements(id),
    authorized_by_manager_id TEXT NOT NULL REFERENCES users(id),
    performed_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    idempotency_key TEXT
);
CREATE INDEX IF NOT EXISTS idx_sales_returns_so ON sales_returns(sales_order_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_returns_idem ON sales_returns(idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS sales_return_items (
    id TEXT PRIMARY KEY,
    sales_return_id TEXT NOT NULL REFERENCES sales_returns(id) ON DELETE RESTRICT,
    sales_order_item_id TEXT NOT NULL REFERENCES sales_order_items(id) ON DELETE RESTRICT,
    variant_id TEXT NOT NULL REFERENCES item_variants(id),
    sold_uom_name TEXT NOT NULL,
    return_condition TEXT NOT NULL DEFAULT 'RESELLABLE' CHECK (return_condition IN ('RESELLABLE', 'DAMAGED')),
    returned_sold_qty_milli INTEGER NOT NULL CHECK (returned_sold_qty_milli > 0),
    returned_base_qty_milli INTEGER NOT NULL CHECK (returned_base_qty_milli > 0),
    gross_line_return_satang INTEGER NOT NULL CHECK (gross_line_return_satang >= 0),
    prorated_discount_satang INTEGER NOT NULL DEFAULT 0 CHECK (prorated_discount_satang >= 0),
    net_refund_line_satang INTEGER NOT NULL CHECK (net_refund_line_satang >= 0),
    restored_cogs_micro_baht INTEGER NOT NULL CHECK (restored_cogs_micro_baht >= 0)
);

-- Immutable Audit Triggers on Financial Ledger Tables (Append-Only; use REVERSAL entries)
CREATE TRIGGER IF NOT EXISTS trg_prevent_ar_payments_update
BEFORE UPDATE ON ar_payments
BEGIN
    SELECT RAISE(ABORT, 'Immutable Ledger Violation: ar_payments cannot be updated');
END;
CREATE TRIGGER IF NOT EXISTS trg_prevent_ar_payments_delete
BEFORE DELETE ON ar_payments
BEGIN
    SELECT RAISE(ABORT, 'Immutable Ledger Violation: ar_payments cannot be deleted');
END;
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
CREATE TRIGGER IF NOT EXISTS trg_prevent_ar_alloc_mutation
BEFORE UPDATE ON ar_payment_allocations
BEGIN
    SELECT RAISE(ABORT, 'Immutable Ledger Violation: ar_payment_allocations cannot be updated');
END;
CREATE TRIGGER IF NOT EXISTS trg_prevent_ar_alloc_delete
BEFORE DELETE ON ar_payment_allocations
BEGIN
    SELECT RAISE(ABORT, 'Immutable Ledger Violation: ar_payment_allocations cannot be deleted');
END;
CREATE TRIGGER IF NOT EXISTS trg_prevent_sales_returns_update
BEFORE UPDATE ON sales_returns
BEGIN
    SELECT RAISE(ABORT, 'Immutable Ledger Violation: sales_returns cannot be updated');
END;
CREATE TRIGGER IF NOT EXISTS trg_prevent_sales_returns_delete
BEFORE DELETE ON sales_returns
BEGIN
    SELECT RAISE(ABORT, 'Immutable Ledger Violation: sales_returns cannot be deleted');
END;
CREATE TRIGGER IF NOT EXISTS trg_prevent_sales_return_items_update
BEFORE UPDATE ON sales_return_items
BEGIN
    SELECT RAISE(ABORT, 'Immutable Ledger Violation: sales_return_items cannot be updated');
END;
CREATE TRIGGER IF NOT EXISTS trg_prevent_sales_return_items_delete
BEFORE DELETE ON sales_return_items
BEGIN
    SELECT RAISE(ABORT, 'Immutable Ledger Violation: sales_return_items cannot be deleted');
END;
