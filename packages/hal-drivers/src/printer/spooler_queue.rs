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

pub const MAX_COMPLETED_PRINT_HISTORY: usize = 50;

struct SpoolerInner {
    printer_ready: bool,
    pending_queue: VecDeque<SpooledPrintJobRecord>,
    completed_history: VecDeque<SpooledPrintJobRecord>,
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

/// R2-H02: Strips heavy 203-DPI ESC/POS bitmap packet bytes before archiving into bounded history
/// so 2-4 GB RAM POS terminals never accumulate hundreds of MB of completed bitmaps.
fn strip_payload_for_completed_history(mut record: SpooledPrintJobRecord) -> SpooledPrintJobRecord {
    record.rendered_job.packets.clear();
    record.rendered_job.packets.shrink_to_fit();
    record.rendered_job.wire_payload_bytes.clear();
    record.rendered_job.wire_payload_bytes.shrink_to_fit();
    record
}

fn push_bounded_completed_history(
    history: &mut VecDeque<SpooledPrintJobRecord>,
    record: SpooledPrintJobRecord,
    can_dedupe: bool,
) {
    let compact = strip_payload_for_completed_history(record);
    if can_dedupe {
        if let Some(slot) = history
            .iter_mut()
            .find(|j| j.sales_order_id == compact.sales_order_id)
        {
            *slot = compact;
            return;
        }
    }
    while history.len() >= MAX_COMPLETED_PRINT_HISTORY {
        history.pop_front();
    }
    history.push_back(compact);
}

impl ThermalPrinterSpoolerQueue {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(SpoolerInner {
                printer_ready: true,
                pending_queue: VecDeque::new(),
                completed_history: VecDeque::new(),
            }),
        }
    }

    pub fn is_printer_ready(&self) -> bool {
        self.inner.lock().map(|g| g.printer_ready).unwrap_or(false)
    }

    pub fn get_pending_queue_length(&self) -> usize {
        self.inner.lock().map(|g| g.pending_queue.len()).unwrap_or(0)
    }

    pub fn get_completed_print_history_len(&self) -> usize {
        self.inner
            .lock()
            .map(|g| g.completed_history.len())
            .unwrap_or(0)
    }

    pub fn get_completed_print_history(&self) -> Vec<SpooledPrintJobRecord> {
        self.inner
            .lock()
            .map(|g| g.completed_history.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn submit_print_job(
        &self,
        sales_order_id: impl Into<String>,
        receipt_number: impl Into<String>,
        rendered_job: RenderedThaiAbbPrintJob,
    ) -> SubmitPrintJobResult {
        let (res, _) = self.submit_print_job_with_record(sales_order_id, receipt_number, rendered_job);
        res
    }

    /// R2-H01: Submits a print job and also returns the full unstripped `SpooledPrintJobRecord`
    /// so callers can invoke `requeue_failed_jobs(vec![record])` if hardware dispatch fails.
    pub fn submit_print_job_with_record(
        &self,
        sales_order_id: impl Into<String>,
        receipt_number: impl Into<String>,
        rendered_job: RenderedThaiAbbPrintJob,
    ) -> (SubmitPrintJobResult, SpooledPrintJobRecord) {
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
            push_bounded_completed_history(&mut guard.completed_history, record.clone(), can_dedupe);
            let res = SubmitPrintJobResult {
                status: SubmitPrintJobStatus::PrintedImmediately,
                job_id: record.job_id.clone(),
                sales_order_id: record.sales_order_id.clone(),
                receipt_number: record.receipt_number.clone(),
                ui_alert_thai: None,
                pending_queue_length: guard.pending_queue.len(),
            };
            return (res, record);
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

        let res = SubmitPrintJobResult {
            status: SubmitPrintJobStatus::QueuedPaperOutOrCoverOpen,
            job_id: record.job_id.clone(),
            sales_order_id: record.sales_order_id.clone(),
            receipt_number: record.receipt_number.clone(),
            ui_alert_thai: Some(
                "แจ้งเตือน: เครื่องพิมพ์ใบเสร็จไม่พร้อม (กระดาษหมดหรือฝาเปิด) — บันทึกบิลสำเร็จแล้ว และเก็บใบเสร็จเข้าคิวพิมพ์อัตโนมัติเมื่อใส่กระดาษเสร็จ".to_string(),
            ),
            pending_queue_length: guard.pending_queue.len(),
        };
        (res, record)
    }

    pub fn set_hardware_ready_state(&self, ready: bool) -> HardwareReadyChangeResult {
        let mut guard = self.inner.lock().expect("spooler lock");
        guard.printer_ready = ready;
        let mut flushed = Vec::new();
        if guard.printer_ready {
            while let Some(job) = guard.pending_queue.pop_front() {
                push_bounded_completed_history(&mut guard.completed_history, job.clone(), false);
                flushed.push(job);
            }
        }
        HardwareReadyChangeResult {
            printer_ready: guard.printer_ready,
            auto_flushed_jobs: flushed,
        }
    }

    /// Re-queues jobs that failed hardware dispatch during auto-flush, restoring them
    /// in original FIFO order at the front of `pending_queue` and marking hardware not ready.
    pub fn requeue_failed_jobs(&self, failed_jobs: Vec<SpooledPrintJobRecord>) {
        if failed_jobs.is_empty() {
            return;
        }
        let mut guard = self.inner.lock().expect("spooler lock");
        guard.printer_ready = false;
        for job in failed_jobs.into_iter().rev() {
            guard
                .completed_history
                .retain(|c| !(c.job_id == job.job_id && c.enqueued_at == job.enqueued_at));
            guard.pending_queue.push_front(job);
        }
    }
}
