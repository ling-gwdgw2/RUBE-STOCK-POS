//! Strongly typed HTTP DTOs for `/api/catalog/*`, BOM, Prep Production & `/api/kds/*` routes.

use crate::media_usb_reports::HydratedCatalogVariantDto;
use rube_core_engine::repositories::catalog_modifiers::DeleteCatalogVariantResult;
use rube_core_engine::repositories::types::{
    CategoryDto, KitchenOrderTicketDto, ModifierGroupWithItemsDto, SupplierDto,
};
use rube_shared_contracts::ipc_commands::{BomEdgeDto, ModifierDto};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveVariantImageResponseDto {
    pub ok: bool,
    pub variant_id: String,
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogVariantsListResponseDto {
    pub variants: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertVariantResponseDto {
    pub ok: bool,
    pub variant: HydratedCatalogVariantDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteVariantResponseDto {
    pub ok: bool,
    pub variant_id: String,
    pub mode: String,
    pub result: DeleteCatalogVariantResult,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoriesListResponseDto {
    pub categories: Vec<CategoryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCategoryResponseDto {
    pub ok: bool,
    pub category: CategoryDto,
    pub categories: Vec<CategoryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteCategoryResponseDto {
    pub ok: bool,
    pub deleted_category_id: String,
    pub categories: Vec<CategoryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SuppliersListResponseDto {
    pub suppliers: Vec<SupplierDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertSupplierResponseDto {
    pub ok: bool,
    pub supplier: SupplierDto,
    pub suppliers: Vec<SupplierDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModifierGroupsListResponseDto {
    pub modifier_groups: Vec<ModifierGroupWithItemsDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertModifierGroupResponseDto {
    pub ok: bool,
    pub group: ModifierGroupWithItemsDto,
    pub modifier_groups: Vec<ModifierGroupWithItemsDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModifierGroupsMutationResponseDto {
    pub ok: bool,
    pub modifier_groups: Vec<ModifierGroupWithItemsDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertModifierItemResponseDto {
    pub ok: bool,
    pub modifier: ModifierDto,
    pub modifier_groups: Vec<ModifierGroupWithItemsDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BomEdgesListResponseDto {
    pub bom_edges: Vec<BomEdgeDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BomEdgesMutationResponseDto {
    pub ok: bool,
    pub bom_edges: Vec<BomEdgeDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KdsTicketsListResponseDto {
    pub tickets: Vec<KitchenOrderTicketDto>,
}
