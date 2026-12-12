//! Modular Axum Routes: Shifts, Cash Drawer, Reports, Settings, Staff RBAC, USB Backup & UPS (`shift_reports_settings.rs`).

use crate::api_contracts::shift_reports_settings::{
    AbbTaxReportResponseDto, ActiveShiftResponseDto, AuditLogsResponseDto, CashMovementResponseDto,
    CashMovementsListResponseDto, CloseAndReopenShiftResponseDto, CloseBlindDropResponseDto,
    ExportUsbBackupResponseDto, FiscalConfigResponseDto, MarginReportResponseDto,
    OpenShiftResponseDto, ReportsBundleResponseDto, SaveUsbBackupConfigResponseDto,
    ShiftHistoryResponseDto, SimulateYankUsbResponseDto, StaffUsersListResponseDto,
    StoreSettingsResponseDto, SwitchProfileResponseDto, UpdateFiscalConfigResponseDto,
    UpdateStoreSettingsResponseDto, UpsStateGetResponseDto, UpsStatePostResponseDto,
    UpsertStaffUserResponseDto, UsbBackupConfigAndFilesResponseDto, UsbBackupFilesListResponseDto,
    UsbDrivesListResponseDto, ValuationReportResponseDto, ZReportResponseDto,
};
use crate::auth_rbac::{
    is_privileged_role, resolve_profile_feature_flags, sanitize_drawer_movement_for_role,
    sanitize_drawer_movements_for_role, sanitize_shift_for_role, sanitize_z_report_for_role,
};
use crate::error_i18n::{ApiError, ApiResult};
use crate::media_usb_reports::{
    format_abb_report_for_ui, format_margin_report_for_ui, format_valuation_report_for_ui,
    format_z_report_for_ui,
};
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use rube_core_engine::repositories::security_settings::{
    UpdateFiscalConfigInput, UpdateStoreIdentitySettingsInput, UpsertStaffUserInput,
};
use rube_core_engine::repositories::types::{
    ClosePosShiftBlindDropInput, OpenPosShiftInput, RecordCashDrawerMovementInput,
    ReportDateRangeFilter,
};
use rube_hal_drivers::ups::UpsHidPowerReport;
use rube_shared_contracts::currency::{
    get_default_opening_cash_satang_for_country, LocaleCode,
};
use rube_shared_contracts::hal_events::UpsPowerStateEvent;
use rube_shared_contracts::ipc_commands::{BusinessProfile, UserRole};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/shift/open", post(open_shift_handler))
        .route("/api/shift/active", get(get_active_shift_handler))
        .route("/api/shift/history", get(shift_history_handler))
        .route("/api/shift/cash-movement", post(cash_movement_handler))
        .route("/api/shift/cash-movements", get(list_cash_movements_handler))
        .route("/api/shift/close-blind-drop", post(close_blind_drop_handler))
        .route("/api/shift/close-and-reopen", post(close_and_reopen_shift_handler))
        .route("/api/shift/simulate-yank-usb", post(simulate_yank_usb_handler))
        .route("/api/reports", get(reports_bundle_handler))
        .route("/api/reports/z-report", get(z_report_handler))
        .route("/api/reports/abb-tax", get(abb_tax_report_handler))
        .route("/api/reports/valuation", get(valuation_report_handler))
        .route("/api/reports/margin", get(margin_report_handler))
        .route("/api/reports/audit-logs", get(audit_logs_handler))
        .route("/api/security/audit-logs", get(audit_logs_handler))
        .route("/api/settings/store", get(get_store_settings_handler).post(update_store_settings_handler))
        .route("/api/settings/fiscal", get(get_fiscal_handler).post(update_fiscal_handler))
        .route("/api/settings/locale", post(update_locale_handler))
        .route("/api/settings/profile", post(update_profile_handler))
        .route("/api/profile/switch", post(update_profile_handler))
        .route("/api/settings/staff", get(list_staff_handler).post(upsert_staff_handler))
        .route("/api/auth/users", get(list_staff_handler).post(upsert_staff_handler))
        .route("/api/settings/usb-backup", get(get_usb_backup_handler).post(save_usb_backup_handler))
        .route("/api/usb-backup/config", get(get_usb_backup_handler).post(save_usb_backup_handler))
        .route("/api/usb-backup/drives", get(list_usb_drives_handler))
        .route("/api/usb-backup/export", post(export_usb_backup_handler))
        .route("/api/usb-backup/run-now", post(export_usb_backup_handler))
        .route("/api/usb-backup/files", get(list_usb_files_handler))
        .route("/api/hal/ups-state", get(get_ups_state_handler).post(post_ups_state_handler))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenShiftBody {
    outlet_id: Option<String>,
    terminal_id: Option<String>,
    shift_number: Option<String>,
    opened_by_user_id: Option<String>,
    opening_cash_satang: Option<i64>,
}

