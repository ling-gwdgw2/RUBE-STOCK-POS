//! Cloud Companion Encrypted Token Vault & Outbox Queue Repository (`cloud_outbox.rs`).
//!
//! Mirrors `packages/core-engine/src/runtime/cloud-outbox-store.ts`.
//! Backed by SQLCipher tables `cloud_sync_config` and `cloud_sync_outbox` (`0003`)
//! and `PlatformSecretSealer` (`self.sealer`) for terminal token sealing at rest.

use super::{
    enum_to_string, epoch_millis_now, epoch_millis_to_iso, new_prefixed_id, parse_enum_str,
    sha256_hex_str, utc_now_iso, CoreEngine,
};
use rube_shared_contracts::cloud_companion::{
    normalize_cloud_companion_config, CloudAlertTogglesDto, CloudCompanionConfigDto,
    CloudOutboxEventType, CloudOutboxRecordDto, CloudOutboxStatus,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const MAX_OUTBOX_ATTEMPTS: i64 = 100;
pub const BACKOFF_SCHEDULE_SECONDS: &[i64] = &[5, 15, 60, 300];
pub const MAX_RETAINED_DELIVERED_ROWS: i64 = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SealedTokenEnvelope {
    version: u8,
    provider: String,
    sealed_hex: String,
    token_fingerprint_prefix: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCloudConfigInput {
    pub enabled: Option<bool>,
    pub api_base_url: Option<String>,
    pub web_portal_base_url: Option<String>,
    pub sync_interval_seconds: Option<i64>,
    pub alert_toggles: Option<CloudAlertTogglesDto>,
    pub auto_update_enabled: Option<bool>,
    pub release_feed_url: Option<String>,
    pub allowed_download_hosts: Option<Vec<String>>,
    pub actor_user_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCloudPairedTerminalInput {
    pub linked_store_id: String,
    pub linked_terminal_id: String,
    pub linked_owner_label: String,
    pub terminal_device_token: String,
    pub enable_cloud_sync: Option<bool>,
    pub actor_user_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueCloudEventInput {
    pub idempotency_key: String,
    pub event_type: CloudOutboxEventType,
    pub outlet_id: String,
    pub payload_json: String,
    pub now_iso: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueCloudEventResult {
    pub enqueued: bool,
    pub record: CloudOutboxRecordDto,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudOutboxStats {
    pub pending: i64,
    pub delivered: i64,
    pub failed: i64,
}

fn ensure_cloud_config_row_on_db(db: &Connection) -> Result<CloudCompanionConfigDto, String> {
    let existing: Option<String> = db
        .query_row(
            "SELECT config_json FROM cloud_sync_config WHERE id = 1",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    if let Some(raw_json) = existing {
        let parsed = serde_json::from_str::<CloudCompanionConfigDto>(&raw_json).ok();
        return Ok(normalize_cloud_companion_config(parsed.as_ref()));
    }

    let default_cfg = normalize_cloud_companion_config(None);
    let default_json = serde_json::to_string(&default_cfg).map_err(|e| e.to_string())?;
    db.execute(
        "INSERT OR IGNORE INTO cloud_sync_config (id, config_json, terminal_token_envelope_json)
         VALUES (1, ?1, NULL)",
        params![default_json],
    )
    .map_err(|e| e.to_string())?;
    Ok(default_cfg)
}

fn map_outbox_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<CloudOutboxRecordDto> {
    let ev_str: String = r.get(2)?;
    let st_str: String = r.get(5)?;
    Ok(CloudOutboxRecordDto {
        id: r.get(0)?,
        idempotency_key: r.get(1)?,
        event_type: parse_enum_str(&ev_str).unwrap_or(CloudOutboxEventType::TestAlert),
        outlet_id: r.get(3)?,
        payload_json: r.get(4)?,
        status: parse_enum_str(&st_str).unwrap_or(CloudOutboxStatus::Pending),
        attempts: r.get(6)?,
        next_retry_at_iso: r.get(7)?,
        last_error: r.get(8)?,
        created_at_iso: r.get(9)?,
        delivered_at_iso: r.get(10)?,
    })
}

impl CoreEngine {
    pub fn get_cloud_config(&self) -> Result<CloudCompanionConfigDto, String> {
        self.pool.execute_read(|db| {
            let raw: Option<String> = db
                .query_row(
                    "SELECT config_json FROM cloud_sync_config WHERE id = 1",
                    [],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let parsed = raw
                .as_deref()
                .and_then(|s| serde_json::from_str::<CloudCompanionConfigDto>(s).ok());
            Ok(normalize_cloud_companion_config(parsed.as_ref()))
        })
    }

    pub fn has_cloud_terminal_token(&self) -> Result<bool, String> {
        self.pool.execute_read(|db| {
            let env: Option<String> = db
                .query_row(
                    "SELECT terminal_token_envelope_json FROM cloud_sync_config WHERE id = 1",
                    [],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .flatten();
            Ok(env.map(|s| !s.trim().is_empty()).unwrap_or(false))
        })
    }

    pub fn get_raw_cloud_token_envelope_json(&self) -> Result<Option<String>, String> {
        self.pool.execute_read(|db| {
            db.query_row(
                "SELECT terminal_token_envelope_json FROM cloud_sync_config WHERE id = 1",
                [],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(|e| e.to_string())
            .map(|opt| opt.flatten())
        })
    }

    pub fn get_unsealed_cloud_terminal_token(&self) -> Result<Option<Zeroizing<String>>, String> {
        let Some(raw_env) = self.get_raw_cloud_token_envelope_json()? else {
            return Ok(None);
        };
        if raw_env.trim().is_empty() {
            return Ok(None);
        }
        let parsed: SealedTokenEnvelope =
            serde_json::from_str(&raw_env).map_err(|e| format!("Invalid token envelope JSON: {e}"))?;
        let sealed_bytes = hex::decode(parsed.sealed_hex.trim())
            .map_err(|e| format!("Invalid sealed token hex: {e}"))?;
        let unsealed_bytes = self
            .sealer
            .unseal_bytes(&sealed_bytes)
            .map_err(|e| format!("Failed to unseal cloud terminal token: {e}"))?;
        let tok = String::from_utf8(unsealed_bytes.to_vec())
            .map_err(|e| format!("Invalid UTF-8 in unsealed terminal token: {e}"))?;
        Ok(Some(Zeroizing::new(tok)))
    }

    pub fn update_cloud_config(
        &self,
        input: UpdateCloudConfigInput,
    ) -> Result<CloudCompanionConfigDto, String> {
        self.pool.execute_write_immediate(|db| {
            let current = ensure_cloud_config_row_on_db(db)?;
            let mut next = current.clone();
            if let Some(v) = input.enabled {
                next.enabled = v;
            }
            if let Some(ref v) = input.api_base_url {
                next.api_base_url = v.clone();
            }
            if let Some(ref v) = input.web_portal_base_url {
                next.web_portal_base_url = v.clone();
            }
            if let Some(v) = input.sync_interval_seconds {
                next.sync_interval_seconds = v;
            }
            if let Some(v) = input.alert_toggles {
                next.alert_toggles = v;
            }
            if let Some(v) = input.auto_update_enabled {
                next.auto_update_enabled = v;
            }
            if let Some(ref v) = input.release_feed_url {
                next.release_feed_url = v.clone();
            }
            if let Some(ref v) = input.allowed_download_hosts {
                next.allowed_download_hosts = v.clone();
            }
            let merged = normalize_cloud_companion_config(Some(&next));
            let merged_json = serde_json::to_string(&merged).map_err(|e| e.to_string())?;

            db.execute(
                "UPDATE cloud_sync_config
                 SET config_json = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = 1",
                params![merged_json],
            )
            .map_err(|e| e.to_string())?;

            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('CLOUD_COMPANION_CONFIG_UPDATED', ?1, 'POS-TERM-01', 'cloud_sync_config', ?2, ?3)",
                params![
                    input.actor_user_id.as_deref(),
                    format!("enabled={};autoUpdate={}", current.enabled, current.auto_update_enabled),
                    format!(
                        "enabled={};autoUpdate={};interval={}s",
                        merged.enabled, merged.auto_update_enabled, merged.sync_interval_seconds
                    ),
                ],
            )
            .map_err(|e| e.to_string())?;

            Ok(merged)
        })
    }

    pub fn save_cloud_paired_terminal(
        &self,
        input: SaveCloudPairedTerminalInput,
    ) -> Result<CloudCompanionConfigDto, String> {
        let token = input.terminal_device_token.trim();
        if token.is_empty() {
            return Err("HTTP 400 terminalDeviceToken is required".to_string());
        }
        let sealed_bytes = self
            .sealer
            .seal_bytes(token.as_bytes())
            .map_err(|e| format!("Failed to seal cloud terminal token: {e}"))?;
        let token_hash = sha256_hex_str(token);
        let fp_prefix: String = token_hash.chars().take(12).collect();
        let envelope = SealedTokenEnvelope {
            version: 1,
            provider: self.sealer.provider_id().to_string(),
            sealed_hex: hex::encode(sealed_bytes),
            token_fingerprint_prefix: fp_prefix.clone(),
        };
        let env_json = serde_json::to_string(&envelope).map_err(|e| e.to_string())?;

        self.pool.execute_write_immediate(|db| {
            let mut next = ensure_cloud_config_row_on_db(db)?;
            next.enabled = input.enable_cloud_sync.unwrap_or(true);
            next.linked_store_id = input.linked_store_id.clone();
            next.linked_terminal_id = input.linked_terminal_id.clone();
            next.linked_owner_label = input.linked_owner_label.clone();
            next.linked_at_iso = Some(utc_now_iso());
            next.last_sync_error = None;
            let updated = normalize_cloud_companion_config(Some(&next));
            let updated_json = serde_json::to_string(&updated).map_err(|e| e.to_string())?;

            db.execute(
                "UPDATE cloud_sync_config
                 SET config_json = ?1,
                     terminal_token_envelope_json = ?2,
                     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = 1",
                params![updated_json, env_json],
            )
            .map_err(|e| e.to_string())?;

            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('CLOUD_TERMINAL_PAIRED', ?1, 'POS-TERM-01', 'cloud_sync_config', NULL, ?2)",
                params![
                    input.actor_user_id.as_deref(),
                    format!(
                        "store={};terminal={};tokenSha256Prefix={fp_prefix};token=REDACTED",
                        updated.linked_store_id, updated.linked_terminal_id
                    ),
                ],
            )
            .map_err(|e| e.to_string())?;

            Ok(updated)
        })
    }

    pub fn clear_cloud_paired_terminal(
        &self,
        disable_cloud_sync: bool,
        actor_user_id: Option<&str>,
    ) -> Result<CloudCompanionConfigDto, String> {
        self.pool.execute_write_immediate(|db| {
            let prev = ensure_cloud_config_row_on_db(db)?;
            let mut next = prev.clone();
            if disable_cloud_sync {
                next.enabled = false;
            }
            next.linked_store_id = String::new();
            next.linked_terminal_id = String::new();
            next.linked_owner_label = String::new();
            next.linked_at_iso = None;
            next.last_sync_error = None;
            let updated = normalize_cloud_companion_config(Some(&next));
            let updated_json = serde_json::to_string(&updated).map_err(|e| e.to_string())?;

            db.execute(
                "UPDATE cloud_sync_config
                 SET config_json = ?1,
                     terminal_token_envelope_json = NULL,
                     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = 1",
                params![updated_json],
            )
            .map_err(|e| e.to_string())?;

            let prev_desc = if prev.linked_terminal_id.is_empty() {
                None
            } else {
                Some(format!("terminal={}", prev.linked_terminal_id))
            };
            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('CLOUD_TERMINAL_REVOKED', ?1, 'POS-TERM-01', 'cloud_sync_config', ?2, 'DISCONNECTED')",
                params![actor_user_id, prev_desc],
            )
            .map_err(|e| e.to_string())?;

            Ok(updated)
        })
    }

    pub fn record_cloud_sync_metadata(
        &self,
        last_delivered_at_iso: Option<Option<&str>>,
        last_sync_error: Option<Option<&str>>,
        last_checked_update_at_iso: Option<Option<&str>>,
    ) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            let mut next = ensure_cloud_config_row_on_db(db)?;
            if let Some(v) = last_delivered_at_iso {
                next.last_delivered_at_iso = v.map(ToString::to_string);
            }
            if let Some(v) = last_sync_error {
                next.last_sync_error = v.map(ToString::to_string);
            }
            if let Some(v) = last_checked_update_at_iso {
                next.last_checked_update_at_iso = v.map(ToString::to_string);
            }
            let updated = normalize_cloud_companion_config(Some(&next));
            let updated_json = serde_json::to_string(&updated).map_err(|e| e.to_string())?;
            db.execute(
                "UPDATE cloud_sync_config
                 SET config_json = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = 1",
                params![updated_json],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn enqueue_cloud_event(
        &self,
        input: EnqueueCloudEventInput,
    ) -> Result<EnqueueCloudEventResult, String> {
        let now_iso = input
            .now_iso
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(utc_now_iso);
        let id = new_prefixed_id("COB");
        let idem = input.idempotency_key.trim().to_string();

        self.pool.execute_write_immediate(|db| {
            let changes = db
                .execute(
                    "INSERT OR IGNORE INTO cloud_sync_outbox (
                       id, idempotency_key, event_type, outlet_id, payload_json,
                       status, attempts, next_retry_at, last_error, created_at, delivered_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, 'PENDING', 0, ?6, NULL, ?6, NULL)",
                    params![
                        id,
                        idem,
                        enum_to_string(&input.event_type),
                        input.outlet_id.trim(),
                        input.payload_json,
                        now_iso,
                    ],
                )
                .map_err(|e| e.to_string())?;

            let record = db
                .query_row(
                    "SELECT id, idempotency_key, event_type, outlet_id, payload_json, status,
                            attempts, next_retry_at, last_error, created_at, delivered_at
                     FROM cloud_sync_outbox WHERE idempotency_key = ?1",
                    params![idem],
                    map_outbox_row,
                )
                .map_err(|e| e.to_string())?;

            Ok(EnqueueCloudEventResult {
                enqueued: changes > 0,
                record,
            })
        })
    }

    pub fn list_cloud_pending_batch(
        &self,
        limit: usize,
        now_iso: Option<&str>,
    ) -> Result<Vec<CloudOutboxRecordDto>, String> {
        let safe_limit = limit.clamp(1, 100) as i64;
        let now = now_iso
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(utc_now_iso);
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, idempotency_key, event_type, outlet_id, payload_json, status,
                            attempts, next_retry_at, last_error, created_at, delivered_at
                     FROM cloud_sync_outbox
                     WHERE status = 'PENDING' AND next_retry_at <= ?1
                     ORDER BY created_at ASC
                     LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![now, safe_limit], map_outbox_row)
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
            Ok(out)
        })
    }

    pub fn list_cloud_recent_outbox(
        &self,
        limit: usize,
    ) -> Result<Vec<CloudOutboxRecordDto>, String> {
        let safe_limit = limit.clamp(1, 200) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, idempotency_key, event_type, outlet_id, payload_json, status,
                            attempts, next_retry_at, last_error, created_at, delivered_at
                     FROM cloud_sync_outbox
                     ORDER BY created_at DESC, rowid DESC
                     LIMIT ?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![safe_limit], map_outbox_row)
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
            Ok(out)
        })
    }

    pub fn get_cloud_outbox_stats(&self) -> Result<CloudOutboxStats, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare("SELECT status, COUNT(*) FROM cloud_sync_outbox GROUP BY status")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
                .map_err(|e| e.to_string())?;
            let mut stats = CloudOutboxStats {
                pending: 0,
                delivered: 0,
                failed: 0,
            };
            for r in rows {
                let (st, cnt) = r.map_err(|e| e.to_string())?;
                match st.as_str() {
                    "PENDING" => stats.pending = cnt,
                    "DELIVERED" => stats.delivered = cnt,
                    "FAILED_PERMANENT" => stats.failed = cnt,
                    _ => {}
                }
            }
            Ok(stats)
        })
    }

    pub fn mark_cloud_delivered(
        &self,
        ids: &[String],
        delivered_at_iso: Option<&str>,
    ) -> Result<usize, String> {
        if ids.is_empty() {
            return Ok(0);
        }
        let delivered_at = delivered_at_iso
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(utc_now_iso);

        self.pool.execute_write_immediate(|db| {
            let mut updated_count = 0usize;
            for id in ids {
                let ch = db
                    .execute(
                        "UPDATE cloud_sync_outbox
                         SET status = 'DELIVERED', delivered_at = ?1, last_error = NULL
                         WHERE id = ?2 AND status != 'DELIVERED'",
                        params![delivered_at, id.trim()],
                    )
                    .map_err(|e| e.to_string())?;
                updated_count += ch;
            }

            let mut next = ensure_cloud_config_row_on_db(db)?;
            next.last_delivered_at_iso = Some(delivered_at);
            next.last_sync_error = None;
            let cfg_json = serde_json::to_string(&normalize_cloud_companion_config(Some(&next)))
                .map_err(|e| e.to_string())?;
            db.execute(
                "UPDATE cloud_sync_config
                 SET config_json = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = 1",
                params![cfg_json],
            )
            .map_err(|e| e.to_string())?;

            // Prune delivered rows beyond MAX_RETAINED_DELIVERED_ROWS (500)
            db.execute(
                "DELETE FROM cloud_sync_outbox
                 WHERE id IN (
                   SELECT id FROM cloud_sync_outbox
                   WHERE status = 'DELIVERED'
                   ORDER BY delivered_at DESC, created_at DESC
                   LIMIT -1 OFFSET ?1
                 )",
                params![MAX_RETAINED_DELIVERED_ROWS],
            )
            .map_err(|e| e.to_string())?;

            Ok(updated_count)
        })
    }

    pub fn mark_cloud_batch_failed_with_backoff(
        &self,
        ids: &[String],
        error_message: &str,
        now_ms: Option<i64>,
        permanent: bool,
    ) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        let truncated_err: String = error_message.trim().chars().take(400).collect();
        let base_ms = now_ms.unwrap_or_else(epoch_millis_now);

        self.pool.execute_write_immediate(|db| {
            for id in ids {
                let attempts_opt: Option<i64> = db
                    .query_row(
                        "SELECT attempts FROM cloud_sync_outbox WHERE id = ?1",
                        params![id.trim()],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                let Some(cur_attempts) = attempts_opt else {
                    continue;
                };
                let next_attempts = cur_attempts + 1;
                let is_perm = permanent || next_attempts >= MAX_OUTBOX_ATTEMPTS;
                let idx = ((next_attempts - 1) as usize).min(BACKOFF_SCHEDULE_SECONDS.len() - 1);
                let delay_sec = BACKOFF_SCHEDULE_SECONDS[idx];
                let next_retry_iso = epoch_millis_to_iso(base_ms + delay_sec * 1_000);
                let next_status = if is_perm {
                    "FAILED_PERMANENT"
                } else {
                    "PENDING"
                };

                db.execute(
                    "UPDATE cloud_sync_outbox
                     SET attempts = ?1, status = ?2, next_retry_at = ?3, last_error = ?4
                     WHERE id = ?5",
                    params![
                        next_attempts,
                        next_status,
                        next_retry_iso,
                        truncated_err,
                        id.trim()
                    ],
                )
                .map_err(|e| e.to_string())?;
            }

            let mut next = ensure_cloud_config_row_on_db(db)?;
            next.last_sync_error = Some(truncated_err);
            let cfg_json = serde_json::to_string(&normalize_cloud_companion_config(Some(&next)))
                .map_err(|e| e.to_string())?;
            db.execute(
                "UPDATE cloud_sync_config
                 SET config_json = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = 1",
                params![cfg_json],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn record_cloud_auto_update_audit(
        &self,
        event_type: &str,
        actor_user_id: Option<&str>,
        summary_redacted: &str,
    ) -> Result<(), String> {
        let valid = matches!(
            event_type,
            "AUTO_UPDATE_CHECKED" | "AUTO_UPDATE_APPLIED" | "AUTO_UPDATE_REJECTED"
        );
        if !valid {
            return Err(format!("Invalid auto-update audit event type: {event_type}"));
        }
        let redacted: String = summary_redacted.chars().take(300).collect();
        self.pool.execute_write_immediate(|db| {
            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES (?1, ?2, 'POS-TERM-01', 'auto_update', NULL, ?3)",
                params![event_type, actor_user_id, redacted],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }
}
