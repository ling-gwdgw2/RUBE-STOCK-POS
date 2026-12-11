//! End-to-End Strongly Typed HTTP API Contract DTOs (`api_contracts/mod.rs`).
//!
//! Every Axum route handler in `packages/app-server/src/routes/` MUST return a concrete
//! `#[derive(Serialize)]` DTO from this module (or a domain result struct from `rube-core-engine` /
//! `rube-shared-contracts`) — NEVER untyped `serde_json::json!`.

pub mod catalog_kds;
pub mod construction;
pub mod onboarding_bootstrap;
pub mod pos_checkout;
pub mod printer_auth;
pub mod qr_cloud_update;
pub mod shift_reports_settings;
pub mod staff_scanner;
pub mod ts_codegen;
pub mod warehouse_barcode;

use serde::Serialize;

/// Standard JSON error payload returned by middleware and non-ApiError early exits.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiErrorBodyDto {
    pub error: String,
}

impl ApiErrorBodyDto {
    pub fn new(error: impl Into<String>) -> Self {
        Self {
            error: error.into(),
        }
    }
}

/// Minimal `{ "ok": true }` acknowledgement DTO.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OkResponseDto {
    pub ok: bool,
}

impl OkResponseDto {
    pub fn ok() -> Self {
        Self { ok: true }
    }
}