async fn open_shift_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<OpenShiftBody>,
) -> ApiResult<Json<OpenShiftResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;

    let outlet_id = body
        .outlet_id
        .unwrap_or_else(|| state.default_outlet_id.clone());
    let terminal_id = state.resolve_terminal_id(&headers, body.terminal_id.as_deref());
    let opener = state.authoritative_actor_id(
        session_user.as_ref(),
        body.opened_by_user_id.as_deref(),
        "USR-CASHIER-01",
    );
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let opening_cash = body
        .opening_cash_satang
        .unwrap_or_else(|| get_default_opening_cash_satang_for_country(fiscal.country_code));
    let explicit_no = body
        .shift_number
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    for _ in 0..8 {
        let shift_number = explicit_no.clone().unwrap_or_else(|| {
            let seq = state.shift_seq.fetch_add(1, Ordering::Relaxed);
            format!("SHF-LIVE-{seq:03}")
        });
        match state.ipc.open_pos_shift(OpenPosShiftInput {
            outlet_id: outlet_id.clone(),
            terminal_id: terminal_id.clone(),
            shift_number,
            opened_by_user_id: opener.clone(),
            opening_cash_satang: opening_cash,
            notes: None,
        }) {
            Ok(shift) => {
                return Ok(Json(OpenShiftResponseDto {
                    ok: true,
                    shift: sanitize_shift_for_role(
                        Some(&shift),
                        session_user.as_ref(),
                        state.enforce_api_session_auth,
                    ),
                }));
            }
            Err(e) if explicit_no.is_none() && e.contains("UNIQUE constraint") && e.contains("shift_number") => {
                continue
            }
            Err(e) => return Err(ApiError::from_message(e, locale)),
        }
    }
    Err(ApiError::from_message("HTTP 409 Failed to allocate shift number", locale))
}

async fn get_active_shift_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<ActiveShiftResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let terminal_id = state.resolve_terminal_id(&headers, q.get("terminalId").map(String::as_str));
    let shift = state
        .ipc
        .get_active_shift(outlet_id, &terminal_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ActiveShiftResponseDto {
        shift: sanitize_shift_for_role(
            shift.as_ref(),
            session_user.as_ref(),
            state.enforce_api_session_auth,
        ),
    }))
}

async fn shift_history_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<ShiftHistoryResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let limit = q.get("limit").and_then(|s| s.parse::<usize>().ok()).unwrap_or(30);
    let shifts = state
        .ipc
        .list_shifts_history(outlet_id, limit)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let sanitized: Vec<serde_json::Value> = shifts
        .iter()
        .map(|s| sanitize_shift_for_role(Some(s), session_user.as_ref(), state.enforce_api_session_auth))
        .collect();
    Ok(Json(ShiftHistoryResponseDto { shifts: sanitized }))
}

async fn cash_movement_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<RecordCashDrawerMovementInput>,
) -> ApiResult<Json<CashMovementResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    body.performed_by_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        Some(&body.performed_by_user_id),
        "USR-CASHIER-01",
    );
    let resolved_outlet = body
        .expected_outlet_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&state.default_outlet_id)
        .to_string();
    let resolved_terminal = state.resolve_terminal_id(&headers, body.expected_terminal_id.as_deref());
    if body.expected_outlet_id.is_none() {
        body.expected_outlet_id = Some(resolved_outlet.clone());
    }
    if body.expected_terminal_id.is_none() {
        body.expected_terminal_id = Some(resolved_terminal.clone());
    }
    if body.shift_id.trim().is_empty() {
        let active = state
            .ipc
            .get_active_shift(&resolved_outlet, &resolved_terminal)
            .map_err(|e| ApiError::from_message(e, locale))?
            .ok_or_else(|| {
                ApiError::from_message(
                    "HTTP 409 Conflict: ไม่พบกะที่เปิดอยู่สำหรับทำรายการลิ้นชักเงินสด",
                    locale,
                )
            })?;
        body.shift_id = active.id;
    }
    let target_shift_id = body.shift_id.clone();
    let mov = state
        .ipc
        .record_cash_drawer_movement(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let mov_sanitized = sanitize_drawer_movement_for_role(
        &mov,
        session_user.as_ref(),
        state.enforce_api_session_auth,
    );
    let updated_shift = state
        .ipc
        .get_active_shift(&resolved_outlet, &resolved_terminal)
        .ok()
        .flatten();
    let active_shift = sanitize_shift_for_role(
        updated_shift.as_ref(),
        session_user.as_ref(),
        state.enforce_api_session_auth,
    );
    let all_movements_raw = state
        .ipc
        .list_cash_drawer_movements(&target_shift_id)
        .unwrap_or_default();
    let drawer_movements = sanitize_drawer_movements_for_role(
        &all_movements_raw,
        session_user.as_ref(),
        state.enforce_api_session_auth,
    );
    Ok(Json(CashMovementResponseDto {
        ok: true,
        movement: mov_sanitized,
        active_shift,
        drawer_movements,
    }))
}

