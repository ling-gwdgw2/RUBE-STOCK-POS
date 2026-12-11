//! Local QR Table Ordering, Signed Table Sessions & Guest Service Calls (`qr_guest.rs`).
//!
//! Mirrors `packages/core-engine/src/runtime/domains/qr-guest-domain.ts`.

use super::{
    enum_to_string, hmac_sha256_hex, new_prefixed_id, parse_enum_str, parse_iso_to_epoch_millis,
    utc_now_iso, CoreEngine,
};
use crate::domains::bom_dag::{
    compute_multilevel_bom_deductions, AppliedModifierInput, VariantStockSnapshot,
};
use rube_shared_contracts::currency::{
    compute_order_financial_totals, FiscalConfigDto, OrderFinancialComputationInput,
};
use rube_shared_contracts::fixed_point::Satang;
use rube_shared_contracts::ipc_commands::{
    ComponentRole, HeldBillCartLineDto, HeldBillRecordDto, ModifierDto, ModifierMode,
    PosOrderType,
};
use rube_shared_contracts::qr_ordering::{
    build_wifi_qr_payload, compute_guest_order_line_satang, normalize_qr_ordering_config,
    sanitize_guest_text, GuestEntryChannel, GuestOrderLineInputDto, GuestOrderLineSnapshotDto,
    GuestOrderRecordDto, GuestOrderType, GuestServiceCallDto, GuestServiceCallStatus,
    GuestServiceCallType, GuestTableBillLineDto, GuestTableBillOrderDto, GuestTableBillSummaryDto,
    QrGuestOrderStatus, QrOrderApprovalMode, QrOrderingConfigDto, TableQrSessionDto,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredTableSession {
    table_label: String,
    session_nonce: String,
    opened_by_name: String,
    opened_at_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTableQrSessionInput {
    pub outlet_id: Option<String>,
    pub table_label: String,
    pub opened_by_name: Option<String>,
    pub base_url: Option<String>,
    pub actor_user_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyTableQrTokenResult {
    pub valid: bool,
    pub expired: bool,
    pub session_nonce: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitGuestOrderInput {
    pub outlet_id: Option<String>,
    pub table_label: String,
    pub signed_token: Option<String>,
    pub customer_name: Option<String>,
    pub customer_note: Option<String>,
    pub client_submission_key: Option<String>,
    pub entry_channel: Option<GuestEntryChannel>,
    pub lines: Vec<GuestOrderLineInputDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitGuestServiceCallInput {
    pub outlet_id: Option<String>,
    pub table_label: String,
    pub signed_token: Option<String>,
    pub call_type: GuestServiceCallType,
    pub note: Option<String>,
    pub entry_channel: Option<GuestEntryChannel>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptGuestOrderResult {
    pub order: GuestOrderRecordDto,
    pub held_bill_id: String,
    pub kds_sequence_ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettleTableQrResult {
    pub revoked_session: bool,
    pub settled_orders_count: usize,
}

fn percent_encode_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{b:02X}"));
            }
        }
    }
    out
}

fn build_table_menu_url(base_url: &str, table_label: &str, token: &str, outlet_id: &str) -> String {
    let base = base_url.trim_end_matches('/');
    format!(
        "{base}/menu?table={}&token={}&outlet={}",
        percent_encode_component(table_label),
        percent_encode_component(token),
        percent_encode_component(outlet_id)
    )
}

fn build_table_nfc_url(base_url: &str, table_label: &str, token: &str, outlet_id: &str) -> String {
    let base = base_url.trim_end_matches('/');
    format!(
        "{base}/menu?table={}&token={}&outlet={}&ch=nfc",
        percent_encode_component(table_label),
        percent_encode_component(token),
        percent_encode_component(outlet_id)
    )
}

fn new_hex_nonce_16() -> String {
    let mut bytes = [0u8; 8];
    getrandom::getrandom(&mut bytes)
        .expect("OS CSPRNG failure while generating table QR session nonce");
    hex::encode(bytes)
}

impl CoreEngine {
    fn get_qr_ordering_config_on_db(&self, db: &Connection) -> QrOrderingConfigDto {
        let row: Option<(String, i64, Option<String>)> = db
            .query_row(
                "SELECT value, is_protected, hmac_signature_hex FROM store_config WHERE key = 'qr_ordering_config'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .ok()
            .flatten();
        let Some((value, is_protected, sig_opt)) = row else {
            return normalize_qr_ordering_config(None);
        };
        if is_protected == 1 {
            let valid = sig_opt
                .as_deref()
                .map(|s| self.verify_protected_config_hmac_hex("qr_ordering_config", &value, s))
                .unwrap_or(false);
            if !valid {
                // Fail-closed if tampered
                return normalize_qr_ordering_config(None);
            }
        }
        let parsed = serde_json::from_str::<QrOrderingConfigDto>(&value).ok();
        normalize_qr_ordering_config(parsed.as_ref())
    }

    pub fn get_qr_ordering_config(&self) -> Result<QrOrderingConfigDto, String> {
        self.pool
            .execute_read(|db| Ok(self.get_qr_ordering_config_on_db(db)))
    }

    pub fn update_qr_ordering_config(
        &self,
        next_cfg: QrOrderingConfigDto,
        updated_by_user_id: &str,
    ) -> Result<QrOrderingConfigDto, String> {
        let actor = if updated_by_user_id.trim().is_empty() {
            "USR-OWNER-01"
        } else {
            updated_by_user_id.trim()
        };
        let current = self.get_qr_ordering_config()?;
        let merged = normalize_qr_ordering_config(Some(&next_cfg));
        let serialized = serde_json::to_string(&merged).map_err(|e| e.to_string())?;

        self.pool.execute_write_immediate(|db| {
            self.upsert_protected_store_config_on_db(
                db,
                "qr_ordering_config",
                &serialized,
                actor,
            )?;
            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('QR_ORDERING_CONFIG_UPDATED', ?1, 'POS-TERM-01', 'qr_ordering_config', ?2, ?3)",
                params![
                    actor,
                    format!(
                        "enabled={}:port={}:mode={}:nfc={}",
                        current.enabled,
                        current.port,
                        enum_to_string(&current.approval_mode),
                        current.nfc_enabled.unwrap_or(false)
                    ),
                    format!(
                        "enabled={}:port={}:mode={}:nfc={}:tables={}",
                        merged.enabled,
                        merged.port,
                        enum_to_string(&merged.approval_mode),
                        merged.nfc_enabled.unwrap_or(false),
                        merged.table_labels.len()
                    )
                ],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })?;

        Ok(merged)
    }

    fn compute_table_qr_token(
        &self,
        outlet_id: &str,
        table_label: &str,
        session_nonce: &str,
    ) -> String {
        let payload = format!(
            "RUBE-QR-TABLE-V1:{outlet_id}:{}:{session_nonce}",
            table_label.trim().to_ascii_uppercase()
        );
        let hex_mac = hmac_sha256_hex(self.raw_hex_key_64.as_bytes(), &payload);
        let sig_prefix: String = hex_mac.chars().take(24).collect();
        format!("{session_nonce}.{sig_prefix}")
    }

    fn read_table_sessions_map_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
    ) -> Result<BTreeMap<String, StoredTableSession>, String> {
        let key = format!("qr_table_sessions_{outlet_id}");
        let raw: Option<String> = db
            .query_row("SELECT value FROM store_config WHERE key = ?1", params![key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(json) = raw else {
            return Ok(BTreeMap::new());
        };
        if json.trim().is_empty() {
            return Ok(BTreeMap::new());
        }
        serde_json::from_str::<BTreeMap<String, StoredTableSession>>(&json)
            .map_err(|e| format!("Corrupted store_config JSON for key '{key}': {e}"))
    }

    fn write_table_sessions_map_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        map: &BTreeMap<String, StoredTableSession>,
        actor_user_id: &str,
    ) -> Result<(), String> {
        let key = format!("qr_table_sessions_{outlet_id}");
        let json = serde_json::to_string(map).map_err(|e| e.to_string())?;
        db.execute(
            "INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
             VALUES (?1, ?2, 0, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             ON CONFLICT(key) DO UPDATE SET
               value = excluded.value,
               updated_by = excluded.updated_by,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            params![key, json, actor_user_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn open_table_qr_session(
        &self,
        input: OpenTableQrSessionInput,
    ) -> Result<TableQrSessionDto, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .unwrap_or("OUTLET-HQ")
            .to_string();
        let clean_table = sanitize_guest_text(&input.table_label, 24);
        if clean_table.is_empty() {
            return Err("HTTP 400 กรุณาระบุหมายเลขโต๊ะสำหรับสร้าง QR Session".to_string());
        }
        let actor = input
            .actor_user_id
            .as_deref()
            .unwrap_or("USR-CASHIER-01")
            .to_string();
        let opened_by_name = {
            let s = sanitize_guest_text(input.opened_by_name.as_deref().unwrap_or("Staff"), 60);
            if s.is_empty() { "Staff".to_string() } else { s }
        };
        let session_nonce = new_hex_nonce_16();
        let opened_at_iso = utc_now_iso();

        let cfg = self.pool.execute_write_immediate(|db| {
            let qr_cfg = self.get_qr_ordering_config_on_db(db);
            let mut map = self.read_table_sessions_map_on_db(db, &outlet_id)?;
            map.insert(
                clean_table.to_ascii_uppercase(),
                StoredTableSession {
                    table_label: clean_table.clone(),
                    session_nonce: session_nonce.clone(),
                    opened_by_name: opened_by_name.clone(),
                    opened_at_iso: opened_at_iso.clone(),
                },
            );
            self.write_table_sessions_map_on_db(db, &outlet_id, &map, &actor)?;
            Ok(qr_cfg)
        })?;

        let token = self.compute_table_qr_token(&outlet_id, &clean_table, &session_nonce);
        let default_base = format!("http://127.0.0.1:{}", cfg.port);
        let effective_base = input
            .base_url
            .as_deref()
            .unwrap_or(&default_base)
            .trim_end_matches('/');

        Ok(TableQrSessionDto {
            outlet_id: outlet_id.clone(),
            table_label: clean_table.clone(),
            session_nonce,
            token: token.clone(),
            menu_url: build_table_menu_url(effective_base, &clean_table, &token, &outlet_id),
            nfc_menu_url: Some(build_table_nfc_url(
                effective_base,
                &clean_table,
                &token,
                &outlet_id,
            )),
            wifi_qr_payload: build_wifi_qr_payload(
                &cfg.wifi_ssid,
                &cfg.wifi_password,
                cfg.wifi_security,
            ),
            opened_by_name,
            opened_at_iso,
        })
    }

    pub fn list_table_qr_sessions(
        &self,
        outlet_id: &str,
        base_url: Option<&str>,
    ) -> Result<Vec<TableQrSessionDto>, String> {
        self.pool.execute_read(|db| {
            let cfg = self.get_qr_ordering_config_on_db(db);
            let map = self.read_table_sessions_map_on_db(db, outlet_id)?;
            let default_base = format!("http://127.0.0.1:{}", cfg.port);
            let effective_base = base_url.unwrap_or(&default_base).trim_end_matches('/');
            let wifi = build_wifi_qr_payload(&cfg.wifi_ssid, &cfg.wifi_password, cfg.wifi_security);

            let mut list: Vec<TableQrSessionDto> = map
                .into_values()
                .map(|entry| {
                    let token = self.compute_table_qr_token(
                        outlet_id,
                        &entry.table_label,
                        &entry.session_nonce,
                    );
                    TableQrSessionDto {
                        outlet_id: outlet_id.to_string(),
                        table_label: entry.table_label.clone(),
                        session_nonce: entry.session_nonce,
                        token: token.clone(),
                        menu_url: build_table_menu_url(
                            effective_base,
                            &entry.table_label,
                            &token,
                            outlet_id,
                        ),
                        nfc_menu_url: Some(build_table_nfc_url(
                            effective_base,
                            &entry.table_label,
                            &token,
                            outlet_id,
                        )),
                        wifi_qr_payload: wifi.clone(),
                        opened_by_name: entry.opened_by_name,
                        opened_at_iso: entry.opened_at_iso,
                    }
                })
                .collect();
            list.sort_by(|a, b| a.table_label.cmp(&b.table_label));
            Ok(list)
        })
    }

    pub fn revoke_table_qr_session(
        &self,
        outlet_id: &str,
        table_label: &str,
        actor_user_id: &str,
    ) -> Result<bool, String> {
        let clean_table = sanitize_guest_text(table_label, 24);
        if clean_table.is_empty() {
            return Ok(false);
        }
        let actor = if actor_user_id.trim().is_empty() {
            "USR-CASHIER-01"
        } else {
            actor_user_id.trim()
        };
        self.pool.execute_write_immediate(|db| {
            let mut map = self.read_table_sessions_map_on_db(db, outlet_id)?;
            let removed = map.remove(&clean_table.to_ascii_uppercase()).is_some();
            if removed {
                self.write_table_sessions_map_on_db(db, outlet_id, &map, actor)?;
            }
            Ok(removed)
        })
    }

    fn verify_table_qr_token_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        table_label: &str,
        raw_token: &str,
    ) -> VerifyTableQrTokenResult {
        let clean_table = sanitize_guest_text(table_label, 24);
        let clean_token = raw_token.trim();
        if clean_table.is_empty() || clean_token.is_empty() {
            return VerifyTableQrTokenResult {
                valid: false,
                expired: false,
                session_nonce: None,
            };
        }
        let Some((nonce, _sig)) = clean_token.split_once('.') else {
            return VerifyTableQrTokenResult {
                valid: false,
                expired: true,
                session_nonce: None,
            };
        };
        if nonce.is_empty() {
            return VerifyTableQrTokenResult {
                valid: false,
                expired: true,
                session_nonce: None,
            };
        }
        let payload = format!(
            "RUBE-QR-TABLE-V1:{outlet_id}:{}:{nonce}",
            clean_table.to_ascii_uppercase()
        );
        let expected_full = hmac_sha256_hex(self.raw_hex_key_64.as_bytes(), &payload);
        let expected_tok = format!("{nonce}.{}", expected_full.chars().take(24).collect::<String>());
        use subtle::ConstantTimeEq;
        if clean_token.as_bytes().len() != expected_tok.as_bytes().len()
            || !bool::from(clean_token.as_bytes().ct_eq(expected_tok.as_bytes()))
        {
            return VerifyTableQrTokenResult {
                valid: false,
                expired: true,
                session_nonce: None,
            };
        }
        let Ok(map) = self.read_table_sessions_map_on_db(db, outlet_id) else {
            return VerifyTableQrTokenResult {
                valid: false,
                expired: true,
                session_nonce: None,
            };
        };
        match map.get(&clean_table.to_ascii_uppercase()) {
            Some(sess) if sess.session_nonce == nonce => VerifyTableQrTokenResult {
                valid: true,
                expired: false,
                session_nonce: Some(nonce.to_string()),
            },
            _ => VerifyTableQrTokenResult {
                valid: false,
                expired: true,
                session_nonce: None,
            },
        }
    }

    pub fn verify_table_qr_token(
        &self,
        outlet_id: &str,
        table_label: &str,
        raw_token: &str,
    ) -> Result<VerifyTableQrTokenResult, String> {
        self.pool
            .execute_read(|db| Ok(self.verify_table_qr_token_on_db(db, outlet_id, table_label, raw_token)))
    }

    pub(crate) fn read_guest_orders_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
    ) -> Result<Vec<GuestOrderRecordDto>, String> {
        let key = format!("qr_guest_orders_{outlet_id}");
        let raw: Option<String> = db
            .query_row("SELECT value FROM store_config WHERE key = ?1", params![key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(json) = raw else {
            return Ok(Vec::new());
        };
        if json.trim().is_empty() {
            return Ok(Vec::new());
        }
        serde_json::from_str::<Vec<GuestOrderRecordDto>>(&json)
            .map_err(|e| format!("Corrupted store_config JSON for key '{key}': {e}"))
    }

    pub(crate) fn write_guest_orders_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        orders: &[GuestOrderRecordDto],
        actor_user_id: &str,
    ) -> Result<(), String> {
        let key = format!("qr_guest_orders_{outlet_id}");
        // R1-M03: Partition active guest orders before capping to 200 so active kitchen/table orders are never truncated
        let json = if orders.len() > 200 {
            let mut active: Vec<&GuestOrderRecordDto> = Vec::new();
            let mut terminal: Vec<&GuestOrderRecordDto> = Vec::new();
            for o in orders {
                if matches!(
                    o.status,
                    QrGuestOrderStatus::Served
                        | QrGuestOrderStatus::Settled
                        | QrGuestOrderStatus::Rejected
                ) {
                    terminal.push(o);
                } else {
                    active.push(o);
                }
            }
            let terminal_keep = 200usize.saturating_sub(active.len());
            let mut retained: Vec<&GuestOrderRecordDto> =
                Vec::with_capacity(active.len() + terminal_keep.min(terminal.len()));
            retained.extend(active);
            retained.extend(terminal.into_iter().take(terminal_keep));
            serde_json::to_string(&retained).map_err(|e| e.to_string())?
        } else {
            serde_json::to_string(orders).map_err(|e| e.to_string())?
        };
        db.execute(
            "INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
             VALUES (?1, ?2, 0, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             ON CONFLICT(key) DO UPDATE SET
               value = excluded.value,
               updated_by = excluded.updated_by,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            params![key, json, actor_user_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn hydrate_guest_order_kds_status_on_db(
        &self,
        db: &Connection,
        mut order: GuestOrderRecordDto,
    ) -> GuestOrderRecordDto {
        if order.settled_at_iso.is_some() && order.status != QrGuestOrderStatus::Rejected {
            order.status = QrGuestOrderStatus::Settled;
            return order;
        }
        let Some(ref kds_so_id) = order.kds_sales_order_id else {
            return order;
        };
        if matches!(
            order.status,
            QrGuestOrderStatus::PendingConfirm | QrGuestOrderStatus::Rejected
        ) {
            return order;
        }
        let statuses: Vec<String> = db
            .prepare("SELECT status FROM kitchen_orders WHERE sales_order_id = ?1 AND status != 'CANCELLED'")
            .ok()
            .and_then(|mut stmt| {
                stmt.query_map(params![kds_so_id], |r| r.get::<_, String>(0))
                    .ok()
                    .map(|rows| rows.filter_map(Result::ok).collect())
            })
            .unwrap_or_default();
        if statuses.is_empty() {
            return order;
        }
        order.status = if statuses.iter().all(|s| s == "SERVED") {
            QrGuestOrderStatus::Served
        } else if statuses.iter().all(|s| s == "READY" || s == "SERVED") {
            QrGuestOrderStatus::Ready
        } else if statuses
            .iter()
            .any(|s| matches!(s.as_str(), "PREPARING" | "READY" | "SERVED"))
        {
            QrGuestOrderStatus::Preparing
        } else {
            QrGuestOrderStatus::Accepted
        };
        order
    }

    fn compute_required_deductions_for_lines_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        lines: &[(&str, i64, &[String])],
    ) -> Result<HashMap<String, (String, i64, i64)>, String> {
        let mut catalog_stock: HashMap<String, (String, i64, VariantStockSnapshot)> =
            HashMap::new();
        {
            let mut stmt = db
                .prepare(
                    "SELECT v.id, i.name,
                            COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht),
                            COALESCE(il.in_stock_milli, 0),
                            i.is_composite, i.use_production
                     FROM item_variants v
                     JOIN items i ON i.id = v.item_id
                     LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![outlet_id], |r| {
                    let vid: String = r.get(0)?;
                    let name: String = r.get(1)?;
                    let mac: i64 = r.get(2)?;
                    let stock: i64 = r.get(3)?;
                    let is_comp = r.get::<_, i64>(4)? == 1;
                    let use_prod = r.get::<_, i64>(5)? == 1;
                    Ok((vid, name, mac, stock, is_comp, use_prod))
                })
                .map_err(|e| e.to_string())?;
            for r in rows {
                let (vid, name, mac, stock, is_comp, use_prod) = r.map_err(|e| e.to_string())?;
                catalog_stock.insert(
                    vid.clone(),
                    (
                        name,
                        stock,
                        VariantStockSnapshot {
                            variant_id: vid,
                            is_composite: is_comp,
                            use_production: use_prod,
                            average_cost_micro_baht: mac,
                        },
                    ),
                );
            }
        }
        let snap_map: HashMap<String, VariantStockSnapshot> = catalog_stock
            .iter()
            .map(|(k, v)| (k.clone(), v.2.clone()))
            .collect();
        let edges = self.list_bom_edges_on_db(db)?;

        let mod_map: HashMap<String, ModifierDto> = {
            let mut stmt = db
                .prepare(
                    "SELECT id, modifier_group_id, name, price_delta_satang, modifier_mode,
                            component_variant_id, quantity_delta_milli, target_component_role, scale_basis_points
                     FROM modifiers",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    let mode_str: String = r.get(4)?;
                    let role_opt: Option<String> = r.get(7)?;
                    Ok(ModifierDto {
                        id: r.get(0)?,
                        modifier_group_id: r.get(1)?,
                        name: r.get(2)?,
                        price_delta_satang: r.get(3)?,
                        modifier_mode: parse_enum_str(&mode_str)
                            .unwrap_or(ModifierMode::FixedQtyDelta),
                        component_variant_id: r.get(5)?,
                        quantity_delta_milli: r.get(6)?,
                        target_component_role: role_opt
                            .and_then(|s| parse_enum_str::<ComponentRole>(&s)),
                        scale_basis_points: r.get(8)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            let mut m = HashMap::new();
            for row in rows {
                let dto = row.map_err(|e| e.to_string())?;
                m.insert(dto.id.clone(), dto);
            }
            m
        };

        let mut req_map: HashMap<String, (String, i64, i64)> = HashMap::new();
        for &(var_id, qty_milli, mod_ids) in lines {
            let Some((_, _, snap)) = catalog_stock.get(var_id) else {
                return Err(format!("HTTP 400 เมนูที่เลือกไม่พร้อมจำหน่าย ({var_id})"));
            };
            let applied: Vec<AppliedModifierInput> = mod_ids
                .iter()
                .filter_map(|id| mod_map.get(id))
                .map(|m| AppliedModifierInput {
                    modifier_mode: m.modifier_mode,
                    component_variant_id: m.component_variant_id.clone(),
                    quantity_delta_milli: m.quantity_delta_milli,
                    target_component_role: m.target_component_role,
                    scale_basis_points: m.scale_basis_points,
                })
                .collect();

            let has_edges = edges.iter().any(|e| e.composite_variant_id == snap.variant_id);
            let no_bom_comp = snap.is_composite && !snap.use_production && !has_edges;
            let eff_snap = if no_bom_comp {
                VariantStockSnapshot {
                    is_composite: false,
                    ..snap.clone()
                }
            } else {
                snap.clone()
            };

            let deds = compute_multilevel_bom_deductions(
                &eff_snap,
                qty_milli,
                &applied,
                &snap_map,
                &edges,
            )
            .map_err(|e| e.to_string())?;
            for d in deds {
                if no_bom_comp && d.variant_id == snap.variant_id {
                    continue;
                }
                if d.quantity_change_milli >= 0 {
                    continue;
                }
                let (t_name, t_stock) = catalog_stock
                    .get(&d.variant_id)
                    .map(|x| (x.0.clone(), x.1))
                    .unwrap_or_else(|| (d.variant_id.clone(), 0));
                let needed = -d.quantity_change_milli;
                req_map
                    .entry(d.variant_id)
                    .and_modify(|e| e.1 += needed)
                    .or_insert((t_name, needed, t_stock));
            }
        }
        Ok(req_map)
    }

    pub fn compute_guest_menu_availability_map(
        &self,
        outlet_id: &str,
    ) -> Result<HashMap<String, bool>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT v.id FROM item_variants v
                     JOIN items i ON i.id = v.item_id
                     WHERE v.active = 1 AND i.active = 1 AND i.is_weighted_scale = 0",
                )
                .map_err(|e| e.to_string())?;
            let ids: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            let mut out = HashMap::new();
            for vid in ids {
                let empty: &[String] = &[];
                let available = match self.compute_required_deductions_for_lines_on_db(
                    db,
                    outlet_id,
                    &[(&vid, 1_000, empty)],
                ) {
                    Ok(req) => req.values().all(|&(_, needed, avail)| avail >= needed),
                    Err(_) => false,
                };
                out.insert(vid, available);
            }
            Ok(out)
        })
    }

    fn dispatch_guest_order_to_kds_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        guest_order: &GuestOrderRecordDto,
        actor_user_id: &str,
    ) -> Result<(String, Vec<i64>), String> {
        let shift_id: Option<String> = db
            .query_row(
                "SELECT id FROM pos_shifts WHERE outlet_id = ?1
                 ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END ASC, opened_at DESC LIMIT 1",
                params![outlet_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(shift_id) = shift_id else {
            return Err("HTTP 409 กรุณาเปิดกะการขายก่อนรับออเดอร์เข้าจอครัว KDS".to_string());
        };

        let valid_cashier: String = db
            .query_row(
                "SELECT id FROM users WHERE id = ?1 LIMIT 1",
                params![actor_user_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .or_else(|| {
                db.query_row("SELECT id FROM users ORDER BY rowid ASC LIMIT 1", [], |r| r.get(0))
                    .ok()
            })
            .unwrap_or_else(|| "USR-OWNER-01".to_string());

        let terminal_id: String = db
            .query_row(
                "SELECT id FROM pos_terminals WHERE outlet_id = ?1 ORDER BY rowid ASC LIMIT 1",
                params![outlet_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| "POS-TERM-01".to_string());

        let kds_sales_order_id = new_prefixed_id("SO-QRKDS");
        let kds_receipt_no = format!("QRKDS-{}-{}", guest_order.order_code, new_hex_nonce_16());
        let order_type_str = enum_to_string(&guest_order.order_type);

        db.execute(
            "INSERT INTO sales_orders (
               id, idempotency_key, receipt_number, abb_tax_invoice_no,
               outlet_id, terminal_id, shift_id, cashier_id,
               order_type, table_or_queue_no, status, tax_mode,
               subtotal_satang, discount_satang, tax_satang, total_satang, total_cogs_micro_baht
             ) VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7, ?8, ?9, 'OPEN', 'NONE', 0, 0, 0, 0, 0)",
            params![
                kds_sales_order_id,
                format!("QR-KDS-{}", guest_order.id),
                kds_receipt_no,
                outlet_id,
                terminal_id,
                shift_id,
                valid_cashier,
                order_type_str,
                guest_order.table_label
            ],
        )
        .map_err(|e| e.to_string())?;

        struct KoItem {
            sales_order_item_id: String,
            item_name: String,
            modifiers_summary: Option<String>,
            quantity_milli: i64,
        }
        let mut by_station: BTreeMap<String, Vec<KoItem>> = BTreeMap::new();

        for line in &guest_order.lines {
            let soi_id = new_prefixed_id("SOI-QR");
            let mut note_parts = Vec::new();
            if !line.note.is_empty() {
                note_parts.push(line.note.clone());
            }
            if !guest_order.customer_note.is_empty() {
                note_parts.push(guest_order.customer_note.clone());
            }
            let combined_note = if note_parts.is_empty() {
                None
            } else {
                Some(note_parts.join(" | "))
            };
            db.execute(
                "INSERT INTO sales_order_items (
                   id, sales_order_id, variant_id, quantity_milli, unit_price_satang,
                   modifiers_total_satang, discount_satang, line_total_satang, line_cogs_micro_baht, notes
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, 0, ?8)",
                params![
                    soi_id,
                    kds_sales_order_id,
                    line.variant_id,
                    line.quantity_milli,
                    line.unit_price_satang,
                    line.modifiers_total_satang,
                    line.line_total_satang,
                    combined_note
                ],
            )
            .map_err(|e| e.to_string())?;

            let st_raw: String = db
                .query_row(
                    "SELECT COALESCE(c.kitchen_station, 'MAIN')
                     FROM item_variants v
                     JOIN items i ON i.id = v.item_id
                     LEFT JOIN categories c ON c.id = i.category_id
                     WHERE v.id = ?1",
                    params![line.variant_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .unwrap_or_else(|| "MAIN".to_string());
            let st_up = st_raw.trim().to_ascii_uppercase();
            let station = if st_up.is_empty() || st_up == "NONE" || st_up == "PREP" {
                "MAIN".to_string()
            } else {
                st_up
            };

            let mut mod_parts = Vec::new();
            if !line.modifier_names.is_empty() {
                mod_parts.push(line.modifier_names.join(", "));
            }
            if !line.note.is_empty() {
                mod_parts.push(format!("[Note: {}]", line.note));
            }
            if !guest_order.customer_note.is_empty() {
                mod_parts.push(format!("[{}]", guest_order.customer_note));
            }
            let mods_summary = if mod_parts.is_empty() {
                None
            } else {
                Some(mod_parts.join(" · "))
            };
            by_station.entry(station).or_default().push(KoItem {
                sales_order_item_id: soi_id,
                item_name: line.item_name.clone(),
                modifiers_summary: mods_summary,
                quantity_milli: line.quantity_milli,
            });
        }

        let mut seq_ids = Vec::new();
        let queue_label = format!("{} · {}", guest_order.table_label, guest_order.order_code);
        for (station, st_lines) in by_station {
            let ko_id = new_prefixed_id("KO-QR");
            db.execute(
                "INSERT INTO kitchen_orders (id, sales_order_id, outlet_id, station, queue_number, status)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'QUEUED')",
                params![ko_id, kds_sales_order_id, outlet_id, station, queue_label],
            )
            .map_err(|e| e.to_string())?;
            seq_ids.push(db.last_insert_rowid());

            for sl in st_lines {
                db.execute(
                    "INSERT INTO kitchen_order_items (
                       id, kitchen_order_id, sales_order_item_id, item_summary_text,
                       modifiers_summary_text, quantity_milli, status
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'PENDING')",
                    params![
                        new_prefixed_id("KOI-QR"),
                        ko_id,
                        sl.sales_order_item_id,
                        sl.item_name,
                        sl.modifiers_summary,
                        sl.quantity_milli
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        Ok((kds_sales_order_id, seq_ids))
    }

    fn merge_guest_order_into_held_bill_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        guest_order: &GuestOrderRecordDto,
        fiscal: &FiscalConfigDto,
        actor_user_id: &str,
        actor_display_name: &str,
        kds_sales_order_id: Option<&str>,
    ) -> Result<String, String> {
        let held_bills = self.read_held_bills_on_db(db, outlet_id)?;
        let target_upper = guest_order.table_label.trim().to_ascii_uppercase();
        let existing = held_bills
            .iter()
            .find(|b| b.reference_label.trim().to_ascii_uppercase() == target_upper)
            .cloned();
        if existing.is_none() {
            self.assert_new_held_bill_capacity(held_bills.len())?;
        }
        let held_bill_id = existing
            .as_ref()
            .map(|b| b.id.clone())
            .unwrap_or_else(|| new_prefixed_id("HOLD-QR"));

        let mut cart: Vec<HeldBillCartLineDto> = existing
            .as_ref()
            .map(|b| {
                b.cart
                    .iter()
                    .map(|c| self.normalize_held_cart_line(c, &held_bill_id, true, None))
                    .collect()
            })
            .unwrap_or_default();

        for line in &guest_order.lines {
            let mut sorted_mods = line.selected_modifier_ids.clone();
            sorted_mods.sort();
            let note_tag = if line.note.is_empty() {
                String::new()
            } else {
                format!("::note:{}", line.note)
            };
            let cart_key = format!("{}::{}{}::kds", line.variant_id, sorted_mods.join(","), note_tag);
            if let Some(pos) = cart.iter().position(|c| c.cart_key == cart_key) {
                let next_qty = cart[pos].quantity_milli + line.quantity_milli;
                cart[pos].quantity_milli = next_qty;
                cart[pos].kds_dispatched = Some(true);
                cart[pos].held_line_locked = Some(true);
                cart[pos].locked_min_qty_milli = Some(
                    cart[pos]
                        .locked_min_qty_milli
                        .unwrap_or(cart[pos].quantity_milli)
                        .max(next_qty),
                );
                cart[pos].held_bill_origin_id = Some(held_bill_id.clone());
            } else {
                cart.push(HeldBillCartLineDto {
                    cart_key,
                    variant_id: line.variant_id.clone(),
                    item_name: line.item_name.clone(),
                    variant_name: line.variant_name.clone(),
                    sku: line.sku.clone(),
                    unit_name: line.unit_name.clone(),
                    quantity_milli: line.quantity_milli,
                    unit_price_satang: line.unit_price_satang,
                    override_line_total_satang: None,
                    selected_modifier_ids: sorted_mods,
                    is_weighted_scale: false,
                    scale_badge_text: None,
                    kds_dispatched: Some(true),
                    guest_note: if line.note.is_empty() {
                        None
                    } else {
                        Some(line.note.clone())
                    },
                    held_line_locked: Some(true),
                    locked_min_qty_milli: Some(line.quantity_milli),
                    held_bill_origin_id: Some(held_bill_id.clone()),
                    uom_pack_id: None,
                    sold_uom_name: None,
                    sold_qty_milli: None,
                    sold_unit_price_satang: None,
                    conversion_factor_milli: None,
                    cut_instructions: None,
                    cutting_fee_satang: None,
                    serial_or_lot_tag: None,
                    warranty_until_iso: None,
                    tint_formula_code: None,
                });
            }
        }

        let bill_tax_mode = existing
            .as_ref()
            .map(|b| b.tax_mode)
            .unwrap_or(fiscal.default_tax_mode);
        let merged_total = self.compute_held_bill_total_satang_on_db(
            db,
            &cart,
            bill_tax_mode,
            existing.as_ref().and_then(|b| b.discount_mode),
            existing.as_ref().and_then(|b| b.discount_input.as_deref()),
        )?;

        let mut linked_guest = existing
            .as_ref()
            .and_then(|b| b.linked_guest_order_ids.clone())
            .unwrap_or_default();
        if !linked_guest.contains(&guest_order.id) {
            linked_guest.push(guest_order.id.clone());
        }

        let mut linked_kds = existing
            .as_ref()
            .and_then(|b| b.linked_kds_sales_order_ids.clone())
            .unwrap_or_default();
        if let Some(kid) = kds_sales_order_id {
            if !linked_kds.iter().any(|x| x == kid) {
                linked_kds.push(kid.to_string());
            }
        }

        let updated_bill = HeldBillRecordDto {
            id: held_bill_id.clone(),
            outlet_id: outlet_id.to_string(),
            reference_label: guest_order.table_label.clone(),
            order_type: match guest_order.order_type {
                GuestOrderType::Takeaway => PosOrderType::Takeaway,
                GuestOrderType::DineIn => PosOrderType::DineIn,
            },
            tax_mode: bill_tax_mode,
            discount_mode: existing.as_ref().and_then(|b| b.discount_mode),
            discount_input: existing.as_ref().and_then(|b| b.discount_input.clone()),
            cart,
            total_satang: merged_total,
            held_by_name: existing
                .as_ref()
                .map(|b| b.held_by_name.clone())
                .unwrap_or_else(|| format!("QR · {actor_display_name}")),
            held_at_iso: existing
                .as_ref()
                .map(|b| b.held_at_iso.clone())
                .unwrap_or_else(utc_now_iso),
            version: Some(existing.as_ref().and_then(|b| b.version).unwrap_or(0) + 1),
            active_claim_token: existing.as_ref().and_then(|b| b.active_claim_token.clone()),
            active_claimed_by_user_id: existing
                .as_ref()
                .and_then(|b| b.active_claimed_by_user_id.clone()),
            active_claimed_by_name: existing
                .as_ref()
                .and_then(|b| b.active_claimed_by_name.clone()),
            active_claimed_at_iso: existing
                .as_ref()
                .and_then(|b| b.active_claimed_at_iso.clone()),
            linked_guest_order_ids: if linked_guest.is_empty() {
                None
            } else {
                Some(linked_guest)
            },
            linked_kds_sales_order_ids: if linked_kds.is_empty() {
                None
            } else {
                Some(linked_kds)
            },
        };

        let mut next_list = Vec::with_capacity(held_bills.len() + 1);
        next_list.push(updated_bill);
        for b in held_bills {
            if b.id != held_bill_id {
                next_list.push(b);
            }
        }
        self.write_held_bills_on_db(db, outlet_id, &next_list, actor_user_id)?;
        Ok(held_bill_id)
    }

    fn validate_modifier_selections_on_db(
        &self,
        db: &Connection,
        _is_composite_item: bool,
        selected_mod_ids: &[String],
        item_id: &str,
    ) -> Result<Vec<(String, String, Satang)>, String> {
        let groups: Vec<(String, String, String, i64, i64, i64)> = {
            let mut stmt = db
                .prepare(
                    "SELECT g.id, g.name, g.selection_type, g.min_selections, g.max_selections,
                            (SELECT COUNT(*) FROM modifiers m WHERE m.modifier_group_id = g.id)
                     FROM modifier_groups g",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut list = Vec::new();
            for r in rows {
                list.push(r.map_err(|e| e.to_string())?);
            }
            list
        };

        let mod_map: HashMap<String, (String, String, Satang)> = {
            let mut stmt = db
                .prepare("SELECT id, modifier_group_id, name, price_delta_satang FROM modifiers")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Satang>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut map = HashMap::new();
            for r in rows {
                let (id, gid, name, delta) = r.map_err(|e| e.to_string())?;
                map.insert(id, (gid, name, delta));
            }
            map
        };

        let explicit_group_ids =
            self.resolve_item_modifier_group_ids_on_db(db, item_id, None, None)?;
        let allowed_set: Option<HashSet<String>> =
            explicit_group_ids.map(|v| v.into_iter().collect());

        let mut picked = Vec::new();
        let mut by_group: HashMap<String, i64> = HashMap::new();
        for mid in selected_mod_ids {
            let Some((gid, name, delta)) = mod_map.get(mid) else {
                return Err(format!("HTTP 400 ไม่พบตัวเลือกเสริมที่เลือก ({mid})"));
            };
            if let Some(ref set) = allowed_set {
                if !set.contains(gid) {
                    return Err(format!("HTTP 400 ตัวเลือกเสริม \"{name}\" ไม่ได้ผูกไว้กับเมนูนี้"));
                }
            }
            picked.push((mid.clone(), name.clone(), *delta));
            *by_group.entry(gid.clone()).or_insert(0) += 1;
        }

        for (gid, g_name, sel_type, min_sel, max_sel, mods_count) in groups {
            if let Some(ref set) = allowed_set {
                if !set.contains(&gid) {
                    continue;
                }
            }
            let count = *by_group.get(&gid).unwrap_or(&0);
            if count > 0 {
                if sel_type == "SINGLE" && count > 1 {
                    return Err(format!("HTTP 400 กลุ่มตัวเลือก \"{g_name}\" เลือกได้เพียง 1 รายการ"));
                }
                if count > max_sel {
                    return Err(format!(
                        "HTTP 400 กลุ่มตัวเลือก \"{g_name}\" เลือกได้ไม่เกิน {max_sel} รายการ"
                    ));
                }
            }
            // R1-M05: Only enforce required modifier groups that are actually bound to this item
            let enforce_req = allowed_set.is_some();
            if enforce_req && min_sel > 0 && mods_count > 0 && count < min_sel {
                return Err(format!(
                    "HTTP 400 กรุณาเลือก \"{g_name}\" อย่างน้อย {min_sel} รายการ"
                ));
            }
        }
        Ok(picked)
    }

    pub fn submit_guest_order(&self, input: SubmitGuestOrderInput) -> Result<GuestOrderRecordDto, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .unwrap_or("OUTLET-HQ")
            .to_string();
        if input.lines.is_empty() {
            return Err("HTTP 400 กรุณาเลือกเมนูอย่างน้อย 1 รายการก่อนส่งออเดอร์".to_string());
        }
        if input.lines.len() > 50 {
            return Err("HTTP 400 จำนวนรายการต่อคำสั่งซื้อเกินขีดจำกัด 50 รายการ".to_string());
        }

        self.pool.execute_write_immediate(|db| {
            let qr_cfg = self.get_qr_ordering_config_on_db(db);
            if !qr_cfg.enabled {
                return Err("HTTP 503 ระบบสั่งอาหารผ่าน QR ปิดรับออเดอร์ชั่วคราว".to_string());
            }
            let fiscal = self.get_fiscal_config_on_db(db)?;
            let requested_table = sanitize_guest_text(&input.table_label, 24);
            if requested_table.is_empty() {
                return Err("HTTP 400 กรุณาเลือกหมายเลขโต๊ะก่อนส่งออเดอร์".to_string());
            }

            let provided_token = input.signed_token.as_deref().map(str::trim).unwrap_or("");
            let mut is_signed_table_session = false;
            let mut table_session_nonce: Option<String> = None;

            if !provided_token.is_empty() {
                let verified =
                    self.verify_table_qr_token_on_db(db, &outlet_id, &requested_table, provided_token);
                if !verified.valid {
                    return Err(
                        "HTTP 403 QR โต๊ะนี้หมดอายุหรือถูกปิดบิลแล้ว กรุณาขอใบ QR ใหม่จากพนักงาน"
                            .to_string(),
                    );
                }
                is_signed_table_session = true;
                table_session_nonce = verified.session_nonce;
            } else if !qr_cfg.allow_open_table_selection {
                return Err(
                    "HTTP 403 ร้านนี้เปิดรับเฉพาะออเดอร์ที่สแกนจากใบ QR ประจำโต๊ะเท่านั้น"
                        .to_string(),
                );
            }

            let matched_canonical = qr_cfg
                .table_labels
                .iter()
                .find(|lbl| lbl.trim().eq_ignore_ascii_case(&requested_table))
                .cloned();
            if !is_signed_table_session && matched_canonical.is_none() {
                return Err(format!(
                    "HTTP 400 ไม่พบหมายเลขโต๊ะ \"{requested_table}\" ในรายการโต๊ะของร้าน"
                ));
            }
            let canonical_table = matched_canonical.unwrap_or(requested_table);
            let order_type = if canonical_table.eq_ignore_ascii_case("TAKEAWAY")
                || canonical_table.contains("กลับบ้าน")
            {
                GuestOrderType::Takeaway
            } else {
                GuestOrderType::DineIn
            };

            let existing_orders = self.read_guest_orders_on_db(db, &outlet_id)?;
            let clean_sub_key =
                sanitize_guest_text(input.client_submission_key.as_deref().unwrap_or(""), 64);
            if !clean_sub_key.is_empty() {
                if let Some(dup) = existing_orders.iter().find(|o| {
                    o.client_submission_key.as_deref() == Some(&clean_sub_key)
                        && o.table_label.eq_ignore_ascii_case(&canonical_table)
                }) {
                    return Ok(self.hydrate_guest_order_kds_status_on_db(db, dup.clone()));
                }
            }

            let mut snapshots = Vec::with_capacity(input.lines.len());
            let mut subtotal_satang: Satang = 0;

            for req_line in &input.lines {
                let variant_id = sanitize_guest_text(&req_line.variant_id, 80);
                let qty_count = req_line.quantity_count;
                if variant_id.is_empty() || qty_count < 1 {
                    return Err("HTTP 400 ข้อมูลจำนวนเมนูไม่ถูกต้อง".to_string());
                }
                if qty_count > qr_cfg.max_qty_per_item {
                    return Err(format!(
                        "HTTP 400 สั่งได้สูงสุด {} ที่ต่อเมนูในหนึ่งครั้ง",
                        qr_cfg.max_qty_per_item
                    ));
                }

                let v_row: Option<(
                    String,
                    String,
                    String,
                    Satang,
                    i64,
                    String,
                    String,
                    i64,
                    i64,
                    i64,
                    Option<String>,
                    String,
                )> = db
                    .query_row(
                        "SELECT v.item_id, v.sku, v.variant_name, v.price_satang, v.active,
                                i.name, i.unit_name, i.is_composite, i.is_weighted_scale, i.active,
                                i.category_id, COALESCE(c.kitchen_station, 'MAIN')
                         FROM item_variants v
                         JOIN items i ON i.id = v.item_id
                         LEFT JOIN categories c ON c.id = i.category_id
                         WHERE v.id = ?1",
                        params![variant_id],
                        |r| {
                            Ok((
                                r.get(0)?,
                                r.get(1)?,
                                r.get(2)?,
                                r.get(3)?,
                                r.get(4)?,
                                r.get(5)?,
                                r.get(6)?,
                                r.get(7)?,
                                r.get(8)?,
                                r.get(9)?,
                                r.get(10)?,
                                r.get(11)?,
                            ))
                        },
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                let Some((
                    item_id,
                    sku,
                    variant_name,
                    price_satang,
                    var_active,
                    item_name,
                    unit_name,
                    is_comp,
                    is_weighted,
                    item_active,
                    cat_id_opt,
                    k_station,
                )) = v_row
                else {
                    return Err(format!("HTTP 400 เมนูที่เลือกไม่พร้อมจำหน่าย ({variant_id})"));
                };
                if var_active != 1 || item_active != 1 {
                    return Err(format!("HTTP 400 เมนูที่เลือกไม่พร้อมจำหน่าย ({variant_id})"));
                }
                if cat_id_opt.as_deref() == Some("CAT-RAW")
                    || k_station.eq_ignore_ascii_case("PREP")
                {
                    return Err("HTTP 403 ไม่อนุญาตให้สั่งรายการวัตถุดิบหลังร้าน".to_string());
                }
                if is_weighted == 1 {
                    return Err(
                        "HTTP 400 สินค้าชั่งน้ำหนักตามจริงไม่สามารถสั่งผ่าน QR ประจำโต๊ะได้"
                            .to_string(),
                    );
                }

                let qty_milli = qty_count * 1_000;
                let mut seen_mods = HashSet::new();
                let mut unique_mod_ids = Vec::new();
                for mid in req_line.selected_modifier_ids.as_deref().unwrap_or(&[]) {
                    let clean = sanitize_guest_text(mid, 80);
                    if !clean.is_empty() && seen_mods.insert(clean.clone()) {
                        unique_mod_ids.push(clean);
                    }
                }
                let picked_mods = self.validate_modifier_selections_on_db(
                    db,
                    is_comp == 1,
                    &unique_mod_ids,
                    &item_id,
                )?;
                let mod_names: Vec<String> = picked_mods.iter().map(|m| m.1.clone()).collect();
                let mod_deltas: Vec<Satang> = picked_mods.iter().map(|m| m.2).collect();
                let (_base, mods_total, line_total) =
                    compute_guest_order_line_satang(qty_milli, price_satang, &mod_deltas);
                subtotal_satang += line_total;

                snapshots.push(GuestOrderLineSnapshotDto {
                    variant_id,
                    item_name,
                    variant_name,
                    sku,
                    unit_name,
                    quantity_milli: qty_milli,
                    unit_price_satang: price_satang,
                    modifiers_total_satang: mods_total,
                    line_total_satang: line_total,
                    selected_modifier_ids: unique_mod_ids,
                    modifier_names: mod_names,
                    note: sanitize_guest_text(req_line.note.as_deref().unwrap_or(""), 120),
                });
            }

            let line_refs: Vec<(&str, i64, &[String])> = snapshots
                .iter()
                .map(|s| {
                    (
                        s.variant_id.as_str(),
                        s.quantity_milli,
                        s.selected_modifier_ids.as_slice(),
                    )
                })
                .collect();
            let stock_check =
                self.compute_required_deductions_for_lines_on_db(db, &outlet_id, &line_refs)?;
            for (item_name, required, available) in stock_check.into_values() {
                if available < required {
                    return Err(format!(
                        "HTTP 409 สินค้าหรือวัตถุดิบ \"{item_name}\" คงเหลือไม่เพียงพอ"
                    ));
                }
            }

            let fin = compute_order_financial_totals(&OrderFinancialComputationInput {
                subtotal_satang,
                discount_satang: 0,
                vat_rate_bps: fiscal.vat_rate_bps,
                tax_mode: fiscal.default_tax_mode,
                currency_code: fiscal.currency_code,
                apply_cash_rounding: false,
                cash_rounding_step_major: 0,
            });

            let mut max_order_num = existing_orders.len() as i64;
            for ord in &existing_orders {
                if let Some(num_str) = ord.order_code.strip_prefix("QR-") {
                    if let Ok(n) = num_str.parse::<i64>() {
                        if n > max_order_num {
                            max_order_num = n;
                        }
                    }
                }
            }
            let order_code = format!("QR-{:03}", max_order_num + 1);
            let now_iso = utc_now_iso();

            let mut record = GuestOrderRecordDto {
                id: new_prefixed_id("GORD"),
                order_code,
                outlet_id: outlet_id.clone(),
                table_label: canonical_table,
                order_type,
                customer_name: sanitize_guest_text(input.customer_name.as_deref().unwrap_or(""), 50),
                customer_note: sanitize_guest_text(input.customer_note.as_deref().unwrap_or(""), 160),
                is_signed_table_session,
                table_session_nonce,
                entry_channel: Some(input.entry_channel.unwrap_or(if is_signed_table_session {
                    GuestEntryChannel::Qr
                } else {
                    GuestEntryChannel::Direct
                })),
                status: QrGuestOrderStatus::PendingConfirm,
                lines: snapshots,
                subtotal_satang,
                estimated_total_satang: fin.total_satang,
                held_bill_id: None,
                kds_sales_order_id: None,
                kds_sequence_ids: Vec::new(),
                accepted_by_name: None,
                accepted_at_iso: None,
                rejection_reason: None,
                created_at_iso: now_iso.clone(),
                updated_at_iso: now_iso.clone(),
                tracking_token: Some(new_hex_nonce_16()),
                client_submission_key: if clean_sub_key.is_empty() {
                    None
                } else {
                    Some(clean_sub_key)
                },
                settled_at_iso: None,
            };

            if qr_cfg.approval_mode == QrOrderApprovalMode::AutoAcceptSignedTable
                && is_signed_table_session
            {
                let (kds_so_id, kds_seq_ids) =
                    self.dispatch_guest_order_to_kds_on_db(db, &outlet_id, &record, "USR-OWNER-01")?;
                let held_bill_id = self.merge_guest_order_into_held_bill_on_db(
                    db,
                    &outlet_id,
                    &record,
                    &fiscal,
                    "USR-OWNER-01",
                    "Auto-QR",
                    Some(&kds_so_id),
                )?;
                record.status = QrGuestOrderStatus::Accepted;
                record.held_bill_id = Some(held_bill_id);
                record.kds_sales_order_id = Some(kds_so_id);
                record.kds_sequence_ids = kds_seq_ids;
                record.accepted_by_name = Some("Auto-Accept (Signed QR)".to_string());
                record.accepted_at_iso = Some(now_iso);
            }

            let mut updated_orders = Vec::with_capacity(existing_orders.len() + 1);
            updated_orders.push(record.clone());
            updated_orders.extend(existing_orders);
            self.write_guest_orders_on_db(db, &outlet_id, &updated_orders, "GUEST-QR")?;
            Ok(record)
        })
    }

    pub fn list_guest_orders(&self, outlet_id: &str) -> Result<Vec<GuestOrderRecordDto>, String> {
        self.pool.execute_read(|db| {
            let orders = self.read_guest_orders_on_db(db, outlet_id)?;
            Ok(orders
                .into_iter()
                .map(|o| self.hydrate_guest_order_kds_status_on_db(db, o))
                .collect())
        })
    }

    pub fn get_guest_order_status_by_id(
        &self,
        outlet_id: &str,
        guest_order_id: &str,
        tracking_token: Option<&str>,
    ) -> Result<Option<GuestOrderRecordDto>, String> {
        self.pool.execute_read(|db| {
            let orders = self.read_guest_orders_on_db(db, outlet_id)?;
            let Some(found) = orders.into_iter().find(|o| o.id == guest_order_id) else {
                return Ok(None);
            };
            if let Some(ref tok) = found.tracking_token {
                let supplied = tracking_token.map(str::trim).unwrap_or("");
                if supplied != tok {
                    return Ok(None);
                }
            }
            Ok(Some(self.hydrate_guest_order_kds_status_on_db(db, found)))
        })
    }

    pub fn get_guest_table_bill_summary(
        &self,
        outlet_id: &str,
        table_label: &str,
        raw_token: &str,
    ) -> Result<Option<GuestTableBillSummaryDto>, String> {
        let clean_table = sanitize_guest_text(table_label, 24);
        let clean_token = raw_token.trim();
        if clean_table.is_empty() || clean_token.is_empty() {
            return Ok(None);
        }

        self.pool.execute_read(|db| {
            let verified =
                self.verify_table_qr_token_on_db(db, outlet_id, &clean_table, clean_token);
            let Some(nonce) = verified.session_nonce.filter(|_| verified.valid) else {
                return Ok(None);
            };

            let held_bills = self.read_held_bills_on_db(db, outlet_id)?;
            let active_held = held_bills
                .into_iter()
                .find(|b| b.reference_label.trim().eq_ignore_ascii_case(&clean_table));
            let active_held_id = active_held.as_ref().map(|b| b.id.clone());

            let orders_raw = self.read_guest_orders_on_db(db, outlet_id)?;
            let session_orders: Vec<GuestOrderRecordDto> = orders_raw
                .into_iter()
                .filter(|o| {
                    if !o.table_label.eq_ignore_ascii_case(&clean_table) {
                        return false;
                    }
                    if matches!(
                        o.status,
                        QrGuestOrderStatus::Settled | QrGuestOrderStatus::Rejected
                    ) {
                        return false;
                    }
                    let matches_nonce = o.table_session_nonce.as_deref() == Some(&nonce);
                    let matches_held = active_held_id.is_some()
                        && o.held_bill_id.as_deref() == active_held_id.as_deref();
                    matches_nonce || matches_held
                })
                .map(|o| self.hydrate_guest_order_kds_status_on_db(db, o))
                .filter(|o| {
                    !matches!(
                        o.status,
                        QrGuestOrderStatus::Settled | QrGuestOrderStatus::Rejected
                    )
                })
                .collect();

            let pending_confirm_total_satang: Satang = session_orders
                .iter()
                .filter(|o| o.status == QrGuestOrderStatus::PendingConfirm)
                .map(|o| o.estimated_total_satang.max(0))
                .sum();

            let confirmed_held_total_satang: Satang;
            let mut held_bill_lines = Vec::new();
            if let Some(ref hb) = active_held {
                confirmed_held_total_satang = hb.total_satang.max(0);
                let mut mod_price_map = HashMap::new();
                let mut mod_name_map = HashMap::new();
                if let Ok(mut stmt) = db.prepare("SELECT id, name, price_delta_satang FROM modifiers")
                {
                    if let Ok(rows) = stmt.query_map([], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, Satang>(2)?,
                        ))
                    }) {
                        for r in rows.flatten() {
                            mod_price_map.insert(r.0.clone(), r.2);
                            mod_name_map.insert(r.0, r.1);
                        }
                    }
                }
                for line in &hb.cart {
                    let mod_names = line
                        .selected_modifier_ids
                        .iter()
                        .map(|id| mod_name_map.get(id).cloned().unwrap_or_else(|| id.clone()))
                        .collect();
                    held_bill_lines.push(GuestTableBillLineDto {
                        variant_id: line.variant_id.clone(),
                        item_name: line.item_name.clone(),
                        unit_name: line.unit_name.clone(),
                        quantity_milli: line.quantity_milli,
                        line_total_satang: self
                            .compute_held_bill_line_total_satang(line, &mod_price_map),
                        modifier_names: mod_names,
                        note: line.guest_note.clone().unwrap_or_default(),
                        source: if line.cart_key.ends_with("::kds") {
                            "GUEST_QR".to_string()
                        } else {
                            "POS_STAFF".to_string()
                        },
                    });
                }
            } else {
                confirmed_held_total_satang = session_orders
                    .iter()
                    .filter(|o| o.status != QrGuestOrderStatus::PendingConfirm)
                    .map(|o| o.estimated_total_satang.max(0))
                    .sum();
            }

            let public_orders: Vec<GuestTableBillOrderDto> = session_orders
                .into_iter()
                .map(|o| GuestTableBillOrderDto {
                    id: o.id,
                    order_code: o.order_code,
                    table_label: o.table_label,
                    customer_name: o.customer_name,
                    customer_note: o.customer_note,
                    entry_channel: o.entry_channel.unwrap_or(GuestEntryChannel::Qr),
                    status: o.status,
                    rejection_reason: o.rejection_reason,
                    estimated_total_satang: o.estimated_total_satang,
                    created_at_iso: o.created_at_iso,
                    updated_at_iso: o.updated_at_iso,
                    lines: o.lines,
                })
                .collect();

            Ok(Some(GuestTableBillSummaryDto {
                outlet_id: outlet_id.to_string(),
                table_label: clean_table,
                held_bill_id: active_held_id,
                confirmed_held_total_satang,
                pending_confirm_total_satang,
                combined_estimated_total_satang: confirmed_held_total_satang
                    + pending_confirm_total_satang,
                active_orders_count: public_orders.len() as i64,
                held_bill_lines,
                orders: public_orders,
                updated_at_iso: utc_now_iso(),
            }))
        })
    }

    fn read_service_calls_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
    ) -> Result<Vec<GuestServiceCallDto>, String> {
        let key = format!("qr_service_calls_{outlet_id}");
        let raw: Option<String> = db
            .query_row("SELECT value FROM store_config WHERE key = ?1", params![key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(json) = raw else {
            return Ok(Vec::new());
        };
        if json.trim().is_empty() {
            return Ok(Vec::new());
        }
        serde_json::from_str::<Vec<GuestServiceCallDto>>(&json)
            .map_err(|e| format!("Corrupted store_config JSON for key '{key}': {e}"))
    }

    fn write_service_calls_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        calls: &[GuestServiceCallDto],
        actor_user_id: &str,
    ) -> Result<(), String> {
        let key = format!("qr_service_calls_{outlet_id}");
        let trimmed: &[GuestServiceCallDto] = if calls.len() > 50 { &calls[..50] } else { calls };
        let json = serde_json::to_string(trimmed).map_err(|e| e.to_string())?;
        db.execute(
            "INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
             VALUES (?1, ?2, 0, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             ON CONFLICT(key) DO UPDATE SET
               value = excluded.value,
               updated_by = excluded.updated_by,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            params![key, json, actor_user_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn settle_table_qr_orders_and_sessions(
        &self,
        outlet_id: &str,
        table_label: &str,
        actor_user_id: &str,
    ) -> Result<SettleTableQrResult, String> {
        let clean_table = sanitize_guest_text(table_label, 24);
        if clean_table.is_empty() {
            return Ok(SettleTableQrResult {
                revoked_session: false,
                settled_orders_count: 0,
            });
        }
        let actor = if actor_user_id.trim().is_empty() {
            "USR-CASHIER-01"
        } else {
            actor_user_id.trim()
        };

        self.pool.execute_write_immediate(|db| {
            let mut map = self.read_table_sessions_map_on_db(db, outlet_id)?;
            let revoked_session = map.remove(&clean_table.to_ascii_uppercase()).is_some();
            if revoked_session {
                self.write_table_sessions_map_on_db(db, outlet_id, &map, actor)?;
            }

            let now_iso = utc_now_iso();
            let mut orders = self.read_guest_orders_on_db(db, outlet_id)?;
            let mut settled_orders_count = 0usize;
            for o in &mut orders {
                if o.table_label.eq_ignore_ascii_case(&clean_table)
                    && o.settled_at_iso.is_none()
                    && matches!(
                        o.status,
                        QrGuestOrderStatus::Accepted
                            | QrGuestOrderStatus::Preparing
                            | QrGuestOrderStatus::Ready
                            | QrGuestOrderStatus::Served
                    )
                {
                    settled_orders_count += 1;
                    o.status = QrGuestOrderStatus::Settled;
                    o.settled_at_iso = Some(now_iso.clone());
                    o.updated_at_iso = now_iso.clone();
                }
            }
            if settled_orders_count > 0 {
                self.write_guest_orders_on_db(db, outlet_id, &orders, actor)?;
            }

            let mut calls = self.read_service_calls_on_db(db, outlet_id)?;
            let mut calls_changed = false;
            for c in &mut calls {
                if c.table_label.eq_ignore_ascii_case(&clean_table)
                    && c.status == GuestServiceCallStatus::Pending
                {
                    calls_changed = true;
                    c.status = GuestServiceCallStatus::Acknowledged;
                    c.acknowledged_by_name = Some("Auto (Bill Settled)".to_string());
                    c.acknowledged_at_iso = Some(now_iso.clone());
                }
            }
            if calls_changed {
                self.write_service_calls_on_db(db, outlet_id, &calls, actor)?;
            }

            Ok(SettleTableQrResult {
                revoked_session,
                settled_orders_count,
            })
        })
    }

    pub fn list_guest_service_calls(
        &self,
        outlet_id: &str,
    ) -> Result<Vec<GuestServiceCallDto>, String> {
        self.pool
            .execute_read(|db| self.read_service_calls_on_db(db, outlet_id))
    }

    pub fn submit_guest_service_call(
        &self,
        input: SubmitGuestServiceCallInput,
    ) -> Result<GuestServiceCallDto, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .unwrap_or("OUTLET-HQ")
            .to_string();

        self.pool.execute_write_immediate(|db| {
            let qr_cfg = self.get_qr_ordering_config_on_db(db);
            if !qr_cfg.enabled {
                return Err("HTTP 503 ระบบสั่งอาหารผ่าน QR ปิดรับชั่วคราว".to_string());
            }
            let requested = sanitize_guest_text(&input.table_label, 24);
            if requested.is_empty() {
                return Err("HTTP 400 กรุณาเลือกหมายเลขโต๊ะก่อนเรียกพนักงาน".to_string());
            }
            let tok = input.signed_token.as_deref().map(str::trim).unwrap_or("");
            let is_signed = if !tok.is_empty() {
                let v = self.verify_table_qr_token_on_db(db, &outlet_id, &requested, tok);
                if !v.valid {
                    return Err(
                        "HTTP 403 QR โต๊ะนี้หมดอายุหรือถูกปิดบิลแล้ว กรุณาขอใบ QR ใหม่จากพนักงาน"
                            .to_string(),
                    );
                }
                true
            } else if !qr_cfg.allow_open_table_selection {
                return Err(
                    "HTTP 403 ร้านนี้เปิดรับเฉพาะการสแกนจากใบ QR ประจำโต๊ะเท่านั้น".to_string(),
                );
            } else {
                false
            };

            let canonical = qr_cfg
                .table_labels
                .iter()
                .find(|l| l.trim().eq_ignore_ascii_case(&requested))
                .cloned();
            if !is_signed && canonical.is_none() {
                return Err(format!(
                    "HTTP 400 ไม่พบหมายเลขโต๊ะ \"{requested}\" ในรายการโต๊ะของร้าน"
                ));
            }
            let table_label = canonical.unwrap_or(requested);

            let calls = self.read_service_calls_on_db(db, &outlet_id)?;
            let now_ms = super::epoch_millis_now();
            if let Some(existing) = calls.iter().find(|c| {
                c.status == GuestServiceCallStatus::Pending
                    && c.call_type == input.call_type
                    && c.table_label.eq_ignore_ascii_case(&table_label)
                    && parse_iso_to_epoch_millis(&c.created_at_iso)
                        .map(|ms| now_ms - ms < 120_000)
                        .unwrap_or(false)
            }) {
                return Ok(existing.clone());
            }

            let record = GuestServiceCallDto {
                id: new_prefixed_id("SCALL"),
                outlet_id: outlet_id.clone(),
                table_label,
                call_type: input.call_type,
                note: sanitize_guest_text(input.note.as_deref().unwrap_or(""), 120),
                is_signed_table_session: is_signed,
                entry_channel: Some(input.entry_channel.unwrap_or(if is_signed {
                    GuestEntryChannel::Qr
                } else {
                    GuestEntryChannel::Direct
                })),
                status: GuestServiceCallStatus::Pending,
                created_at_iso: super::epoch_millis_to_iso(now_ms),
                acknowledged_by_name: None,
                acknowledged_at_iso: None,
            };

            let mut next = Vec::with_capacity(calls.len() + 1);
            next.push(record.clone());
            next.extend(calls);
            self.write_service_calls_on_db(db, &outlet_id, &next, "GUEST-QR")?;
            Ok(record)
        })
    }

    pub fn acknowledge_guest_service_call(
        &self,
        outlet_id: &str,
        call_id: &str,
        actor_user_id: &str,
        actor_display_name: &str,
    ) -> Result<GuestServiceCallDto, String> {
        let actor = if actor_user_id.trim().is_empty() {
            "USR-CASHIER-01"
        } else {
            actor_user_id.trim()
        };
        let actor_name = {
            let s = sanitize_guest_text(actor_display_name, 60);
            if s.is_empty() { "Cashier".to_string() } else { s }
        };

        self.pool.execute_write_immediate(|db| {
            let mut calls = self.read_service_calls_on_db(db, outlet_id)?;
            let Some(idx) = calls.iter().position(|c| c.id == call_id) else {
                return Err("HTTP 404 ไม่พบรายการเรียกพนักงานที่ระบุ".to_string());
            };
            if calls[idx].status == GuestServiceCallStatus::Acknowledged {
                return Ok(calls[idx].clone());
            }
            calls[idx].status = GuestServiceCallStatus::Acknowledged;
            calls[idx].acknowledged_by_name = Some(actor_name);
            calls[idx].acknowledged_at_iso = Some(utc_now_iso());
            let updated = calls[idx].clone();
            self.write_service_calls_on_db(db, outlet_id, &calls, actor)?;
            Ok(updated)
        })
    }

    pub fn accept_guest_order_to_held_bill_and_kds(
        &self,
        outlet_id: &str,
        guest_order_id: &str,
        actor_user_id: &str,
        actor_display_name: &str,
    ) -> Result<AcceptGuestOrderResult, String> {
        let actor = if actor_user_id.trim().is_empty() {
            "USR-CASHIER-01"
        } else {
            actor_user_id.trim()
        };
        let actor_name = {
            let s = sanitize_guest_text(actor_display_name, 60);
            if s.is_empty() { "Cashier".to_string() } else { s }
        };

        self.pool.execute_write_immediate(|db| {
            let mut orders = self.read_guest_orders_on_db(db, outlet_id)?;
            let Some(idx) = orders.iter().position(|o| o.id == guest_order_id) else {
                return Err("HTTP 404 ไม่พบออเดอร์ QR ที่ระบุ".to_string());
            };
            let target = orders[idx].clone();
            if target.status != QrGuestOrderStatus::PendingConfirm {
                return Err(format!(
                    "HTTP 409 ออเดอร์ {} ถูกดำเนินการไปแล้ว (สถานะ: {})",
                    target.order_code,
                    enum_to_string(&target.status)
                ));
            }

            let fiscal = self.get_fiscal_config_on_db(db)?;
            let line_refs: Vec<(&str, i64, &[String])> = target
                .lines
                .iter()
                .map(|l| {
                    (
                        l.variant_id.as_str(),
                        l.quantity_milli,
                        l.selected_modifier_ids.as_slice(),
                    )
                })
                .collect();
            let stock_check =
                self.compute_required_deductions_for_lines_on_db(db, outlet_id, &line_refs)?;
            for (item_name, required, available) in stock_check.into_values() {
                if available < required {
                    return Err(format!(
                        "HTTP 409 สินค้าหรือวัตถุดิบ \"{item_name}\" คงเหลือไม่เพียงพอสำหรับการรับออเดอร์นี้"
                    ));
                }
            }

            let (kds_so_id, kds_seq_ids) =
                self.dispatch_guest_order_to_kds_on_db(db, outlet_id, &target, actor)?;
            let held_bill_id = self.merge_guest_order_into_held_bill_on_db(
                db,
                outlet_id,
                &target,
                &fiscal,
                actor,
                &actor_name,
                Some(&kds_so_id),
            )?;

            let now_iso = utc_now_iso();
            let mut updated = target;
            updated.status = QrGuestOrderStatus::Accepted;
            updated.held_bill_id = Some(held_bill_id.clone());
            updated.kds_sales_order_id = Some(kds_so_id);
            updated.kds_sequence_ids = kds_seq_ids.clone();
            updated.accepted_by_name = Some(actor_name);
            updated.accepted_at_iso = Some(now_iso.clone());
            updated.updated_at_iso = now_iso;

            orders[idx] = updated.clone();
            self.write_guest_orders_on_db(db, outlet_id, &orders, actor)?;
            Ok(AcceptGuestOrderResult {
                order: updated,
                held_bill_id,
                kds_sequence_ids: kds_seq_ids,
            })
        })
    }

    pub fn reject_guest_order(
        &self,
        outlet_id: &str,
        guest_order_id: &str,
        reason: &str,
        actor_user_id: &str,
    ) -> Result<GuestOrderRecordDto, String> {
        let actor = if actor_user_id.trim().is_empty() {
            "USR-CASHIER-01"
        } else {
            actor_user_id.trim()
        };
        let clean_reason = {
            let s = sanitize_guest_text(reason, 160);
            if s.is_empty() {
                "ร้านไม่สามารถรับออเดอร์รายการนี้ได้ในขณะนี้".to_string()
            } else {
                s
            }
        };

        self.pool.execute_write_immediate(|db| {
            let mut orders = self.read_guest_orders_on_db(db, outlet_id)?;
            let Some(idx) = orders.iter().position(|o| o.id == guest_order_id) else {
                return Err("HTTP 404 ไม่พบออเดอร์ QR ที่ระบุ".to_string());
            };
            if orders[idx].status != QrGuestOrderStatus::PendingConfirm {
                return Err(format!(
                    "HTTP 409 ออเดอร์ {} ถูกดำเนินการไปแล้ว",
                    orders[idx].order_code
                ));
            }
            orders[idx].status = QrGuestOrderStatus::Rejected;
            orders[idx].rejection_reason = Some(clean_reason);
            orders[idx].updated_at_iso = utc_now_iso();
            let updated = orders[idx].clone();
            self.write_guest_orders_on_db(db, outlet_id, &orders, actor)?;
            Ok(updated)
        })
    }
}
