//! Modular Axum Routes: Thermal Printer Hardware & PIN Session/Override Auth (`printer_auth.rs`).

use crate::api_contracts::printer_auth::{
    AuthMeResponseDto, HardwarePrintOutcomeDto, KickDrawerResponseDto, PinLoginResponseDto,
    PrintCanvasRasterResponseDto, PrintRawResponseDto, PrinterConfigResponseDto,
    PrinterDispatchResultDto, PrinterStateResponseDto, SavePrinterConfigResponseDto,
    TestPrintResponseDto, WindowsPrintersListResponseDto,
};
use crate::api_contracts::OkResponseDto;
use crate::auth_rbac::{
    check_pin_lockout, normalize_override_scope, AuthTokenPurpose,
};
use crate::error_i18n::{ApiError, ApiResult};
use crate::media_usb_reports::{PrinterHardwareConfig, PrinterHardwareMode};
use crate::state::AppState;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rube_core_engine::repositories::epoch_millis_now;
use rube_hal_drivers::printer::{
    build_esc_pos_wire_job_from_1bit_bitmap, list_installed_system_printers,
    render_thai_receipt_abb_esc_pos_job, send_raw_bytes_over_tcp_9100,
    send_raw_bytes_to_usb_spooler, SubmitPrintJobStatus, ThaiAbbReceiptLineInput,
    ThaiAbbReceiptPrintInput, ESC_POS_KICK_DRAWER,
};
use rube_shared_contracts::currency::format_vat_rate_percent;
use rube_shared_contracts::ipc_commands::{CheckoutPaymentMethod, UserRole};
use serde::Deserialize;
use std::sync::Arc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/printer/config", get(get_printer_config_handler).post(save_printer_config_handler))
        .route("/api/printer/windows-list", get(list_printers_handler))
        .route("/api/printer/print-raw", post(print_raw_handler))
        .route("/api/hal/print-canvas-raster", post(print_canvas_raster_handler))
        .route("/api/hal/printer-state", post(set_printer_state_handler))
        .route("/api/printer/test-print", post(test_print_handler))
        .route("/api/printer/kick-drawer", post(kick_drawer_handler))
        .route("/api/hal/kick-drawer", post(kick_drawer_handler))
        .route("/api/auth/me", get(auth_me_handler))
        .route("/api/auth/pin-login", post(pin_login_handler))
        .route("/api/auth/logout", post(logout_handler))
}

async fn get_printer_config_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<PrinterConfigResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let cfg = state.get_printer_config();
    Ok(Json(PrinterConfigResponseDto {
        printer_config: cfg.clone(),
        config: cfg,
        printers: list_installed_system_printers(),
    }))
}

async fn save_printer_config_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<PrinterHardwareConfig>,
) -> ApiResult<Json<SavePrinterConfigResponseDto>> {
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
    let saved = state
        .save_printer_config(body, actor)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(SavePrinterConfigResponseDto {
        ok: true,
        printer_config: saved.clone(),
        config: saved,
    }))
}