async fn list_cash_movements_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<CashMovementsListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let shift_id = q.get("shiftId").map(String::as_str).unwrap_or("");
    let movements_raw = state
        .ipc
        .list_cash_drawer_movements(shift_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let movements = sanitize_drawer_movements_for_role(
        &movements_raw,
        session_user.as_ref(),
        state.enforce_api_session_auth,
    );
    Ok(Json(CashMovementsListResponseDto { movements }))
}

async fn close_blind_drop_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<ClosePosShiftBlindDropInput>,
) -> ApiResult<Json<CloseBlindDropResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    body.closed_by_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        Some(&body.closed_by_user_id),
        "USR-CASHIER-01",
    );
    // R3-H08: Bind expected outlet & terminal scope on blind drop close so a cashier
    // cannot close a shift belonging to another outlet or terminal by guessing shiftId.
    if body.expected_outlet_id.is_none() {
        body.expected_outlet_id = Some(state.default_outlet_id.clone());
    }
    if body.expected_terminal_id.is_none() {
        body.expected_terminal_id = Some(state.resolve_terminal_id(&headers, None));
    }
    let shift_id = body.shift_id.clone();
    let closed_shift = state
        .ipc
        .close_pos_shift_blind_drop(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let z = state
        .ipc
        .generate_shift_z_report(&shift_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let z_ui = format_z_report_for_ui(&z, &fiscal);

    // Automated resilient encrypted USB backup on shift close (14-shift ring buffer)
    let backup_res = state
        .usb_backup
        .execute_resilient_backup(&closed_shift.shift_number)
        .ok();

    let closed_by_name = session_user
        .as_ref()
        .map(|u| u.display_name.as_str())
        .unwrap_or("Staff");
    state
        .cloud_events
        .on_shift_closed(&closed_shift.outlet_id, &z, closed_by_name);

    let can_view_backup_infra = (!state.enforce_api_session_auth && session_user.is_none())
        || is_privileged_role(session_user.as_ref().map(|u| u.role));
    Ok(Json(CloseBlindDropResponseDto {
        ok: true,
        shift: closed_shift.clone(),
        closed_shift,
        z_report: z_ui,
        usb_backup: if can_view_backup_infra {
            backup_res.as_ref().map(|r| r.usb_backup.clone())
        } else {
            None
        },
        used_fallback_local: backup_res.as_ref().map(|r| r.used_fallback_local).unwrap_or(false),
        backup_warning_thai: backup_res.and_then(|r| r.backup_warning_thai),
        usb_backup_config: if can_view_backup_infra {
            Some(state.usb_backup.get_config_status(false))
        } else {
            None
        },
        usb_backups: if can_view_backup_infra {
            state.usb_backup.list_backup_files()
        } else {
            Vec::new()
        },
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloseAndReopenShiftBody {
    outlet_id: Option<String>,
    terminal_id: Option<String>,
    shift_id: Option<String>,
    counted_cash_satang: i64,
    counted_foreign_thb_satang: Option<i64>,
    counted_foreign_usd_satang: Option<i64>,
    counted_cash_is_native_only: Option<bool>,
    closed_by_user_id: Option<String>,
    reopen_next_shift: Option<bool>,
    notes: Option<String>,
}

async fn close_and_reopen_shift_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<CloseAndReopenShiftBody>,
) -> ApiResult<Json<CloseAndReopenShiftResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = body
        .outlet_id
        .unwrap_or_else(|| state.default_outlet_id.clone());
    let terminal_id = state.resolve_terminal_id(&headers, body.terminal_id.as_deref());
    let shift_id = match body.shift_id.filter(|s| !s.trim().is_empty()) {
        Some(id) => id,
        None => state
            .ipc
            .get_active_shift(&outlet_id, &terminal_id)
            .map_err(|e| ApiError::from_message(e, locale))?
            .map(|s| s.id)
            .ok_or_else(|| ApiError::from_message("HTTP 404 No open shift to close", locale))?,
    };
    let closed_by = state.authoritative_actor_id(
        session_user.as_ref(),
        body.closed_by_user_id.as_deref(),
        "USR-CASHIER-01",
    );
    let closed_shift = state
        .ipc
        .close_pos_shift_blind_drop(ClosePosShiftBlindDropInput {
            shift_id: shift_id.clone(),
            counted_cash_satang: body.counted_cash_satang,
            counted_foreign_thb_satang: body.counted_foreign_thb_satang,
            counted_foreign_usd_satang: body.counted_foreign_usd_satang,
            counted_cash_is_native_only: body.counted_cash_is_native_only,
            closed_by_user_id: closed_by.clone(),
            notes: body.notes,
            expected_outlet_id: Some(outlet_id.clone()),
            expected_terminal_id: Some(terminal_id.clone()),
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let z = state
        .ipc
        .generate_shift_z_report(&shift_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let z_ui = format_z_report_for_ui(&z, &fiscal);

    if body.reopen_next_shift.unwrap_or(false) {
        let _ = state
            .ensure_active_shift_open(&outlet_id, &terminal_id, Some(&closed_by))
            .await;
    }

    let backup_res = state
        .usb_backup
        .execute_resilient_backup(&closed_shift.shift_number)
        .ok();
    let closed_by_name = session_user
        .as_ref()
        .map(|u| u.display_name.as_str())
        .unwrap_or("Staff");
    state
        .cloud_events
        .on_shift_closed(&closed_shift.outlet_id, &z, closed_by_name);

    Ok(Json(CloseAndReopenShiftResponseDto {
        ok: true,
        closed_shift,
        z_report: z_ui,
        usb_backup: backup_res.as_ref().map(|r| r.usb_backup.clone()),
        backup_warning_thai: backup_res.and_then(|r| r.backup_warning_thai),
        usb_backup_config: state.usb_backup.get_config_status(false),
        usb_backups: state.usb_backup.list_backup_files(),
    }))
}

async fn simulate_yank_usb_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<SimulateYankUsbResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let cfg = state.usb_backup.get_config_status(false);
    let dir = std::path::PathBuf::from(&cfg.active_effective_dir);
    let _ = std::fs::create_dir_all(&dir);
    let corrupt_name = format!(
        "rube_backup_yanked_{}.db.part",
        rube_core_engine::repositories::epoch_millis_now()
    );
    let corrupt_path = dir.join(&corrupt_name);
    let _ = std::fs::write(&corrupt_path, b"PARTIAL_TRUNCATED_USB_YANK_SIMULATION");
    let backups = state.usb_backup.list_backup_files();
    Ok(Json(SimulateYankUsbResponseDto {
        ok: true,
        corrupt_filename: corrupt_name,
        usb_backups: backups,
        message: "จำลองการดึงแฟลชไดรฟ์ออกระหว่างสำรองข้อมูลสำเร็จ (.part ชั่วคราวจะถูกกวาดล้างอัตโนมัติในรอบสำรองข้อมูลถัดไป โดยไฟล์หลักไม่เสียหาย)",
    }))
}

async fn reports_bundle_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<ReportsBundleResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;

    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let range = parse_date_filter(&q);
    let shifts = state
        .ipc
        .list_shifts_history(outlet_id, 40)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let target_shift_id = q
        .get("shiftId")
        .map(String::as_str)
        .filter(|s| !s.trim().is_empty())
        .or_else(|| shifts.first().map(|s| s.id.as_str()));
    let z_report = target_shift_id.and_then(|sid| {
        state.ipc.generate_shift_z_report(sid).ok().map(|z| {
            let formatted = format_z_report_for_ui(&z, &fiscal);
            sanitize_z_report_for_role(
                formatted,
                &z,
                session_user.as_ref(),
                state.enforce_api_session_auth,
            )
        })
    });
    let privileged = !state.enforce_api_session_auth
        || is_privileged_role(session_user.as_ref().map(|u| u.role));
    let abb_ui = if privileged {
        let abb = state
            .ipc
            .generate_abb_sales_tax_report(outlet_id, range.as_ref())
            .map_err(|e| ApiError::from_message(e, locale))?;
        Some(format_abb_report_for_ui(&abb, &fiscal))
    } else {
        None
    };
    let valuation_ui = if privileged {
        state
            .ipc
            .generate_inventory_valuation_report(outlet_id)
            .ok()
            .map(|v| format_valuation_report_for_ui(&v, &fiscal))
    } else {
        None
    };
    let margin_ui = if privileged {
        state
            .ipc
            .generate_menu_gross_margin_and_cogs_report(outlet_id, range.as_ref())
            .ok()
            .map(|m| format_margin_report_for_ui(&m, &fiscal))
    } else {
        None
    };
    let sanitized_shifts: Vec<_> = shifts
        .iter()
        .map(|s| {
            sanitize_shift_for_role(
                Some(s),
                session_user.as_ref(),
                state.enforce_api_session_auth,
            )
        })
        .collect();

    Ok(Json(ReportsBundleResponseDto {
        z_report,
        abb_report: abb_ui,
        valuation_report: valuation_ui,
        margin_report: margin_ui,
        shifts_history: sanitized_shifts,
        usb_backups: state.usb_backup.list_backup_files(),
    }))
}

async fn z_report_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<ZReportResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let shift_id = q.get("shiftId").map(String::as_str).unwrap_or("");
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let z = state
        .ipc
        .generate_shift_z_report(shift_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let formatted = format_z_report_for_ui(&z, &fiscal);
    let sanitized =
        sanitize_z_report_for_role(formatted, &z, session_user.as_ref(), state.enforce_api_session_auth);
    Ok(Json(ZReportResponseDto { z_report: sanitized }))
}

fn parse_date_filter(q: &HashMap<String, String>) -> Option<ReportDateRangeFilter> {
    let start_date = q.get("startDate").cloned().filter(|s| !s.trim().is_empty());
    let end_date = q.get("endDate").cloned().filter(|s| !s.trim().is_empty());
    if start_date.is_none() && end_date.is_none() {
        None
    } else {
        Some(ReportDateRangeFilter { start_date, end_date })
    }
}

async fn abb_tax_report_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<AbbTaxReportResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let range = parse_date_filter(&q);
    let abb = state
        .ipc
        .generate_abb_sales_tax_report(outlet_id, range.as_ref())
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(AbbTaxReportResponseDto {
        abb_report: format_abb_report_for_ui(&abb, &fiscal),
    }))
}

async fn valuation_report_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<ValuationReportResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let val = state
        .ipc
        .generate_inventory_valuation_report(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ValuationReportResponseDto {
        valuation_report: format_valuation_report_for_ui(&val, &fiscal),
    }))
}

