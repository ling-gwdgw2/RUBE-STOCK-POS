//! Thermal Printer Spooler Queue Resilience (`spooler_queue.rs`)
//!
//! Buffers rendered ESC/POS raster print jobs when the thermal printer cover is open or out of paper,
//! alerts the cashier without rolling back or blocking the committed POS order, and automatically
//! flushes queued receipts in FIFO order when hardware returns to ready state.

use crate::printer::escpos_chunker::RenderedThaiAbbPrintJob;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpooledPrintJobRecord {
    pub job_id: String,
    pub sales_order_id: String,
    pub receipt_number: String,
    pub rendered_job: RenderedThaiAbbPrintJob,
    pub enqueued_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SubmitPrintJobStatus {
    PrintedImmediately,
    QueuedPaperOutOrCoverOpen,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitPrintJobResult {
    pub status: SubmitPrintJobStatus,
    pub job_id: String,
    pub sales_order_id: String,
    pub receipt_number: String,
    pub ui_alert_thai: Option<String>,
    pub pending_queue_length: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReadyChangeResult {
    pub printer_ready: bool,
    pub auto_flushed_jobs: Vec<SpooledPrintJobRecord>,
}

struct SpoolerInner {
    printer_ready: bool,
    pending_queue: VecDeque<SpooledPrintJobRecord>,
    completed_history: Vec<SpooledPrintJobRecord>,
}

pub struct ThermalPrinterSpoolerQueue {
    inner: Mutex<SpoolerInner>,
}

impl Default for ThermalPrinterSpoolerQueue {
    fn default() -> Self {
        Self::new()
    }
}

fn current_epoch_iso() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}

impl ThermalPrinterSpoolerQueue {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(SpoolerInner {
                printer_ready: true,
                pending_queue: VecDeque::new(),
                completed_history: Vec::new(),
            }),
        }
    }

    pub fn is_printer_ready(&self) -> bool {
        self.inner.lock().map(|g| g.printer_ready).unwrap_or(false)
    }

    pub fn get_pending_queue_length(&self) -> usize {
        self.inner.lock().map(|g| g.pending_queue.len()).unwrap_or(0)
    }

    pub fn get_completed_print_history(&self) -> Vec<SpooledPrintJobRecord> {
        self.inner
            .lock()
            .map(|g| g.completed_history.clone())
            .unwrap_or_default()
    }

    pub fn submit_print_job(
        &self,
        sales_order_id: impl Into<String>,
        receipt_number: impl Into<String>,
        rendered_job: RenderedThaiAbbPrintJob,
    ) -> SubmitPrintJobResult {
        let sales_order_id = sales_order_id.into();
        let receipt_number = receipt_number.into();
        let record = SpooledPrintJobRecord {
            job_id: format!("PRN-JOB-{receipt_number}"),
            sales_order_id: sales_order_id.clone(),
            receipt_number: receipt_number.clone(),
            rendered_job,
            enqueued_at: current_epoch_iso(),
        };

        let can_dedupe = !sales_order_id.is_empty() && !sales_order_id.starts_with("MANUAL-");
        let mut guard = self.inner.lock().expect("spooler lock");

        if guard.printer_ready {
            if can_dedupe {
                if let Some(slot) = guard
                    .completed_history
                    .iter_mut()
                    .find(|j| j.sales_order_id == sales_order_id)
                {
                    *slot = record.clone();
                } else {
                    guard.completed_history.push(record.clone());
                }
            } else {
                guard.completed_history.push(record.clone());
            }
            return SubmitPrintJobResult {
                status: SubmitPrintJobStatus::PrintedImmediately,
                job_id: record.job_id,
                sales_order_id: record.sales_order_id,
                receipt_number: record.receipt_number,
                ui_alert_thai: None,
                pending_queue_length: guard.pending_queue.len(),
            };
        }

        if can_dedupe {
            if let Some(slot) = guard
                .pending_queue
                .iter_mut()
                .find(|j| j.sales_order_id == sales_order_id)
            {
                *slot = record.clone();
            } else {
                guard.pending_queue.push_back(record.clone());
            }
        } else {
            guard.pending_queue.push_back(record.clone());
        }

        SubmitPrintJobResult {
            status: SubmitPrintJobStatus::QueuedPaperOutOrCoverOpen,
            job_id: record.job_id,
            sales_order_id: record.sales_order_id,
            receipt_number: record.receipt_number,
            ui_alert_thai: Some(
                "แจ้งเตือน: เครื่องพิมพ์ใบเสร็จไม่พร้อม (กระดาษหมดหรือฝาเปิด) — บันทึกบิลสำเร็จแล้ว และเก็บใบเสร็จเข้าคิวพิมพ์อัตโนมัติเมื่อใส่กระดาษเสร็จ".to_string(),
            ),
            pending_queue_length: guard.pending_queue.len(),
        }
    }

    pub fn set_hardware_ready_state(&self, ready: bool) -> HardwareReadyChangeResult {
        let mut guard = self.inner.lock().expect("spooler lock");
        guard.printer_ready = ready;
        let mut flushed = Vec::new();
        if guard.printer_ready {
            while let Some(job) = guard.pending_queue.pop_front() {
                guard.completed_history.push(job.clone());
                flushed.push(job);
            }
        }
        HardwareReadyChangeResult {
            printer_ready: guard.printer_ready,
            auto_flushed_jobs: flushed,
        }
    }
}