async fn list_printers_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<WindowsPrintersListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let is_onboarded = state.ipc.is_system_onboarded().unwrap_or(true);
    if is_onboarded {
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
    }
    let printers = list_installed_system_printers();
    Ok(Json(WindowsPrintersListResponseDto { printers }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrintRawBody {
    raw_esc_pos_base64: Option<String>,
    monochrome_bitmap_base64: Option<String>,
    width_px: Option<u16>,
    height_px: Option<u32>,
    kick_cash_drawer: Option<bool>,
    cut_paper: Option<bool>,
    sales_order_id: Option<String>,
    receipt_number: Option<String>,
    override_config: Option<PrinterHardwareConfig>,
}

async fn dispatch_bytes_to_configured_printer(
    state: &AppState,
    cfg: &PrinterHardwareConfig,
    raw_bytes: &[u8],
) -> Result<PrinterDispatchResultDto, String> {
    match cfg.mode {
        PrinterHardwareMode::SimulatedMemory => Ok(PrinterDispatchResultDto {
            transport: Some("SIMULATED_MEMORY"),
            target: None,
            printer_name: None,
            bytes_written: raw_bytes.len(),
            dispatched: true,
            queued: None,
        }),
        PrinterHardwareMode::BrowserPrintDialog => Ok(PrinterDispatchResultDto {
            transport: Some("BROWSER_PRINT_DIALOG"),
            target: None,
            printer_name: None,
            bytes_written: raw_bytes.len(),
            dispatched: false,
            queued: None,
        }),
        PrinterHardwareMode::LanTcp9100 => {
            let resolved_ip = state.validate_printer_tcp_target(&cfg.tcp_host, cfg.tcp_port)?;
            let host = resolved_ip.to_string();
            let port = cfg.tcp_port;
            let bytes = raw_bytes.to_vec();
            let res = tokio::task::spawn_blocking(move || {
                send_raw_bytes_over_tcp_9100(&host, port, &bytes, 5_000)
            })
            .await
            .map_err(|e| format!("Print worker join error: {e}"))??;
            Ok(PrinterDispatchResultDto {
                transport: Some("LAN_TCP_9100"),
                target: Some(format!("{}:{}", resolved_ip, cfg.tcp_port)),
                printer_name: None,
                bytes_written: res.bytes_written,
                dispatched: true,
                queued: None,
            })
        }
        PrinterHardwareMode::WindowsRawUsb => {
            let name = cfg.windows_printer_name.clone();
            let bytes = raw_bytes.to_vec();
            let doc_name = "RUBE-STOCK-POS Receipt".to_string();
            let written = tokio::task::spawn_blocking(move || {
                send_raw_bytes_to_usb_spooler(&name, &bytes, &doc_name)
            })
            .await
            .map_err(|e| format!("Print worker join error: {e}"))??;
            Ok(PrinterDispatchResultDto {
                transport: Some("WINDOWS_RAW_USB"),
                target: None,
                printer_name: Some(cfg.windows_printer_name.clone()),
                bytes_written: written,
                dispatched: true,
                queued: None,
            })
        }
    }
}

async fn print_raw_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<PrintRawBody>,
) -> ApiResult<Json<PrintRawResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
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
                UserRole::Kitchen,
            ],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;

    if body.override_config.is_some() {
        state
            .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
            .map_err(|e| ApiError::from_message(e, locale))?;
    }

    let _guard = state.hardware_print_lock.lock().await;
    let cfg = body
        .override_config
        .unwrap_or_else(|| state.get_printer_config());

    let mut queued_by_spooler = false;
    let mut pending_requeue_record = None;
    let raw_bytes: Vec<u8> = if let Some(b64) = body.raw_esc_pos_base64.as_deref() {
        STANDARD
            .decode(b64.trim().as_bytes())
            .map_err(|_| ApiError::from_message("HTTP 400 Invalid rawEscPosBase64", locale))?
    } else if let Some(bmp_b64) = body.monochrome_bitmap_base64.as_deref() {
        let bmp = STANDARD
            .decode(bmp_b64.trim().as_bytes())
            .map_err(|_| ApiError::from_message("HTTP 400 Invalid monochromeBitmapBase64", locale))?;
        let w = body.width_px.unwrap_or(if cfg.paper_width_mm == 58 { 384 } else { 576 });
        let h = body.height_px.unwrap_or(1);
        let job = build_esc_pos_wire_job_from_1bit_bitmap(
            &bmp,
            w,
            h,
            body.kick_cash_drawer.unwrap_or(false),
            body.cut_paper.unwrap_or(true),
            Vec::new(),
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
        let wire = job.wire_payload_bytes.clone();
        let (spool, spooled_record) = state.printer_spooler.submit_print_job_with_record(
            body.sales_order_id.unwrap_or_else(|| "MANUAL-CANVAS".to_string()),
            body.receipt_number.unwrap_or_else(|| "CANVAS".to_string()),
            job,
        );
        if spool.status == SubmitPrintJobStatus::QueuedPaperOutOrCoverOpen {
            queued_by_spooler = true;
        } else {
            pending_requeue_record = Some(spooled_record);
        }
        wire
    } else {
        return Err(ApiError::from_message(
            "HTTP 400 Missing rawEscPosBase64 or monochromeBitmapBase64",
            locale,
        ));
    };

    if queued_by_spooler {
        return Ok(Json(PrintRawResponseDto {
            ok: true,
            queued: Some(true),
            result: PrinterDispatchResultDto {
                transport: None,
                target: None,
                printer_name: None,
                bytes_written: 0,
                dispatched: false,
                queued: Some(true),
            },
        }));
    }

    let result = match dispatch_bytes_to_configured_printer(&state, &cfg, &raw_bytes).await {
        Ok(r) => r,
        Err(e) => {
            if let Some(rec) = pending_requeue_record {
                state.printer_spooler.requeue_failed_jobs(vec![rec]);
            }
            return Err(ApiError::from_message(e, locale));
        }
    };
    Ok(Json(PrintRawResponseDto {
        ok: true,
        queued: None,
        result,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrintCanvasRasterBody {
    packed_bitmap_base64: String,
    width_px: u16,
    height_px: u32,
    kick_cash_drawer: Option<bool>,
    sales_order_id: Option<String>,
    receipt_number: Option<String>,
}

async fn print_canvas_raster_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<PrintCanvasRasterBody>,
) -> ApiResult<Json<PrintCanvasRasterResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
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
                UserRole::Kitchen,
            ],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let _guard = state.hardware_print_lock.lock().await;
    let cfg = state.get_printer_config();
    let bmp = STANDARD
        .decode(body.packed_bitmap_base64.trim().as_bytes())
        .map_err(|_| ApiError::from_message("HTTP 400 Invalid packedBitmapBase64", locale))?;
    let job = build_esc_pos_wire_job_from_1bit_bitmap(
        &bmp,
        body.width_px,
        body.height_px,
        body.kick_cash_drawer.unwrap_or(false),
        true,
        Vec::new(),
    )
    .map_err(|e| ApiError::from_message(e, locale))?;
    let packets_count = job.packets.len();
    let max_packet_byte_length = job.packets.iter().map(|p| p.raw_bytes.len()).max().unwrap_or(0);
    let wire_bytes = job.wire_payload_bytes.clone();
    let wire_byte_length = wire_bytes.len();
    let (mut spool, spooled_record) = state.printer_spooler.submit_print_job_with_record(
        body.sales_order_id.unwrap_or_else(|| "MANUAL-CANVAS".to_string()),
        body.receipt_number.unwrap_or_else(|| "CANVAS".to_string()),
        job,
    );
    let transport_mode = match cfg.mode {
        PrinterHardwareMode::SimulatedMemory => "SIMULATED_MEMORY",
        PrinterHardwareMode::LanTcp9100 => "LAN_TCP_9100",
        PrinterHardwareMode::WindowsRawUsb => "WINDOWS_RAW_USB",
        PrinterHardwareMode::BrowserPrintDialog => "BROWSER_PRINT_DIALOG",
    };
    let hardware_outcome = if spool.status == SubmitPrintJobStatus::QueuedPaperOutOrCoverOpen {
        HardwarePrintOutcomeDto {
            dispatched_to_hardware: false,
            queued: Some(true),
            transport_mode,
            bytes_written: 0,
            error_message: None,
        }
    } else {
        match dispatch_bytes_to_configured_printer(&state, &cfg, &wire_bytes).await {
            Ok(res) => HardwarePrintOutcomeDto {
                dispatched_to_hardware: true,
                queued: None,
                transport_mode,
                bytes_written: res.bytes_written,
                error_message: None,
            },
            Err(err) => {
                // R2-H01: Re-queue failed hardware dispatch back into the spooler for auto-flush on recovery
                state.printer_spooler.requeue_failed_jobs(vec![spooled_record]);
                spool.status = SubmitPrintJobStatus::QueuedPaperOutOrCoverOpen;
                spool.pending_queue_length = state.printer_spooler.get_pending_queue_length();
                HardwarePrintOutcomeDto {
                    dispatched_to_hardware: false,
                    queued: Some(true),
                    transport_mode,
                    bytes_written: 0,
                    error_message: Some(err),
                }
            }
        }
    };
    Ok(Json(PrintCanvasRasterResponseDto {
        packets_count,
        max_packet_byte_length,
        wire_byte_length,
        spool_result: spool,
        hardware_outcome,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrinterReadyStateBody {
    ready: bool,
}

async fn set_printer_state_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<PrinterReadyStateBody>,
) -> ApiResult<Json<PrinterStateResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let _guard = state.hardware_print_lock.lock().await;
    let res = state.printer_spooler.set_hardware_ready_state(body.ready);
    let cfg = state.get_printer_config();
    let mut flushed_succeeded = 0usize;
    let mut requeued_failed = 0usize;
    let mut flush_errors: Vec<String> = Vec::new();

    if body.ready && !res.auto_flushed_jobs.is_empty() {
        let mut iter = res.auto_flushed_jobs.into_iter();
        while let Some(job) = iter.next() {
            match dispatch_bytes_to_configured_printer(
                &state,
                &cfg,
                &job.rendered_job.wire_payload_bytes,
            )
            .await
            {
                Ok(_) => {
                    flushed_succeeded += 1;
                }
                Err(err) => {
                    flush_errors.push(format!("{}: {err}", job.job_id));
                    let mut remaining = vec![job];
                    remaining.extend(iter);
                    requeued_failed = remaining.len();
                    state.printer_spooler.requeue_failed_jobs(remaining);
                    break;
                }
            }
        }
    }

    Ok(Json(PrinterStateResponseDto {
        ready: state.printer_spooler.is_printer_ready(),
        auto_flushed_count: flushed_succeeded,
        requeued_count: requeued_failed,
        pending_queue_length: state.printer_spooler.get_pending_queue_length(),
        flush_errors,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestPrintBody {
    outlet_id: Option<String>,
    override_config: Option<PrinterHardwareConfig>,
}

async fn test_print_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<TestPrintBody>,
) -> ApiResult<Json<TestPrintResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;

    if body.override_config.is_some() {
        state
            .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
            .map_err(|e| ApiError::from_message(e, locale))?;
    }

    let _guard = state.hardware_print_lock.lock().await;
    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let settings = state
        .ipc
        .get_store_identity_settings(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let cfg = body
        .override_config
        .unwrap_or_else(|| state.get_printer_config());
    let width_px = if cfg.paper_width_mm == 58 { 384 } else { 576 };

    let rendered = render_thai_receipt_abb_esc_pos_job(&ThaiAbbReceiptPrintInput {
        store_name: format!("{} [TEST PRINT]", settings.store_name),
        store_address: Some(fiscal.store_address),
        tax_id: settings.tax_id,
        branch_code: settings.branch_code,
        pos_reg_no: settings.rd_pos_reg_no,
        receipt_number: "TEST-PRINT-001".to_string(),
        abb_tax_invoice_no: "ABB-TEST-001".to_string(),
        country_code: Some(fiscal.country_code),
        receipt_locale: Some(fiscal.receipt_locale),
        vat_rate_percent_label: Some(format_vat_rate_percent(fiscal.vat_rate_bps)),
        tax_mode: Some(fiscal.default_tax_mode),
        lines: vec![ThaiAbbReceiptLineInput {
            item_name: "ทดสอบเครื่องพิมพ์ความร้อน 203-DPI / ທົດສອບເຄື່ອງພິມ".to_string(),
            quantity_formatted: "1".to_string(),
            line_total_formatted: "0.00".to_string(),
            modifiers_text: None,
        }],
        subtotal_formatted: "0.00".to_string(),
        discount_formatted: "0.00".to_string(),
        cash_rounding_discount_formatted: None,
        net_before_tax_formatted: "0.00".to_string(),
        tax_formatted: "0.00".to_string(),
        total_formatted: "0.00".to_string(),
        payment_method: CheckoutPaymentMethod::Cash,
        payment_summary_label: Some("TEST".to_string()),
        split_payment_lines: None,
        cash_tendered_formatted: None,
        change_given_formatted: None,
        fx_tender_summary_line: None,
        slip_ref_last4: None,
        kick_cash_drawer: false,
        width_px: Some(width_px),
    })
    .map_err(|e| ApiError::from_message(e, locale))?;

    let wire = rendered.wire_payload_bytes.clone();
    let (spool, spooled_record) = state
        .printer_spooler
        .submit_print_job_with_record("MANUAL-TEST", "TEST-PRINT-001", rendered);
    let dispatch = if spool.status == SubmitPrintJobStatus::QueuedPaperOutOrCoverOpen {
        PrinterDispatchResultDto {
            transport: None,
            target: None,
            printer_name: None,
            bytes_written: 0,
            dispatched: false,
            queued: Some(true),
        }
    } else {
        match dispatch_bytes_to_configured_printer(&state, &cfg, &wire).await {
            Ok(res) => res,
            Err(e) => {
                state.printer_spooler.requeue_failed_jobs(vec![spooled_record]);
                return Err(ApiError::from_message(e, locale));
            }
        }
    };

    Ok(Json(TestPrintResponseDto {
        ok: true,
        spool_result: spool,
        dispatch,
    }))
}

async fn kick_drawer_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<KickDrawerResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let _guard = state.hardware_print_lock.lock().await;
    let cfg = state.get_printer_config();
    let transport_mode = match cfg.mode {
        PrinterHardwareMode::SimulatedMemory => "SIMULATED_MEMORY",
        PrinterHardwareMode::LanTcp9100 => "LAN_TCP_9100",
        PrinterHardwareMode::WindowsRawUsb => "WINDOWS_RAW_USB",
        PrinterHardwareMode::BrowserPrintDialog => "BROWSER_PRINT_DIALOG",
    };
    match dispatch_bytes_to_configured_printer(&state, &cfg, &ESC_POS_KICK_DRAWER).await {
        Ok(dispatch) => Ok(Json(KickDrawerResponseDto {
            ok: true,
            dispatch: Some(dispatch),
            outcome: HardwarePrintOutcomeDto {
                dispatched_to_hardware: true,
                queued: None,
                transport_mode,
                bytes_written: ESC_POS_KICK_DRAWER.len(),
                error_message: None,
            },
        })),
        Err(err) => Ok(Json(KickDrawerResponseDto {
            ok: false,
            dispatch: None,
            outcome: HardwarePrintOutcomeDto {
                dispatched_to_hardware: false,
                queued: None,
                transport_mode,
                bytes_written: 0,
                error_message: Some(err),
            },
        })),
    }
}

async fn auth_me_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<AuthMeResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(AuthMeResponseDto {
        authenticated: session_user.is_some(),
        user: session_user,
        enforce_api_session_auth: state.enforce_api_session_auth,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PinLoginBody {
    pin: Option<String>,
    user_id: Option<String>,
    purpose: Option<String>,
    stateless_override: Option<bool>,
    #[serde(alias = "actionScope", alias = "scope")]
    override_scope: Option<String>,
}

async fn pin_login_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<PinLoginBody>,
) -> ApiResult<Json<PinLoginResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let _guard = state.pin_auth_lock.lock().await;
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;

    let pin = body.pin.unwrap_or_default();
    let target_user_id = body
        .user_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let is_override = body.stateless_override.unwrap_or(false)
        || body
            .purpose
            .as_deref()
            .map(|p| p.eq_ignore_ascii_case("OVERRIDE"))
            .unwrap_or(false);
    let purpose = if is_override {
        AuthTokenPurpose::Override
    } else {
        AuthTokenPurpose::Session
    };

    // CRIT-01 (Fail-Closed): OVERRIDE token issuance MUST declare a specific, non-ANY scope.
    let normalized_scope = if is_override {
        match normalize_override_scope(body.override_scope.as_deref()) {
            Some(s) if !s.is_empty() && s != "ANY" => Some(s),
            _ => {
                return Err(ApiError::from_message(
                    "HTTP 400 Bad Request: การขอรหัสอนุมัติผู้จัดการ (OVERRIDE) ต้องระบุ overrideScope ที่ชัดเจนและห้ามใช้ ANY",
                    locale,
                ));
            }
        }
    } else {
        None
    };

    let global_bucket = if is_override {
        "GLOBAL_OVERRIDE_PIN".to_string()
    } else {
        "GLOBAL_SESSION_PIN".to_string()
    };
    let mut lock_keys = vec![global_bucket];
    if let Some(uid) = target_user_id {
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

    let verified_opt = state
        .ipc
        .authenticate_staff_by_pin(&pin, None, target_user_id)
        .ok();

    let Some(user) = verified_opt else {
        state.record_pin_failure_and_persist(&lock_keys, now_ms);
        return Err(ApiError::from_message(
            if is_override {
                "HTTP 403 Forbidden: รหัส PIN ผู้อนุมัติไม่ถูกต้อง"
            } else {
                "HTTP 401 Unauthorized: รหัส PIN พนักงานไม่ถูกต้อง"
            },
            locale,
        ));
    };

    if is_override && !matches!(user.role, UserRole::Owner | UserRole::Manager) {
        state.record_pin_failure_and_persist(&lock_keys, now_ms);
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้น",
            locale,
        ));
    }

    // Security hardening (C8): NEVER clear global PIN failure buckets on a single user's login
    // (otherwise an attacker could guess 4 wrong Owner PINs, log in with their own Cashier PIN
    // to reset the counter to 0, and brute-force infinitely). Only clear the authenticated user's
    // own per-user bucket; global buckets expire strictly via the 5-minute sliding window.
    if target_user_id == Some(user.id.as_str()) {
        state.clear_pin_failures_and_persist(&[format!("USER:{}", user.id)]);
    }

    let (token, expires_at_ms) = state
        .issue_auth_token_with_scope(&user.id, purpose, normalized_scope.as_deref())
        .map_err(|e| ApiError::from_message(e, locale))?;

    Ok(Json(PinLoginResponseDto {
        ok: true,
        user,
        token: token.clone(),
        session_token: token.clone(),
        override_token: if is_override { Some(token) } else { None },
        override_scope: normalized_scope,
        purpose: if is_override { "OVERRIDE" } else { "SESSION" },
        expires_at_ms,
        expires_at: format!("unix_ms:{expires_at_ms}"),
    }))
}

async fn logout_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Json<OkResponseDto> {
    state.revoke_auth_token_from_headers(&headers);
    Json(OkResponseDto::ok())
}