async fn margin_report_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<MarginReportResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let range = parse_date_filter(&q);
    let m = state
        .ipc
        .generate_menu_gross_margin_and_cogs_report(outlet_id, range.as_ref())
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(MarginReportResponseDto {
        margin_report: format_margin_report_for_ui(&m, &fiscal),
    }))
}

async fn audit_logs_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<AuditLogsResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let limit = q.get("limit").and_then(|s| s.parse::<usize>().ok()).unwrap_or(100);
    let audit_logs = state
        .ipc
        .list_security_audit_logs(limit)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(AuditLogsResponseDto { audit_logs }))
}

async fn get_store_settings_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<StoreSettingsResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[
                UserRole::Owner,
                UserRole::Manager,
                UserRole::Cashier,
                UserRole::Warehouse,
            ],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let settings = state
        .ipc
        .get_store_identity_settings(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(StoreSettingsResponseDto { settings }))
}

async fn update_store_settings_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<UpdateStoreIdentitySettingsInput>,
) -> ApiResult<Json<UpdateStoreSettingsResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    body.updated_by_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        Some(&body.updated_by_user_id),
        "USR-OWNER-01",
    );
    let settings = state
        .ipc
        .update_store_identity_settings(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    if let Ok(qr_cfg) = state.ipc.get_qr_ordering_config() {
        let _ = state.guest_qr.sync_with_config(&qr_cfg).await;
    }
    let fiscal_config = state.ipc.get_fiscal_config().ok();
    Ok(Json(UpdateStoreSettingsResponseDto {
        ok: true,
        store_settings: settings.clone(),
        settings,
        fiscal_config,
    }))
}

