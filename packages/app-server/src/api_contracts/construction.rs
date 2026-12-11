//! Strongly typed HTTP DTOs for `/api/construction/*` B2B routes.

use rube_core_engine::repositories::construction_catalog_customer::SerialLotTintHistoryDto;
use rube_shared_contracts::construction::{
    ArAgingReportDto, ArBillingStatementDto, ArInvoiceDto, ArPaymentDto, BulkPriceUpdateResultDto,
    CustomerArSummaryDto, CustomerDto, CustomerProjectDto, DeliveryOrderDto,
    MaterialEstimatorResultDto, OrderLineRemainingDeliveryDto, QuotationDto,
    VariantConstructionSpecDto, VariantPendingCustomerPickupDto, VariantPriceTierDto,
    VariantUomPackDto,
};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConstructionBootstrapResponseDto {
    pub specs: Vec<VariantConstructionSpecDto>,
    pub uom_packs: Vec<VariantUomPackDto>,
    pub price_tiers: Vec<VariantPriceTierDto>,
    pub customers: Vec<CustomerDto>,
    pub projects: Vec<CustomerProjectDto>,
    pub pending_pickups: Vec<VariantPendingCustomerPickupDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertConstructionSpecResponseDto {
    pub spec: VariantConstructionSpecDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum UomPacksQueryResponseDto {
    ByBarcode {
        pack: Option<VariantUomPackDto>,
    },
    List {
        #[serde(rename = "uomPacks")]
        uom_packs: Vec<VariantUomPackDto>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertUomPackResponseDto {
    pub pack: VariantUomPackDto,
    pub uom_packs: Vec<VariantUomPackDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PriceTiersListResponseDto {
    pub price_tiers: Vec<VariantPriceTierDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertPriceTierResponseDto {
    pub tier: VariantPriceTierDto,
    pub price_tiers: Vec<VariantPriceTierDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkPriceUpdateResponseDto {
    pub result: BulkPriceUpdateResultDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomersListResponseDto {
    pub customers: Vec<CustomerDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCustomerResponseDto {
    pub customer: CustomerDto,
    pub customers: Vec<CustomerDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerArSummaryResponseDto {
    pub summary: CustomerArSummaryDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectsListResponseDto {
    pub projects: Vec<CustomerProjectDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertProjectResponseDto {
    pub project: CustomerProjectDto,
    pub projects: Vec<CustomerProjectDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EstimateAreaResponseDto {
    pub estimate: MaterialEstimatorResultDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialTintSearchResponseDto {
    pub matches: Vec<SerialLotTintHistoryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPickupsResponseDto {
    pub pending_pickups: Vec<VariantPendingCustomerPickupDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum QuotationsQueryResponseDto {
    ById { quotation: Option<QuotationDto> },
    List { quotations: Vec<QuotationDto> },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotationResponseDto {
    pub quotation: QuotationDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemainingDeliveriesResponseDto {
    pub remaining_lines: Vec<OrderLineRemainingDeliveryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum DeliveriesQueryResponseDto {
    ById { delivery: Option<DeliveryOrderDto> },
    List { deliveries: Vec<DeliveryOrderDto> },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryResponseDto {
    pub delivery: DeliveryOrderDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArInvoicesListResponseDto {
    pub invoices: Vec<ArInvoiceDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArPaymentsListResponseDto {
    pub payments: Vec<ArPaymentDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArPaymentResponseDto {
    pub payment: ArPaymentDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArPaymentReversalResponseDto {
    pub reversal: ArPaymentDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArStatementsListResponseDto {
    pub statements: Vec<ArBillingStatementDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArStatementResponseDto {
    pub statement: ArBillingStatementDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArAgingResponseDto {
    pub aging: ArAgingReportDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum SalesReturnsQueryResponseDto {
    ById {
        #[serde(rename = "salesReturn")]
        sales_return: serde_json::Value,
    },
    List {
        #[serde(rename = "salesReturns")]
        sales_returns: Vec<serde_json::Value>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesReturnResponseDto {
    pub sales_return: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesReturnReversalResponseDto {
    pub reversal: serde_json::Value,
}
