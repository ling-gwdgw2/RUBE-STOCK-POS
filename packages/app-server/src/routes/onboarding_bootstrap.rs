//! Modular Axum Routes: Onboarding, Health, Cluster & Bootstrap (`onboarding_bootstrap.rs`).

use crate::api_contracts::onboarding_bootstrap::{
    BootstrapClusterStatusDto, BootstrapFullResponseDto, BootstrapIpcStatsDto,
    BootstrapLedgerInvariantDto, BootstrapLockedPrinterConfigDto, BootstrapLockedResponseDto,
    BootstrapLockedStaffUserDto, BootstrapLockedStoreSettingsDto,
    BootstrapPrinterSpoolerSummaryDto, BootstrapPrinterSummaryDto, BootstrapQrOrderingSummaryDto,
    BootstrapResponseDto, BootstrapStaffScannerSummaryDto, BootstrapUnonboardedResponseDto,
    ClusterMdnsAdvertisementDto, ClusterOpenPinResponseDto, ClusterRecoverQuarantineResponseDto,
    ClusterStatusInnerDto, ClusterStatusResponseDto, ClusterStopResponseDto, HealthResponseDto,
    OnboardingCompleteResponseDto, OnboardingPreviewModeResponseDto, OnboardingStatusResponseDto,
    RecoveryKitFileDto,
};
use crate::auth_rbac::{
    check_pin_lockout, filter_server_kds_tickets_for_profile, is_privileged_role,
    is_server_category_in_profile, is_server_variant_in_profile, resolve_profile_feature_flags,
    sanitize_catalog_variants_for_role, sanitize_drawer_movements_for_role,
    sanitize_recent_orders_for_role, sanitize_shift_for_role, sanitize_z_report_for_role,
    AuthTokenPurpose,
};
use rube_core_engine::repositories::epoch_millis_now;
use crate::error_i18n::{ApiError, ApiResult};
use crate::media_usb_reports::{
    format_abb_report_for_ui, format_margin_report_for_ui, format_valuation_report_for_ui,
    format_z_report_for_ui, PrinterHardwareConfig,
};
use crate::network_util::detect_lan_ipv4_addresses;
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use crate::generate_recovery_passphrase_formatted;
use rube_core_engine::repositories::security_settings::UpsertStaffUserInput;
use rube_core_engine::repositories::types::FirstRunOnboardingInput;
use rube_hal_drivers::printer::list_installed_system_printers;
use rube_shared_contracts::currency::{
    default_la_fiscal_config, default_th_fiscal_config, CashRoundingStepMajor, CountryCode,
    FxRatesConfigDto, LaoQrVerificationPolicy, LocaleCode,
};
use rube_shared_contracts::fixed_point::TaxMode;
use rube_shared_contracts::ipc_commands::{BusinessProfile, UserRole};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/health", get(health_handler))
        .route("/api/onboarding/status", get(onboarding_status_handler))
        .route("/api/onboarding/complete", post(onboarding_complete_handler))
        .route("/api/onboarding/preview-mode", post(onboarding_preview_mode_handler))
        .route("/api/onboarding/preview-wizard", post(onboarding_preview_mode_handler))
        .route("/api/bootstrap", get(bootstrap_handler))
        .route("/api/cluster/status", get(cluster_status_handler))
        .route("/api/cluster/open-pin", post(cluster_open_pin_handler))
        .route("/api/cluster/stop", post(cluster_stop_handler))
        .route(
            "/api/cluster/recover-quarantine",
            post(cluster_recover_quarantine_handler),
        )
}

async fn health_handler(State(state): State<Arc<AppState>>) -> Json<HealthResponseDto> {
    let onboarded = state.ipc.is_system_onboarded().unwrap_or(false);
    Json(HealthResponseDto {
        ok: true,
        service: "RUBE-STOCK-POS-RUST",
        version: state.auto_update.current_version().to_string(),
        cipher_version: state.engine.cipher_version().to_string(),
        onboarded,
        ups_state: state.ups_monitor.get_protection_state(),
        terminal_id: state.cluster_coordinator.get_terminal_id(),
    })
}