async fn get_fiscal_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<FiscalConfigResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let fiscal_config = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(FiscalConfigResponseDto { fiscal_config }))
}

async fn update_fiscal_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<UpdateFiscalConfigInput>,
) -> ApiResult<Json<UpdateFiscalConfigResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    body.updated_by_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        Some(&body.updated_by_user_id),
        "USR-OWNER-01",
    );
    let fiscal_config = state
        .ipc
        .update_fiscal_config(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UpdateFiscalConfigResponseDto {
        ok: true,
        fiscal_config,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateLocaleBody {
    ui_locale: LocaleCode,
    receipt_locale: Option<LocaleCode>,
}

async fn update_locale_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpdateLocaleBody>,
) -> ApiResult<Json<UpdateFiscalConfigResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    // R3-H01: Require authenticated staff session before mutating store locale settings
    state
        .require_role(
            session_user.as_ref(),
            &[
                UserRole::Owner,
                UserRole::Manager,
                UserRole::Cashier,
                UserRole::Warehouse,
                UserRole::Kitchen,
            ],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let actor = state.authoritative_actor_id(session_user.as_ref(), None, "USR-OWNER-01");
    let fiscal_config = state
        .ipc
        .update_ui_locale(Some(body.ui_locale), body.receipt_locale, &actor)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UpdateFiscalConfigResponseDto {
        ok: true,
        fiscal_config,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SwitchProfileBody {
    business_profile: Option<BusinessProfile>,
    profile: Option<BusinessProfile>,
}

async fn update_profile_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<SwitchProfileBody>,
) -> ApiResult<Json<SwitchProfileResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let target = body
        .business_profile
        .or(body.profile)
        .ok_or_else(|| ApiError::from_message("HTTP 400 businessProfile is required", locale))?;
    let actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-OWNER-01");
    state
        .ipc
        .set_business_profile_mode(target, actor)
        .map_err(|e| ApiError::from_message(e, locale))?;
    if let Ok(qr_cfg) = state.ipc.get_qr_ordering_config() {
        let _ = state.guest_qr.sync_with_config(&qr_cfg).await;
    }
    Ok(Json(SwitchProfileResponseDto {
        ok: true,
        active_profile: target,
        business_profile: target,
        hmac_signature_hex: None,
        feature_flags: resolve_profile_feature_flags(target),
    }))
}

async fn list_staff_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<StaffUsersListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let staff_users = state
        .ipc
        .list_staff_users()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(StaffUsersListResponseDto { staff_users }))
}