async fn onboarding_status_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<OnboardingStatusResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let onboarded = state
        .ipc
        .is_system_onboarded()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let force_preview = state.force_wizard_preview.load(Ordering::Relaxed);
    let active_profile = if onboarded {
        state
            .ipc
            .get_verified_business_profile_mode()
            .ok()
    } else {
        None
    };
    let fiscal = if onboarded {
        state.ipc.get_fiscal_config().ok()
    } else {
        None
    };
    let store_name = if onboarded {
        state
            .ipc
            .get_store_identity_settings(&state.default_outlet_id)
            .ok()
            .map(|s| s.store_name)
    } else {
        None
    };

    Ok(Json(OnboardingStatusResponseDto {
        onboarded,
        require_first_run_wizard: state.require_first_run_wizard,
        force_wizard_preview: force_preview,
        should_show_wizard: force_preview || (state.require_first_run_wizard && !onboarded),
        keystore_manifest_exists: state.keystore_manifest_path.exists(),
        store_name,
        business_profile: active_profile,
        fiscal_config: fiscal,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OnboardingCompleteBody {
    store_name: Option<String>,
    store_address: Option<String>,
    country_code: Option<CountryCode>,
    ui_locale: Option<LocaleCode>,
    receipt_locale: Option<LocaleCode>,
    tax_id: Option<String>,
    branch_code: Option<String>,
    rd_pos_reg_no: Option<String>,
    prompt_pay_id: Option<String>,
    lao_qr_static_template: Option<String>,
    lao_qr_verification_policy: Option<LaoQrVerificationPolicy>,
    vat_rate_bps: Option<i64>,
    default_tax_mode: Option<TaxMode>,
    cash_rounding_step_major: Option<CashRoundingStepMajor>,
    scale_price_embedded_multiplier: Option<i64>,
    fx_rates: Option<FxRatesConfigDto>,
    business_profile: Option<BusinessProfile>,
    owner_display_name: Option<String>,
    owner_username: Option<String>,
    owner_pin: Option<String>,
    recovery_passphrase: Option<String>,
    cashier_display_name: Option<String>,
    cashier_pin: Option<String>,
    opening_cash_satang: Option<i64>,
    #[serde(alias = "loadDemoSampleCatalog")]
    seed_starter_catalog: Option<bool>,
    starter_pack_mode: Option<String>,
    printer_config: Option<PrinterHardwareConfig>,
}

async fn onboarding_complete_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<OnboardingCompleteBody>,
) -> ApiResult<Json<OnboardingCompleteResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let _guard = state.onboarding_lock.lock().await;

    if state
        .ipc
        .is_system_onboarded()
        .map_err(|e| ApiError::from_message(e, locale))?
    {
        return Err(ApiError::from_message(
            "HTTP 409 Conflict: ระบบได้ตั้งค่าร้านค้าเสร็จสมบูรณ์แล้ว ไม่สามารถรัน First-Run Onboarding ซ้ำได้",
            locale,
        ));
    }

    // Validate owner recovery passphrase BEFORE mutating the database so invalid (< 12 char)
    // passphrases fail cleanly with HTTP 400 and never leave a mismatched Recovery Kit.
    let effective_recovery_passphrase = match body
        .recovery_passphrase
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(pass) => {
            if pass.chars().count() < 12 {
                return Err(ApiError::from_message(
                    "HTTP 400 Bad Request: รหัสกู้คืนฐานข้อมูล (Recovery Passphrase) ต้องมีความยาวอย่างน้อย 12 ตัวอักษร",
                    locale,
                ));
            }
            pass.to_string()
        }
        None => generate_recovery_passphrase_formatted()
            .map_err(|e| ApiError::from_message(e, locale))?,
    };

    let country_code = body.country_code.unwrap_or(CountryCode::Th);
    let default_fiscal = if country_code == CountryCode::La {
        default_la_fiscal_config()
    } else {
        default_th_fiscal_config()
    };

    let seed_starter = body.seed_starter_catalog.unwrap_or_else(|| {
        body.starter_pack_mode
            .as_deref()
            .map(|m| !m.eq_ignore_ascii_case("EMPTY"))
            .unwrap_or(true)
    });

    let input = FirstRunOnboardingInput {
        business_profile: body.business_profile.unwrap_or(BusinessProfile::Hybrid),
        country_code: Some(country_code),
        ui_locale: Some(body.ui_locale.unwrap_or(default_fiscal.ui_locale)),
        receipt_locale: Some(body.receipt_locale.unwrap_or(default_fiscal.receipt_locale)),
        vat_rate_bps: body.vat_rate_bps,
        default_tax_mode: body.default_tax_mode,
        cash_rounding_step_major: body.cash_rounding_step_major,
        scale_price_embedded_multiplier: body.scale_price_embedded_multiplier,
        store_name: body.store_name.unwrap_or_default(),
        store_address: body.store_address,
        tax_id: body.tax_id.unwrap_or_default(),
        branch_code: body.branch_code.unwrap_or_else(|| "00000".to_string()),
        rd_pos_reg_no: body.rd_pos_reg_no.unwrap_or_default(),
        prompt_pay_id: body.prompt_pay_id.unwrap_or_default(),
        lao_qr_static_template: body.lao_qr_static_template,
        lao_qr_verification_policy: body.lao_qr_verification_policy,
        fx_rates: body.fx_rates,
        owner_display_name: body.owner_display_name.unwrap_or_else(|| "Owner".to_string()),
        owner_username: body.owner_username,
        owner_pin: body.owner_pin.unwrap_or_default(),
        load_demo_sample_catalog: seed_starter,
        opening_cash_satang: body
            .opening_cash_satang
            .unwrap_or_else(|| rube_shared_contracts::currency::get_default_opening_cash_satang_for_country(country_code)),
    };

    let result = state
        .ipc
        .initialize_first_run_onboarding(input)
        .map_err(|e| ApiError::from_message(e, locale))?;

    // Optional starter cashier account if provided in onboarding payload
    if let Some(pin) = body
        .cashier_pin
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        let display = body
            .cashier_display_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Cashier")
            .to_string();
        let _ = state.ipc.upsert_staff_user(UpsertStaffUserInput {
            id: None,
            username: "cashier".to_string(),
            display_name: display,
            role: UserRole::Cashier,
            pin: Some(pin.to_string()),
            active: Some(true),
            actor_user_id: result.owner_user_id.clone(),
        });
    }

    // Optional printer config saved during onboarding
    if let Some(pcfg) = body.printer_config {
        let _ = state.save_printer_config(pcfg, &result.owner_user_id);
    }

    state.seeded.store(true, Ordering::Relaxed);
    state.force_wizard_preview.store(false, Ordering::Relaxed);
    state.ensure_session_hmac_secret_persisted();

    // ALWAYS re-wrap Slot 2 (`argon2_recovery_slot`) using the EXACT live SQLCipher DEK currently
    // open in `CoreEngine` (never generating a divergent DEK, never swallowing errors), and
    // cryptographically self-verify that `effective_recovery_passphrase` unlocks the manifest.
    let updated_manifest = state
        .engine
        .rewrap_keystore_recovery_passphrase(
            &state.keystore_manifest_path,
            &result.terminal_id,
            &effective_recovery_passphrase,
        )
        .map_err(|e| {
            ApiError::from_message(
                format!("HTTP 500 Failed to wrap Dual-KEK Recovery Passphrase into keystore.manifest.json: {e}"),
                locale,
            )
        })?;
    let keystore_manifest_exists = state.keystore_manifest_path.exists();

    let (session_token, expires_at_ms) = state
        .issue_auth_token(&result.owner_user_id, AuthTokenPurpose::Session)
        .map_err(|e| ApiError::from_message(e, locale))?;

    let owner_user = state
        .ipc
        .list_staff_users()
        .map_err(|e| ApiError::from_message(e, locale))?
        .into_iter()
        .find(|u| u.id == result.owner_user_id)
        .ok_or_else(|| {
            ApiError::from_message(
                "HTTP 500 Owner user record missing immediately after onboarding completion",
                locale,
            )
        })?;
    let active_shift = state
        .ipc
        .get_active_shift(&result.outlet_id, &result.terminal_id)
        .ok()
        .flatten();
    let store_settings = state.ipc.get_store_identity_settings(&result.outlet_id).ok();
    let recovery_kit_filename = format!("RUBE-POS-RECOVERY-KIT-{}.json", result.terminal_id);
    let recovery_kit_content = serde_json::to_string_pretty(&RecoveryKitFileDto {
        format: "RUBE-STOCK-POS-V4-SQLCIPHER-RECOVERY-KIT",
        terminal_id: result.terminal_id.clone(),
        outlet_id: result.outlet_id.clone(),
        owner_user_id: result.owner_user_id.clone(),
        key_id: updated_manifest.key_id,
        dek_fingerprint_sha256_hex: updated_manifest.dek_fingerprint_sha256_hex,
        recovery_passphrase: effective_recovery_passphrase.clone(),
        keystore_manifest_path: state.keystore_manifest_path.display().to_string(),
        note: "Keep this recovery kit offline in a safe place for hardware-swap DB recovery.",
    })
    .unwrap_or_default();

    Ok(Json(OnboardingCompleteResponseDto {
        onboarding: result,
        ok: true,
        session_token,
        expires_at_ms,
        expires_at: format!("unix_ms:{expires_at_ms}"),
        keystore_manifest_exists,
        recovery_kit_filename,
        recovery_kit_content,
        owner_user,
        active_shift,
        store_settings,
        recovery_key_formatted: effective_recovery_passphrase,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WizardPreviewBody {
    enabled: Option<bool>,
    show: Option<bool>,
}

async fn onboarding_preview_mode_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<WizardPreviewBody>,
) -> ApiResult<Json<OnboardingPreviewModeResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let enabled = body.show.or(body.enabled).unwrap_or(false);
    state.force_wizard_preview.store(enabled, Ordering::Relaxed);
    Ok(Json(OnboardingPreviewModeResponseDto {
        ok: true,
        force_wizard_preview: enabled,
    }))
}

async fn bootstrap_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<BootstrapResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;

    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;

    let onboarded = state
        .ipc
        .is_system_onboarded()
        .map_err(|e| ApiError::from_message(e, locale))?;
    if !onboarded {
        let preview_flag = state.force_wizard_preview.load(Ordering::Relaxed);
        return Ok(Json(BootstrapResponseDto::Unonboarded(Box::new(
            BootstrapUnonboardedResponseDto {
                onboarded: false,
                requires_onboarding: true,
                is_session_authenticated: false,
                is_preview_wizard: preview_flag,
                require_first_run_wizard: state.require_first_run_wizard,
                force_wizard_preview: preview_flag,
                enforce_api_session_auth: state.enforce_api_session_auth,
                current_user: None,
                staff_users: Vec::new(),
                fiscal_config: default_th_fiscal_config(),
                profile: BusinessProfile::Hybrid,
                business_profile: BusinessProfile::Hybrid,
                feature_flags: resolve_profile_feature_flags(BusinessProfile::Hybrid),
                active_shift: None,
                catalog: Vec::new(),
                catalog_detailed: Vec::new(),
                categories: Vec::new(),
                suppliers: Vec::new(),
                outlets: Vec::new(),
                bom_edges: Vec::new(),
                modifiers: Vec::new(),
                modifier_groups: Vec::new(),
                kds_tickets: Vec::new(),
                recent_orders: Vec::new(),
                held_bills: Vec::new(),
                shifts_history: Vec::new(),
                drawer_movements: Vec::new(),
                usb_backups: Vec::new(),
                ups_banner: state.ups_monitor.get_active_ui_alert_banner(),
                printer: BootstrapPrinterSummaryDto {
                    ready: state.printer_spooler.is_printer_ready(),
                    pending_queue_length: state.printer_spooler.get_pending_queue_length(),
                },
            },
        ))));
    }

    let outlet_id = q
        .get("outletId")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(&state.default_outlet_id)
        .to_string();
    let terminal_id = state.resolve_terminal_id(&headers, q.get("terminalId").map(String::as_str));

    // When session auth is enforced and request is unauthenticated, return login-only bootstrap
    if state.enforce_api_session_auth && session_user.is_none() {
        let store_settings = state
            .ipc
            .get_store_identity_settings(&outlet_id)
            .map_err(|e| ApiError::from_message(e, locale))?;
        let fiscal = state
            .ipc
            .get_fiscal_config()
            .map_err(|e| ApiError::from_message(e, locale))?;
        let active_profile = state
            .ipc
            .get_verified_business_profile_mode()
            .map_err(|e| ApiError::from_message(e, locale))?;
        let staff_users: Vec<BootstrapLockedStaffUserDto> = state
            .ipc
            .list_staff_users()
            .map_err(|e| ApiError::from_message(e, locale))?
            .into_iter()
            .filter(|u| u.active)
            .map(|u| BootstrapLockedStaffUserDto {
                id: u.id,
                display_name: u.display_name,
                role: u.role,
                active: u.active,
            })
            .collect();
        let ups_banner = state.ups_monitor.get_active_ui_alert_banner();

        return Ok(Json(BootstrapResponseDto::Locked(Box::new(
            BootstrapLockedResponseDto {
                onboarded: true,
                requires_onboarding: false,
                authenticated: false,
                is_session_authenticated: false,
                is_preview_wizard: state.force_wizard_preview.load(Ordering::Relaxed),
                enforce_api_session_auth: true,
                current_user: None,
                outlet_id,
                terminal_id,
                store_settings: BootstrapLockedStoreSettingsDto {
                    store_name: store_settings.store_name,
                    branch_code: store_settings.branch_code,
                    outlet_code: store_settings.outlet_code,
                    tax_id: store_settings.tax_id,
                    business_profile: active_profile,
                    fiscal_config: fiscal.clone(),
                },
                fiscal_config: fiscal,
                printer_config: BootstrapLockedPrinterConfigDto { paper_width_mm: 80 },
                ledger_invariant: None,
                profile: active_profile,
                business_profile: active_profile,
                feature_flags: resolve_profile_feature_flags(active_profile),
                staff_users,
                active_shift: None,
                catalog: Vec::new(),
                catalog_detailed: Vec::new(),
                categories: Vec::new(),
                suppliers: Vec::new(),
                outlets: Vec::new(),
                bom_edges: Vec::new(),
                modifiers: Vec::new(),
                modifier_groups: Vec::new(),
                kds_tickets: Vec::new(),
                recent_orders: Vec::new(),
                held_bills: Vec::new(),
                shifts_history: Vec::new(),
                drawer_movements: Vec::new(),
                usb_backups: Vec::new(),
                ups_state: state.ups_monitor.get_protection_state(),
                ups_banner: ups_banner.clone(),
                ups_alert_banner: ups_banner,
                printer: BootstrapPrinterSummaryDto {
                    ready: state.printer_spooler.is_printer_ready(),
                    pending_queue_length: state.printer_spooler.get_pending_queue_length(),
                },
            },
        ))));
    }

    let su = session_user.as_ref();
    let is_priv = !state.enforce_api_session_auth && su.is_none()
        || is_privileged_role(su.map(|u| u.role));
    let active_profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let feature_flags = resolve_profile_feature_flags(active_profile);
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let store_settings = state
        .ipc
        .get_store_identity_settings(&outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlets = state
        .ipc
        .list_outlets()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let staff_users = state
        .ipc
        .list_staff_users()
        .map_err(|e| ApiError::from_message(e, locale))?;

    let all_categories = state
        .ipc
        .list_categories()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let has_const_cats = all_categories.iter().any(|c| c.id.starts_with("CAT-CONST-"));
    let categories: Vec<_> = all_categories
        .iter()
        .filter(|c| is_server_category_in_profile(c, active_profile, "WAREHOUSE", has_const_cats))
        .cloned()
        .collect();

    let all_variants = state
        .ipc
        .list_catalog_variants_detailed(&outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let scoped_variants: Vec<_> = all_variants
        .into_iter()
        .filter(|v| is_server_variant_in_profile(v, active_profile, "WAREHOUSE"))
        .collect();
    let catalog_hydrated = state
        .media
        .hydrate_and_serialize_catalog_variants(scoped_variants);
    let catalog = sanitize_catalog_variants_for_role(
        catalog_hydrated,
        su,
        state.enforce_api_session_auth,
    );

    let modifiers = if feature_flags.enable_role_based_modifiers {
        state.ipc.list_modifiers().unwrap_or_default()
    } else {
        Vec::new()
    };
    let modifier_groups = if feature_flags.enable_role_based_modifiers {
        state
            .ipc
            .list_modifier_groups_with_modifiers()
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let bom_edges = if feature_flags.enable_multi_level_bom {
        state.ipc.list_bom_edges().unwrap_or_default()
    } else {
        Vec::new()
    };
    let suppliers = state.ipc.list_suppliers().unwrap_or_default();

    let auto_open_shift = q
        .get("autoOpenShift")
        .map(|v| v != "false" && v != "0")
        .unwrap_or(true);
    if auto_open_shift && !state.ups_monitor.is_write_locked_by_low_battery() {
        let _ = state
            .ensure_active_shift_open(&outlet_id, &terminal_id, su.map(|u| u.id.as_str()))
            .await;
    }
    let active_shift = state
        .ipc
        .get_active_shift(&outlet_id, &terminal_id)
        .unwrap_or(None);
    let active_shift_sanitized =
        sanitize_shift_for_role(active_shift.as_ref(), su, state.enforce_api_session_auth);
    let shifts_history_raw = state
        .ipc
        .list_shifts_history(&outlet_id, 30)
        .unwrap_or_default();
    let shifts_history: Vec<_> = shifts_history_raw
        .iter()
        .map(|s| sanitize_shift_for_role(Some(s), su, state.enforce_api_session_auth))
        .collect();
    let drawer_movements_raw = active_shift
        .as_ref()
        .and_then(|s| state.ipc.list_cash_drawer_movements(&s.id).ok())
        .unwrap_or_default();
    let drawer_movements = sanitize_drawer_movements_for_role(
        &drawer_movements_raw,
        su,
        state.enforce_api_session_auth,
    );
    let ledger_invariant = state
        .ipc
        .verify_ledger_conservation_invariant(&outlet_id)
        .ok()
        .map(|inv| BootstrapLedgerInvariantDto {
            valid: inv.valid,
            mismatches: inv.mismatches,
        })
        .unwrap_or_else(|| BootstrapLedgerInvariantDto {
            valid: true,
            mismatches: Vec::new(),
        });

    let z_report_json = if let Some(ref sh) = active_shift {
        if let Ok(z) = state.ipc.generate_shift_z_report(&sh.id) {
            let formatted = format_z_report_for_ui(&z, &fiscal);
            sanitize_z_report_for_role(formatted, &z, su, state.enforce_api_session_auth)
        } else {
            serde_json::Value::Null
        }
    } else {
        serde_json::Value::Null
    };

    let recent_orders_raw = state
        .ipc
        .list_recent_sales_orders(&outlet_id, 50)
        .unwrap_or_default();
    let recent_orders = sanitize_recent_orders_for_role(
        &recent_orders_raw,
        su,
        state.enforce_api_session_auth,
    );
    let held_bills = state.ipc.list_held_bills(&outlet_id).unwrap_or_default();

    let kds_tickets_raw = state
        .ipc
        .list_kitchen_orders_all_stations(&outlet_id, false)
        .unwrap_or_default();
    let kds_tickets = filter_server_kds_tickets_for_profile(kds_tickets_raw, active_profile);

    let valuation_report = if is_priv {
        state
            .ipc
            .generate_inventory_valuation_report(&outlet_id)
            .ok()
            .map(|r| format_valuation_report_for_ui(&r, &fiscal))
            .unwrap_or(serde_json::Value::Null)
    } else {
        serde_json::Value::Null
    };
    let margin_report = if is_priv {
        state
            .ipc
            .generate_menu_gross_margin_and_cogs_report(&outlet_id, None)
            .ok()
            .map(|r| format_margin_report_for_ui(&r, &fiscal))
            .unwrap_or(serde_json::Value::Null)
    } else {
        serde_json::Value::Null
    };
    let abb_report = if is_priv {
        state
            .ipc
            .generate_abb_sales_tax_report(&outlet_id, None)
            .ok()
            .map(|r| format_abb_report_for_ui(&r, &fiscal))
            .unwrap_or(serde_json::Value::Null)
    } else {
        serde_json::Value::Null
    };

    let can_view_wifi_password = is_priv;
    let can_view_table_qr = is_priv
        || matches!(
            session_user.as_ref().map(|u| u.role),
            Some(UserRole::Cashier)
        );
    let can_view_staff_pairing = is_priv
        || matches!(
            session_user.as_ref().map(|u| u.role),
            Some(UserRole::Warehouse)
        );

    let mut qr_config = state.ipc.get_qr_ordering_config().unwrap_or_default();
    if !can_view_wifi_password {
        qr_config.wifi_password.clear();
    }
    let qr_status = state.guest_qr.get_runtime_status(Some(&qr_config));
    let guest_orders = if feature_flags.enable_guest_qr_ordering {
        state.ipc.list_guest_orders(&outlet_id).unwrap_or_default()
    } else {
        Vec::new()
    };
    let guest_service_calls = if feature_flags.enable_guest_qr_ordering {
        state
            .ipc
            .list_guest_service_calls(&outlet_id)
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let printer_config = state.get_printer_config();
    let barcode_label_config = state.get_barcode_label_config();
    let usb_backup_config = if is_priv {
        Some(state.usb_backup.get_config_status(false))
    } else {
        None
    };
    let usb_backup_files = if is_priv {
        state.usb_backup.list_backup_files()
    } else {
        Vec::new()
    };
    let staff_scanner_cfg = state.engine.get_staff_scanner_config().unwrap_or_default();
    let mut staff_scanner_status = state
        .staff_scanner
        .get_runtime_status(Some(&staff_scanner_cfg));
    if !can_view_staff_pairing {
        staff_scanner_status.pairing_code.clear();
        staff_scanner_status.pairing_qr_url.clear();
    }
    let cloud_status = if is_priv {
        state.cloud_worker.get_status().ok()
    } else {
        None
    };

    let qr_table_sessions = if feature_flags.enable_guest_qr_ordering && can_view_table_qr {
        state
            .ipc
            .list_table_qr_sessions(&outlet_id, Some(&qr_status.base_url))
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let system_printers = list_installed_system_printers();
    let current_epoch = state.cluster_coordinator.get_current_epoch();
    let cluster_status = BootstrapClusterStatusDto {
        operating_mode: state.cluster_coordinator.get_operating_mode(),
        role_state: state.cluster_coordinator.get_role_state(),
        cluster_epoch: current_epoch,
        current_epoch,
        terminal_id: state.cluster_coordinator.get_terminal_id(),
        global_tx_seq: state.cluster_coordinator.get_global_tx_seq(),
        should_bind_tcp_listener: state.cluster_coordinator.should_bind_tcp_listener(),
        ipc_stats: BootstrapIpcStatsDto {
            reads_routed: state.ipc.total_reads_routed(),
            writes_routed: state.ipc.total_writes_routed(),
        },
    };
    let ups_banner = state.ups_monitor.get_active_ui_alert_banner();
    let printer_ready = state.printer_spooler.is_printer_ready();
    let printer_pending = state.printer_spooler.get_pending_queue_length();
    let is_authenticated = session_user.is_some() || !state.enforce_api_session_auth;
    let pending_orders_count = guest_orders
        .iter()
        .filter(|o| o.status == rube_shared_contracts::qr_ordering::QrGuestOrderStatus::PendingConfirm)
        .count();
    let open_service_calls_count = guest_service_calls.len();
    let staff_pending_drafts_count = staff_scanner_status.pending_drafts_count;

    Ok(Json(BootstrapResponseDto::Full(Box::new(
        BootstrapFullResponseDto {
            onboarded: true,
            requires_onboarding: false,
            authenticated: is_authenticated,
            is_session_authenticated: is_authenticated,
            is_preview_wizard: state.force_wizard_preview.load(Ordering::Relaxed),
            enforce_api_session_auth: state.enforce_api_session_auth,
            current_user: session_user,
            outlet_id,
            terminal_id,
            outlets,
            store_settings,
            fiscal_config: fiscal,
            profile: active_profile,
            business_profile: active_profile,
            feature_flags,
            staff_users,
            categories,
            catalog_detailed: catalog.clone(),
            catalog,
            modifiers,
            modifier_groups,
            bom_edges,
            suppliers,
            active_shift: active_shift_sanitized,
            shifts_history,
            drawer_movements,
            z_report: z_report_json,
            recent_orders,
            held_bills,
            kds_tickets,
            valuation_report,
            margin_report,
            abb_report,
            printer_config,
            barcode_label_config,
            system_printers,
            printer: BootstrapPrinterSummaryDto {
                ready: printer_ready,
                pending_queue_length: printer_pending,
            },
            printer_spooler: BootstrapPrinterSpoolerSummaryDto {
                ready: printer_ready,
                pending_queue_length: printer_pending,
                completed_history_count: state.printer_spooler.get_completed_print_history_len(),
            },
            ups_state: state.ups_monitor.get_protection_state(),
            ups_banner: ups_banner.clone(),
            ups_alert_banner: ups_banner,
            ups_checkpoint_count: state.ups_monitor.get_emergency_checkpoint_count(),
            cluster_status: cluster_status.clone(),
            cluster: cluster_status,
            ledger_invariant,
            usb_backup_config,
            usb_backup_files: usb_backup_files.clone(),
            usb_backups: usb_backup_files,
            qr_ordering: BootstrapQrOrderingSummaryDto {
                config: qr_config.clone(),
                status: qr_status.clone(),
                pending_orders_count,
                open_service_calls_count,
            },
            qr_ordering_config: qr_config,
            qr_ordering_status: qr_status,
            qr_guest_orders: guest_orders,
            qr_table_sessions,
            qr_service_calls: guest_service_calls,
            staff_pending_drafts_count,
            staff_scanner: BootstrapStaffScannerSummaryDto {
                config: staff_scanner_cfg,
                status: staff_scanner_status.clone(),
            },
            staff_scanner_status,
            cloud_companion: cloud_status.clone(),
            cloud_companion_status: cloud_status,
        },
    ))))
}

async fn cluster_status_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<ClusterStatusResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;

    let listener_status = state.cluster_listener.get_status();
    Ok(Json(ClusterStatusResponseDto {
        cluster: ClusterStatusInnerDto {
            operating_mode: state.cluster_coordinator.get_operating_mode(),
            role_state: state.cluster_coordinator.get_role_state(),
            cluster_epoch: state.cluster_coordinator.get_current_epoch(),
            terminal_id: state.cluster_coordinator.get_terminal_id(),
            global_tx_seq: state.cluster_coordinator.get_global_tx_seq(),
            should_bind_tcp_listener: state.cluster_coordinator.should_bind_tcp_listener(),
            listener_running: listener_status.running,
            bound_port: listener_status.bound_port,
            mdns_active: listener_status.mdns_active,
            mdns_broadcast_count: listener_status.mdns_broadcast_count,
            ca_fingerprint_sha256: listener_status.ca_fingerprint_sha256,
        },
        ipc_reads_routed: state.ipc.total_reads_routed(),
        ipc_writes_routed: state.ipc.total_writes_routed(),
        cipher_version: state.engine.cipher_version().to_string(),
        status: StatusCode::OK.as_u16(),
    }))
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenClusterPinBody {
    bind_host: Option<String>,
    port: Option<u16>,
}

async fn cluster_open_pin_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Option<Json<OpenClusterPinBody>>,
) -> ApiResult<Json<ClusterOpenPinResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let opts = body.map(|b| b.0).unwrap_or_default();
    let bind_host = opts.bind_host.as_deref().unwrap_or("0.0.0.0");
    let requested_port = opts.port.unwrap_or(4443);

    state.cluster_coordinator.enable_multi_terminal_lan_cluster();
    let listener_status = state
        .cluster_listener
        .start_if_needed(bind_host, requested_port)
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let pin = state
        .cluster_coordinator
        .open_pairing_window_with_6_digit_pin(None)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let ip = detect_lan_ipv4_addresses()
        .into_iter()
        .next()
        .unwrap_or_else(|| "127.0.0.1".to_string());
    let mdns = state
        .cluster_coordinator
        .build_mdns_leader_advertisement(&ip, listener_status.bound_port);
    Ok(Json(ClusterOpenPinResponseDto {
        pairing_pin: pin,
        operating_mode: state.cluster_coordinator.get_operating_mode(),
        listener_running: listener_status.running,
        bound_port: listener_status.bound_port,
        ca_cert_pem: listener_status.ca_cert_pem,
        ca_fingerprint_sha256: listener_status.ca_fingerprint_sha256,
        mdns_active: listener_status.mdns_active,
        mdns_advertisement: ClusterMdnsAdvertisementDto {
            service_type: mdns.service_type,
            ip_address: mdns.ip_address,
            port: mdns.port,
            txt_records: mdns.txt_records,
        },
    }))
}

async fn cluster_stop_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<ClusterStopResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    state.cluster_listener.stop().await;
    state.cluster_coordinator.disable_lan_cluster_to_standalone();
    Ok(Json(ClusterStopResponseDto {
        ok: true,
        operating_mode: state.cluster_coordinator.get_operating_mode(),
        listener_running: false,
    }))
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecoverClusterQuarantineBody {
    owner_pin: Option<String>,
}

async fn cluster_recover_quarantine_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<RecoverClusterQuarantineBody>,
) -> ApiResult<Json<ClusterRecoverQuarantineResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let _guard = state.pin_auth_lock.lock().await;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner])
        .map_err(|e| ApiError::from_message(e, locale))?;

    let pin = body.owner_pin.unwrap_or_default().trim().to_string();
    if pin.len() < 4 {
        return Err(ApiError::from_message(
            "HTTP 400 Bad Request: กรุณาระบุรหัส PIN ของ OWNER เพื่อยืนยันการปลดสถานะ Read-Only Quarantine",
            locale,
        ));
    }

    let owner_user_id = session_user.as_ref().map(|u| u.id.as_str());
    let mut lock_keys = vec!["GLOBAL_OVERRIDE_PIN".to_string()];
    if let Some(uid) = owner_user_id {
        lock_keys.push(format!("USER:{uid}"));
    }
    let now_ms = epoch_millis_now();
    {
        let mut trackers = state
            .pin_fail_trackers
            .lock()
            .map_err(|_| ApiError::from_message("Internal tracker lock error", locale))?;
        check_pin_lockout(&mut trackers, &lock_keys, now_ms)
            .map_err(|e| ApiError::from_message(e, locale))?;
    }

    let verified_owner = state
        .ipc
        .authenticate_staff_by_pin(&pin, None, owner_user_id)
        .ok()
        .filter(|u| u.role == UserRole::Owner);
    let Some(owner) = verified_owner else {
        state.record_pin_failure_and_persist(&lock_keys, now_ms);
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: รหัส PIN ของเจ้าของร้าน (OWNER) ไม่ถูกต้อง",
            locale,
        ));
    };
    state.clear_pin_failures_and_persist(&[format!("USER:{}", owner.id)]);

    let outcome = state
        .cluster_coordinator
        .recover_from_quarantine(&owner.id)
        .map_err(|e| ApiError::from_message(e, locale))?;

    Ok(Json(ClusterRecoverQuarantineResponseDto {
        ok: true,
        role_state: state.cluster_coordinator.get_role_state(),
        cluster_epoch: outcome.new_cluster_epoch,
        leader_terminal_id: outcome.new_leader_terminal_id,
    }))
}