async fn upsert_staff_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<UpsertStaffUserInput>,
) -> ApiResult<Json<UpsertStaffUserResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;

    if let Some(ref su) = session_user {
        if su.role != UserRole::Owner {
            if body.role == UserRole::Owner {
                return Err(ApiError::from_message(
                    "HTTP 403 Forbidden: เฉพาะ OWNER เท่านั้นที่สามารถสร้างบัญชี OWNER ได้",
                    locale,
                ));
            }
            if let Some(ref target_id) = body.id {
                let existing = state.ipc.list_staff_users().unwrap_or_default();
                if existing
                    .iter()
                    .any(|u| u.id == *target_id && u.role == UserRole::Owner)
                {
                    return Err(ApiError::from_message(
                        "HTTP 403 Forbidden: เฉพาะ OWNER เท่านั้นที่สามารถแก้ไขบัญชี OWNER ได้",
                        locale,
                    ));
                }
            }
        }
    }

    body.actor_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        Some(&body.actor_user_id),
        "USR-OWNER-01",
    );
    let user = state
        .ipc
        .upsert_staff_user(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UpsertStaffUserResponseDto {
        ok: true,
        user,
        staff_users: state.ipc.list_staff_users().unwrap_or_default(),
    }))
}

async fn get_usb_backup_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<UsbBackupConfigAndFilesResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let probe = q.get("probe").map(|v| v == "1").unwrap_or(false);
    Ok(Json(UsbBackupConfigAndFilesResponseDto {
        config: state.usb_backup.get_config_status(probe),
        files: state.usb_backup.list_backup_files(),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveUsbBackupBody {
    custom_backup_dir: String,
    mirror_to_local_fallback: Option<bool>,
}

async fn save_usb_backup_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<SaveUsbBackupBody>,
) -> ApiResult<Json<SaveUsbBackupConfigResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-OWNER-01");
    let cfg = state
        .usb_backup
        .save_config(&body.custom_backup_dir, body.mirror_to_local_fallback, actor)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let files = state.usb_backup.list_backup_files();
    Ok(Json(SaveUsbBackupConfigResponseDto {
        ok: true,
        config: cfg.clone(),
        usb_backup_config: cfg,
        usb_backups: files,
    }))
}

async fn list_usb_drives_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<UsbDrivesListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let drives = tokio::task::spawn_blocking({
        let helper = Arc::clone(&state.usb_backup);
        move || helper.list_storage_drives()
    })
    .await
    .unwrap_or_default();
    Ok(Json(UsbDrivesListResponseDto {
        drives,
        usb_backup_config: state.usb_backup.get_config_status(false),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportUsbBackupBody {
    label: Option<String>,
}

async fn export_usb_backup_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Option<Json<ExportUsbBackupBody>>,
) -> ApiResult<Json<ExportUsbBackupResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let label_owned = body
        .and_then(|Json(b)| b.label)
        .unwrap_or_default();
    let label = if label_owned.trim().is_empty() {
        "MANUAL"
    } else {
        label_owned.trim()
    };
    let res = state
        .usb_backup
        .execute_resilient_backup(label)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let files = state.usb_backup.list_backup_files();
    Ok(Json(ExportUsbBackupResponseDto {
        ok: true,
        usb_backup: res.usb_backup,
        used_fallback_local: res.used_fallback_local,
        backup_warning_thai: res.backup_warning_thai,
        usb_backup_config: state.usb_backup.get_config_status(false),
        usb_backups: files.clone(),
        files,
    }))
}

async fn list_usb_files_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<UsbBackupFilesListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UsbBackupFilesListResponseDto {
        files: state.usb_backup.list_backup_files(),
    }))
}

async fn get_ups_state_handler(State(state): State<Arc<AppState>>) -> Json<UpsStateGetResponseDto> {
    let alert_banner = state.ups_monitor.get_active_ui_alert_banner();
    Json(UpsStateGetResponseDto {
        protection_state: state.ups_monitor.get_protection_state(),
        is_write_locked: state.ups_monitor.is_write_locked_by_low_battery(),
        checkpoint_count: state.ups_monitor.get_emergency_checkpoint_count(),
        ups_banner: alert_banner.clone(),
        alert_banner,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsStatePostBody {
    ac_present: bool,
    battery_charge_percent: u8,
    estimated_runtime_seconds: Option<u32>,
    outlet_id: Option<String>,
}

async fn post_ups_state_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpsStatePostBody>,
) -> ApiResult<Json<UpsStatePostResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;

    let prev_ckpts = state.ups_monitor.get_emergency_checkpoint_count();
    let runtime_secs = body.estimated_runtime_seconds.unwrap_or(600);
    let ups_mon = Arc::clone(&state.ups_monitor);
    let report = UpsHidPowerReport {
        ac_present: body.ac_present,
        battery_charge_percent: body.battery_charge_percent,
        estimated_runtime_seconds: runtime_secs,
    };
    let next_state =
        tokio::task::spawn_blocking(move || ups_mon.handle_manual_override_report(report))
            .await
            .map_err(|e| {
                ApiError::from_message(format!("HTTP 500 UPS state worker error: {e}"), locale)
            })?;
    let new_ckpts = state.ups_monitor.get_emergency_checkpoint_count();
    let event = UpsPowerStateEvent {
        ac_present: body.ac_present,
        battery_charge_percent: body.battery_charge_percent,
        estimated_runtime_seconds: runtime_secs,
        triggered_wal_checkpoint: new_ckpts > prev_ckpts,
    };

    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    state
        .cloud_events
        .on_ups_state_changed(outlet_id, next_state, &event);

    let alert_banner = state.ups_monitor.get_active_ui_alert_banner();
    Ok(Json(UpsStatePostResponseDto {
        ok: true,
        protection_state: next_state,
        is_write_locked: state.ups_monitor.is_write_locked_by_low_battery(),
        checkpoint_count: new_ckpts,
        ups_banner: alert_banner.clone(),
        alert_banner,
    }))
}
