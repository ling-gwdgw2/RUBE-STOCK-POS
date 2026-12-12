//! Catalog, Categories, Suppliers, Variants & Modifiers Repository (`catalog_modifiers.rs`).
//!
//! Mirrors `packages/core-engine/src/runtime/domains/catalog-modifiers-domain.ts` with
//! strict ledger-conserving soft-delete write-offs and zero floating-point math.

use super::{bool_to_sqlite, enum_to_string, new_prefixed_id, parse_enum_str, CoreEngine};
use crate::domains::costing_mac::compute_new_mac;
use crate::repositories::types::{
    CatalogVariantDetailDto, CategoryDto, ModifierGroupWithItemsDto, OutletDto, SupplierDto,
    UpsertCatalogVariantInput,
};
use rube_shared_contracts::fixed_point::{
    assert_non_negative_i64, BasisPoints, MilliUnit, Satang,
};
use rube_shared_contracts::ipc_commands::{
    ComponentRole, GuestMenuBadgeId, ItemVariantDto, ModifierDto, ModifierMode,
};
use rube_shared_contracts::qr_ordering::sanitize_guest_text;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCategoryInput {
    pub id: Option<String>,
    pub name: String,
    pub display_color: Option<String>,
    pub kitchen_station: Option<String>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertSupplierInput {
    pub id: Option<String>,
    pub code: String,
    pub name: String,
    pub tax_id: Option<String>,
    #[serde(alias = "contactPhone")]
    pub phone: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertModifierGroupInput {
    pub id: Option<String>,
    pub name: String,
    pub selection_type: String, // "SINGLE" | "MULTIPLE"
    pub min_selections: Option<i64>,
    pub max_selections: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertModifierItemInput {
    pub id: Option<String>,
    pub modifier_group_id: String,
    pub name: String,
    pub price_delta_satang: Satang,
    pub modifier_mode: ModifierMode,
    pub component_variant_id: Option<String>,
    pub quantity_delta_milli: Option<MilliUnit>,
    pub target_component_role: Option<ComponentRole>,
    pub scale_basis_points: Option<BasisPoints>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteCatalogVariantResult {
    pub variant_id: String,
    pub mode: String, // "HARD_DELETED" | "ARCHIVED_SAFE"
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EditorialMetaEntry {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub badges: Option<Vec<GuestMenuBadgeId>>,
}

fn normalize_badges(badges: &[GuestMenuBadgeId]) -> Vec<GuestMenuBadgeId> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for &b in badges {
        if seen.insert(b) && out.len() < 4 {
            out.push(b);
        }
    }
    out
}

impl CoreEngine {
    pub(crate) fn read_deleted_variant_id_set(
        &self,
        db: &Connection,
    ) -> Result<HashSet<String>, String> {
        let raw: Option<String> = db
            .query_row(
                "SELECT value FROM store_config WHERE key = 'deleted_catalog_variant_ids'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(json) = raw else {
            return Ok(HashSet::new());
        };
        if json.trim().is_empty() {
            return Ok(HashSet::new());
        }
        let ids: Vec<String> = serde_json::from_str(&json).map_err(|e| {
            format!("Corrupted store_config JSON for key 'deleted_catalog_variant_ids': {e}")
        })?;
        Ok(ids.into_iter().collect())
    }

    pub(crate) fn read_explicit_modifier_item_set_on_db(
        &self,
        db: &Connection,
    ) -> Result<HashSet<String>, String> {
        let raw: Option<String> = db
            .query_row(
                "SELECT value FROM store_config WHERE key = 'explicit_modifier_binding_item_ids'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(json) = raw else {
            return Ok(HashSet::new());
        };
        if json.trim().is_empty() {
            return Ok(HashSet::new());
        }
        let ids: Vec<String> = serde_json::from_str(&json).map_err(|e| {
            format!(
                "Corrupted store_config JSON for key 'explicit_modifier_binding_item_ids': {e}"
            )
        })?;
        Ok(ids.into_iter().collect())
    }

    fn write_explicit_modifier_item_set_on_db(
        &self,
        db: &Connection,
        set: &HashSet<String>,
        actor_user_id: &str,
    ) -> Result<(), String> {
        let mut sorted: Vec<&String> = set.iter().collect();
        sorted.sort();
        let json = serde_json::to_string(&sorted).map_err(|e| e.to_string())?;
        db.execute(
            "INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
             VALUES ('explicit_modifier_binding_item_ids', ?1, 0, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             ON CONFLICT(key) DO UPDATE SET
               value = excluded.value,
               updated_by = excluded.updated_by,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            params![json, actor_user_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub(crate) fn read_item_modifier_bindings_map_on_db(
        &self,
        db: &Connection,
    ) -> Result<HashMap<String, Vec<String>>, String> {
        let mut stmt = db
            .prepare(
                "SELECT item_id, modifier_group_id
                 FROM item_modifier_groups
                 ORDER BY item_id ASC, sort_order ASC, modifier_group_id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        for row in rows {
            let (item_id, gid) = row.map_err(|e| e.to_string())?;
            if !item_id.is_empty() && !gid.is_empty() {
                map.entry(item_id).or_default().push(gid);
            }
        }
        Ok(map)
    }

    pub(crate) fn resolve_item_modifier_group_ids_on_db(
        &self,
        db: &Connection,
        item_id: &str,
        bindings_map: Option<&HashMap<String, Vec<String>>>,
        explicit_set: Option<&HashSet<String>>,
    ) -> Result<Option<Vec<String>>, String> {
        if let (Some(map), Some(exp)) = (bindings_map, explicit_set) {
            if let Some(list) = map.get(item_id) {
                return Ok(Some(list.clone()));
            }
            if exp.contains(item_id) {
                return Ok(Some(Vec::new()));
            }
            return Ok(None);
        }

        let mut stmt = db
            .prepare(
                "SELECT modifier_group_id
                 FROM item_modifier_groups
                 WHERE item_id = ?1
                 ORDER BY sort_order ASC, modifier_group_id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![item_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for row in rows {
            list.push(row.map_err(|e| e.to_string())?);
        }
        if !list.is_empty() {
            return Ok(Some(list));
        }
        let own_exp;
        let exp_ref = if let Some(e) = explicit_set {
            e
        } else {
            own_exp = self.read_explicit_modifier_item_set_on_db(db)?;
            &own_exp
        };
        Ok(if exp_ref.contains(item_id) {
            Some(Vec::new())
        } else {
            None
        })
    }

    pub(crate) fn read_item_editorial_meta_map_on_db(
        &self,
        db: &Connection,
    ) -> Result<BTreeMap<String, EditorialMetaEntry>, String> {
        let raw: Option<String> = db
            .query_row(
                "SELECT value FROM store_config WHERE key = 'guest_item_editorial_meta'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(json) = raw else {
            return Ok(BTreeMap::new());
        };
        if json.trim().is_empty() {
            return Ok(BTreeMap::new());
        }
        serde_json::from_str::<BTreeMap<String, EditorialMetaEntry>>(&json).map_err(|e| {
            format!("Corrupted store_config JSON for key 'guest_item_editorial_meta': {e}")
        })
    }

    fn write_item_editorial_meta_map_on_db(
        &self,
        db: &Connection,
        meta_map: &BTreeMap<String, EditorialMetaEntry>,
        actor_user_id: &str,
    ) -> Result<(), String> {
        let json = serde_json::to_string(meta_map).map_err(|e| e.to_string())?;
        db.execute(
            "INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
             VALUES ('guest_item_editorial_meta', ?1, 0, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             ON CONFLICT(key) DO UPDATE SET
               value = excluded.value,
               updated_by = excluded.updated_by,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            params![json, actor_user_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_inventory_catalog(&self, outlet_id: &str) -> Result<Vec<ItemVariantDto>, String> {
        self.pool
            .execute_read(|db| self.list_inventory_catalog_on_db(db, outlet_id))
    }

    pub(crate) fn list_inventory_catalog_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
    ) -> Result<Vec<ItemVariantDto>, String> {
        let deleted_ids = self.read_deleted_variant_id_set(db)?;
        let mut stmt = db
            .prepare(
                "SELECT
                   v.id,
                   v.item_id,
                   i.name,
                   v.variant_name,
                   v.sku,
                   v.barcode,
                   i.unit_name,
                   v.price_satang,
                   COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht),
                   COALESCE(il.in_stock_milli, 0),
                   i.is_composite,
                   i.use_production,
                   i.is_weighted_scale,
                   COALESCE(i.track_stock, 1)
                 FROM item_variants v
                 JOIN items i ON i.id = v.item_id
                 LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1
                 ORDER BY v.id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![outlet_id], |r| {
                Ok(ItemVariantDto {
                    id: r.get(0)?,
                    item_id: r.get(1)?,
                    item_name: r.get(2)?,
                    variant_name: r.get(3)?,
                    sku: r.get(4)?,
                    barcode: r.get(5)?,
                    unit_name: r.get(6)?,
                    price_satang: r.get(7)?,
                    average_cost_micro_baht: r.get(8)?,
                    in_stock_milli: r.get(9)?,
                    is_composite: r.get::<_, i64>(10)? == 1,
                    use_production: r.get::<_, i64>(11)? == 1,
                    is_weighted_scale: r.get::<_, i64>(12)? == 1,
                    track_stock: Some(r.get::<_, i64>(13)? == 1),
                    modifier_group_ids: None,
                    menu_description: None,
                    menu_badges: None,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            let item = row.map_err(|e| e.to_string())?;
            if !deleted_ids.contains(&item.id) {
                out.push(item);
            }
        }
        Ok(out)
    }

    pub fn list_modifiers(&self) -> Result<Vec<ModifierDto>, String> {
        self.pool.execute_read(|db| self.list_modifiers_on_db(db))
    }

    pub(crate) fn list_modifiers_on_db(&self, db: &Connection) -> Result<Vec<ModifierDto>, String> {
        let mut stmt = db
            .prepare(
                "SELECT
                   id, modifier_group_id, name, price_delta_satang, modifier_mode,
                   component_variant_id, quantity_delta_milli, target_component_role, scale_basis_points
                 FROM modifiers
                 ORDER BY sort_order, id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let mode_str: String = r.get(4)?;
                let modifier_mode =
                    parse_enum_str(&mode_str).unwrap_or(ModifierMode::FixedQtyDelta);
                let role_opt: Option<String> = r.get(7)?;
                let target_component_role =
                    role_opt.and_then(|s| parse_enum_str::<ComponentRole>(&s));
                Ok(ModifierDto {
                    id: r.get(0)?,
                    modifier_group_id: r.get(1)?,
                    name: r.get(2)?,
                    price_delta_satang: r.get(3)?,
                    modifier_mode,
                    component_variant_id: r.get(5)?,
                    quantity_delta_milli: r.get(6)?,
                    target_component_role,
                    scale_basis_points: r.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn list_outlets(&self) -> Result<Vec<OutletDto>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, code, name, tax_id, branch_code, rd_pos_reg_no, is_warehouse, active
                     FROM outlets ORDER BY is_warehouse DESC, id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    let branch_opt: Option<String> = r.get(4)?;
                    Ok(OutletDto {
                        id: r.get(0)?,
                        code: r.get(1)?,
                        name: r.get(2)?,
                        tax_id: r.get(3)?,
                        branch_code: branch_opt.unwrap_or_else(|| "00000".to_string()),
                        rd_pos_reg_no: r.get(5)?,
                        is_warehouse: r.get::<_, i64>(6)? == 1,
                        active: r.get::<_, i64>(7)? == 1,
                    })
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
            Ok(out)
        })
    }

    pub fn list_categories(&self) -> Result<Vec<CategoryDto>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, name, display_color, kitchen_station, sort_order
                     FROM categories ORDER BY sort_order ASC, name ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    let color_opt: Option<String> = r.get(2)?;
                    let station_opt: Option<String> = r.get(3)?;
                    let sort_opt: Option<i64> = r.get(4)?;
                    Ok(CategoryDto {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        display_color: color_opt.unwrap_or_else(|| "#2563EB".to_string()),
                        kitchen_station: station_opt.unwrap_or_else(|| "NONE".to_string()),
                        sort_order: sort_opt.unwrap_or(0),
                    })
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
            Ok(out)
        })
    }

    pub fn upsert_category(&self, input: UpsertCategoryInput) -> Result<CategoryDto, String> {
        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| new_prefixed_id("CAT"));
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err("Category name is required".to_string());
        }
        let display_color = input
            .display_color
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("#2563EB")
            .to_string();
        let kitchen_station = input
            .kitchen_station
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("NONE")
            .to_string();
        let sort_order = input.sort_order.unwrap_or(10);

        self.pool.execute_write_immediate(|db| {
            db.execute(
                "INSERT INTO categories (id, name, display_color, kitchen_station, sort_order)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET
                   name = excluded.name,
                   display_color = excluded.display_color,
                   kitchen_station = excluded.kitchen_station,
                   sort_order = excluded.sort_order",
                params![id, name, display_color, kitchen_station, sort_order],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })?;

        Ok(CategoryDto {
            id,
            name,
            display_color,
            kitchen_station,
            sort_order,
        })
    }

    pub fn delete_category(&self, category_id: &str) -> Result<String, String> {
        let target_id = category_id.trim().to_string();
        if target_id.is_empty() {
            return Err("Category id is required".to_string());
        }

        self.pool.execute_write_immediate(|db| {
            let deleted_ids = self.read_deleted_variant_id_set(db)?;
            let mut stmt = db
                .prepare("SELECT v.id FROM item_variants v JOIN items i ON i.id = v.item_id WHERE i.category_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![target_id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut active_using_count = 0usize;
            for row in rows {
                let vid = row.map_err(|e| e.to_string())?;
                if !deleted_ids.contains(&vid) {
                    active_using_count += 1;
                }
            }
            if active_using_count > 0 {
                return Err(format!(
                    "HTTP 409 ไม่สามารถลบหมวดหมู่นี้ได้ เนื่องจากยังมีสินค้าใช้งานอยู่ {active_using_count} รายการ กรุณาย้ายหรือลบสินค้าก่อน"
                ));
            }
            db.execute(
                "UPDATE items SET category_id = NULL WHERE category_id = ?1",
                params![target_id],
            )
            .map_err(|e| e.to_string())?;
            db.execute("DELETE FROM categories WHERE id = ?1", params![target_id])
                .map_err(|e| e.to_string())?;
            Ok(())
        })?;

        Ok(target_id)
    }

    pub fn list_suppliers(&self) -> Result<Vec<SupplierDto>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare("SELECT id, code, name, tax_id, phone, active FROM suppliers ORDER BY code ASC")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(SupplierDto {
                        id: r.get(0)?,
                        code: r.get(1)?,
                        name: r.get(2)?,
                        tax_id: r.get(3)?,
                        phone: r.get(4)?,
                        active: r.get::<_, i64>(5)? == 1,
                    })
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
            Ok(out)
        })
    }

    pub fn upsert_supplier(&self, input: UpsertSupplierInput) -> Result<SupplierDto, String> {
        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| new_prefixed_id("SUP"));
        let code = input.code.trim().to_ascii_uppercase();
        let name = input.name.trim().to_string();
        if code.is_empty() || name.is_empty() {
            return Err("Supplier code and name are required".to_string());
        }
        let tax_id = input
            .tax_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let phone = input
            .phone
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);

        self.pool.execute_write_immediate(|db| {
            db.execute(
                "INSERT INTO suppliers (id, code, name, tax_id, phone, active)
                 VALUES (?1, ?2, ?3, ?4, ?5, 1)
                 ON CONFLICT(id) DO UPDATE SET
                   code = excluded.code,
                   name = excluded.name,
                   tax_id = excluded.tax_id,
                   phone = excluded.phone",
                params![id, code, name, tax_id, phone],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })?;

        Ok(SupplierDto {
            id,
            code,
            name,
            tax_id,
            phone,
            active: true,
        })
    }

    pub fn list_catalog_variants_detailed(
        &self,
        outlet_id: &str,
    ) -> Result<Vec<CatalogVariantDetailDto>, String> {
        self.pool
            .execute_read(|db| self.list_catalog_variants_detailed_on_db(db, outlet_id))
    }

    pub(crate) fn list_catalog_variants_detailed_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
    ) -> Result<Vec<CatalogVariantDetailDto>, String> {
        let deleted_ids = self.read_deleted_variant_id_set(db)?;
        let bindings_map = self.read_item_modifier_bindings_map_on_db(db)?;
        let explicit_set = self.read_explicit_modifier_item_set_on_db(db)?;
        let editorial_map = self.read_item_editorial_meta_map_on_db(db)?;

        let mut stmt = db
            .prepare(
                "SELECT
                   v.id,
                   v.item_id,
                   i.name,
                   v.variant_name,
                   v.sku,
                   v.barcode,
                   i.unit_name,
                   v.price_satang,
                   v.default_purchase_cost_micro_baht,
                   COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht),
                   COALESCE(il.in_stock_milli, 0),
                   COALESCE(il.optimal_stock_milli, 200000),
                   COALESCE(il.low_stock_threshold_milli, 10000),
                   i.is_composite,
                   i.use_production,
                   i.is_weighted_scale,
                   COALESCE(i.track_stock, 1),
                   i.category_id,
                   COALESCE(c.name, 'ทั่วไป'),
                   COALESCE(c.display_color, '#64748B'),
                   COALESCE(c.kitchen_station, 'NONE'),
                   v.active
                 FROM item_variants v
                 JOIN items i ON i.id = v.item_id
                 LEFT JOIN categories c ON c.id = i.category_id
                 LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1
                 ORDER BY COALESCE(c.sort_order, 99) ASC, i.name ASC, v.id ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![outlet_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, i64>(8)?,
                    r.get::<_, i64>(9)?,
                    r.get::<_, i64>(10)?,
                    r.get::<_, i64>(11)?,
                    r.get::<_, i64>(12)?,
                    r.get::<_, i64>(13)? == 1,
                    r.get::<_, i64>(14)? == 1,
                    r.get::<_, i64>(15)? == 1,
                    r.get::<_, i64>(16)? == 1,
                    r.get::<_, Option<String>>(17)?,
                    r.get::<_, String>(18)?,
                    r.get::<_, String>(19)?,
                    r.get::<_, String>(20)?,
                    r.get::<_, i64>(21)? == 1,
                ))
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for row in rows {
            let (
                variant_id,
                item_id,
                item_name,
                variant_name,
                sku,
                barcode,
                unit_name,
                price_satang,
                default_purchase_cost_micro_baht,
                average_cost_micro_baht,
                in_stock_milli,
                optimal_stock_milli,
                low_stock_threshold_milli,
                is_composite,
                use_production,
                is_weighted_scale,
                track_stock,
                category_id,
                category_name,
                category_color,
                kitchen_station,
                active,
            ) = row.map_err(|e| e.to_string())?;

            if deleted_ids.contains(&variant_id) {
                continue;
            }

            let modifier_group_ids = self.resolve_item_modifier_group_ids_on_db(
                db,
                &item_id,
                Some(&bindings_map),
                Some(&explicit_set),
            )?;
            let meta = editorial_map.get(&variant_id);
            let menu_description = meta
                .and_then(|m| m.description.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let menu_badges = meta
                .and_then(|m| m.badges.as_ref())
                .map(|b| normalize_badges(b))
                .filter(|b| !b.is_empty());

            out.push(CatalogVariantDetailDto {
                base: ItemVariantDto {
                    id: variant_id,
                    item_id,
                    item_name,
                    variant_name,
                    sku,
                    barcode,
                    unit_name,
                    price_satang,
                    average_cost_micro_baht,
                    in_stock_milli,
                    is_composite,
                    use_production,
                    is_weighted_scale,
                    track_stock: Some(track_stock),
                    modifier_group_ids,
                    menu_description,
                    menu_badges,
                },
                default_purchase_cost_micro_baht,
                optimal_stock_milli,
                low_stock_threshold_milli,
                category_id,
                category_name,
                category_color,
                kitchen_station,
                active,
            });
        }
        Ok(out)
    }

    pub fn upsert_catalog_variant(
        &self,
        input: UpsertCatalogVariantInput,
    ) -> Result<CatalogVariantDetailDto, String> {
        self.pool
            .execute_write_immediate(|db| self.upsert_catalog_variant_on_db(db, input))
    }

    pub(crate) fn upsert_catalog_variant_on_db(
        &self,
        db: &Connection,
        input: UpsertCatalogVariantInput,
    ) -> Result<CatalogVariantDetailDto, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("OUTLET-HQ")
            .to_string();
        let variant_id = input
            .variant_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| new_prefixed_id("VAR"));
        let default_item_id = input
            .item_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("ITM-{}", variant_id.strip_prefix("VAR-").unwrap_or(&variant_id)));
        let default_variant_label = match self.get_fiscal_config_on_db(db) {
            Ok(cfg) if cfg.country_code == rube_shared_contracts::currency::CountryCode::La => {
                "ປົກກະຕິ"
            }
            _ => "ปกติ",
        };
        let item_name = input.item_name.trim().to_string();
        let variant_name = input
            .variant_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_variant_label)
            .to_string();
        let sku = input.sku.trim().to_string();
        let barcode = input
            .barcode
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let unit_name = {
            let u = input.unit_name.trim();
            if u.is_empty() { "ชิ้น".to_string() } else { u.to_string() }
        };

        if item_name.is_empty() || sku.is_empty() {
            return Err("itemName and sku are required".to_string());
        }
        if input.price_satang < 0 || input.default_purchase_cost_micro_baht < 0 {
            return Err("priceSatang and defaultPurchaseCostMicroBaht must be >= 0".to_string());
        }

        let actor = input
            .performed_by_user_id
            .as_deref()
            .unwrap_or("USR-OWNER-01")
            .to_string();

        let existing_variant_item: Option<(String, i64)> = db
            .query_row(
                "SELECT v.item_id, COALESCE(i.track_stock, 1)
                 FROM item_variants v
                 JOIN items i ON i.id = v.item_id
                 WHERE v.id = ?1",
                params![variant_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some(ref bc) = barcode {
            let conflict: Option<(String, String)> = db
                .query_row(
                    "SELECT p.uom_name, v.sku
                     FROM variant_uom_packs p
                     JOIN item_variants v ON v.id = p.variant_id
                     WHERE UPPER(TRIM(p.barcode)) = UPPER(?1) AND p.active = 1
                     LIMIT 1",
                    params![bc],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some((uom_name, c_sku)) = conflict {
                return Err(format!(
                    "HTTP 409 Barcode '{bc}' is already assigned to UOM pack '{uom_name}' on SKU {c_sku}"
                ));
            }
        }

        let (resolved_item_id, existing_track_stock_int) = match existing_variant_item {
            Some((iid, ts)) => (iid, ts),
            None => (default_item_id, 1),
        };
        let track_stock_int = match input.track_stock {
            Some(flag) => bool_to_sqlite(flag),
            None => existing_track_stock_int,
        };
        let active_int = if input.active == Some(false) { 0i64 } else { 1i64 };
        let category_id = input.category_id.as_deref().unwrap_or("CAT-RETAIL");

        db.execute(
            "INSERT INTO items (
               id, name, category_id, unit_name, track_stock, is_composite, use_production, is_weighted_scale, active
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               category_id = excluded.category_id,
               unit_name = excluded.unit_name,
               track_stock = excluded.track_stock,
               is_composite = excluded.is_composite,
               use_production = excluded.use_production,
               is_weighted_scale = excluded.is_weighted_scale,
               active = excluded.active",
            params![
                resolved_item_id,
                item_name,
                category_id,
                unit_name,
                track_stock_int,
                bool_to_sqlite(input.is_composite == Some(true)),
                bool_to_sqlite(input.use_production == Some(true)),
                bool_to_sqlite(input.is_weighted_scale == Some(true)),
                active_int
            ],
        )
        .map_err(|e| e.to_string())?;

            db.execute(
                "INSERT INTO item_variants (
                   id, item_id, variant_name, sku, barcode, price_satang, default_purchase_cost_micro_baht, active
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(id) DO UPDATE SET
                   variant_name = excluded.variant_name,
                   sku = excluded.sku,
                   barcode = excluded.barcode,
                   price_satang = excluded.price_satang,
                   default_purchase_cost_micro_baht = excluded.default_purchase_cost_micro_baht,
                   active = excluded.active",
                params![
                    variant_id,
                    resolved_item_id,
                    variant_name,
                    sku,
                    barcode,
                    input.price_satang,
                    input.default_purchase_cost_micro_baht,
                    active_int
                ],
            )
            .map_err(|e| e.to_string())?;

            let existing_inv: Option<(i64, i64)> = db
                .query_row(
                    "SELECT in_stock_milli, average_cost_micro_baht FROM inventory_levels WHERE outlet_id = ?1 AND variant_id = ?2",
                    params![outlet_id, variant_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;

            let low_stock_milli = input.low_stock_threshold_milli.unwrap_or(10_000);
            let optimal_stock_milli = input.optimal_stock_milli.unwrap_or(200_000);
            let receive_delta = if let Some(d) = input.receive_stock_delta_milli {
                assert_non_negative_i64(d, "receiveStockDeltaMilli").map_err(|e| e.to_string())?
            } else {
                0
            };
            let receive_unit_cost = if let Some(c) = input.receive_stock_unit_cost_micro_baht {
                assert_non_negative_i64(c, "receiveStockUnitCostMicroBaht")
                    .map_err(|e| e.to_string())?
            } else {
                input.default_purchase_cost_micro_baht
            };

            if let Some((stock_before, mac_before)) = existing_inv {
                if receive_delta > 0 {
                    let stock_after = stock_before + receive_delta;
                    let mac_after = compute_new_mac(
                        stock_before,
                        mac_before,
                        receive_delta,
                        receive_unit_cost,
                    )
                    .map_err(|e| e.to_string())?;
                    db.execute(
                        "UPDATE inventory_levels
                         SET in_stock_milli = ?1, average_cost_micro_baht = ?2,
                             low_stock_threshold_milli = ?3, optimal_stock_milli = ?4,
                             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                         WHERE outlet_id = ?5 AND variant_id = ?6",
                        params![
                            stock_after,
                            mac_after,
                            low_stock_milli,
                            optimal_stock_milli,
                            outlet_id,
                            variant_id
                        ],
                    )
                    .map_err(|e| e.to_string())?;

                    db.execute(
                        "INSERT INTO inventory_transactions (
                           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                           reference_type, reference_id, performed_by
                         ) VALUES (?1, ?2, ?3, 'PO_RECEIVE', ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                        params![
                            new_prefixed_id(&format!("TX-RCV-{variant_id}")),
                            outlet_id,
                            variant_id,
                            receive_delta,
                            stock_before,
                            stock_after,
                            receive_unit_cost,
                            input
                                .receive_stock_reference_type
                                .as_deref()
                                .unwrap_or("STAFF_MOBILE_DRAFT"),
                            input
                                .receive_stock_reference_id
                                .as_deref()
                                .unwrap_or(&variant_id),
                            actor
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                } else if stock_before <= 0 {
                    db.execute(
                        "UPDATE inventory_levels
                         SET low_stock_threshold_milli = ?1, optimal_stock_milli = ?2,
                             average_cost_micro_baht = ?3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                         WHERE outlet_id = ?4 AND variant_id = ?5",
                        params![
                            low_stock_milli,
                            optimal_stock_milli,
                            input.default_purchase_cost_micro_baht,
                            outlet_id,
                            variant_id
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                } else {
                    db.execute(
                        "UPDATE inventory_levels
                         SET low_stock_threshold_milli = ?1, optimal_stock_milli = ?2,
                             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                         WHERE outlet_id = ?3 AND variant_id = ?4",
                        params![low_stock_milli, optimal_stock_milli, outlet_id, variant_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
            } else {
                let init_stock = if receive_delta > 0 {
                    receive_delta
                } else {
                    input.initial_stock_milli.unwrap_or(0).max(0)
                };
                let init_mac = if receive_delta > 0 {
                    receive_unit_cost
                } else {
                    input.default_purchase_cost_micro_baht
                };
                db.execute(
                    "INSERT INTO inventory_levels (
                       id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht,
                       optimal_stock_milli, low_stock_threshold_milli
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        format!("INV-{outlet_id}-{variant_id}"),
                        outlet_id,
                        variant_id,
                        init_stock,
                        init_mac,
                        optimal_stock_milli,
                        low_stock_milli
                    ],
                )
                .map_err(|e| e.to_string())?;

                if init_stock > 0 {
                    db.execute(
                        "INSERT INTO inventory_transactions (
                           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                           reference_type, reference_id, performed_by
                         ) VALUES (?1, ?2, ?3, 'PO_RECEIVE', ?4, 0, ?5, ?6, ?7, ?8, ?9)",
                        params![
                            new_prefixed_id(&format!("TX-OPEN-{variant_id}")),
                            outlet_id,
                            variant_id,
                            init_stock,
                            init_stock,
                            init_mac,
                            if receive_delta > 0 {
                                input
                                    .receive_stock_reference_type
                                    .as_deref()
                                    .unwrap_or("STAFF_MOBILE_DRAFT")
                            } else {
                                "CATALOG_OPENING_STOCK"
                            },
                            if receive_delta > 0 {
                                input
                                    .receive_stock_reference_id
                                    .as_deref()
                                    .unwrap_or(&variant_id)
                            } else {
                                &variant_id
                            },
                            actor
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }

            if let Some(ref requested_gids) = input.modifier_group_ids {
                let mut valid_stmt = db
                    .prepare("SELECT id FROM modifier_groups")
                    .map_err(|e| e.to_string())?;
                let valid_rows = valid_stmt
                    .query_map([], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                let mut valid_set = HashSet::new();
                for r in valid_rows {
                    valid_set.insert(r.map_err(|e| e.to_string())?);
                }

                let mut deduped = Vec::new();
                let mut seen = HashSet::new();
                for gid in requested_gids {
                    let g = gid.trim().to_string();
                    if !g.is_empty() && valid_set.contains(&g) && seen.insert(g.clone()) {
                        deduped.push(g);
                    }
                }
                db.execute(
                    "DELETE FROM item_modifier_groups WHERE item_id = ?1",
                    params![resolved_item_id],
                )
                .map_err(|e| e.to_string())?;
                for (idx, gid) in deduped.iter().enumerate() {
                    db.execute(
                        "INSERT INTO item_modifier_groups (item_id, modifier_group_id, sort_order) VALUES (?1, ?2, ?3)",
                        params![resolved_item_id, gid, idx as i64],
                    )
                    .map_err(|e| e.to_string())?;
                }
                let mut explicit_set = self.read_explicit_modifier_item_set_on_db(db)?;
                explicit_set.insert(resolved_item_id.clone());
                self.write_explicit_modifier_item_set_on_db(db, &explicit_set, &actor)?;
            }

            if input.menu_description.is_some() || input.menu_badges.is_some() {
                let mut meta_map = self.read_item_editorial_meta_map_on_db(db)?;
                let prev = meta_map.get(&variant_id).cloned().unwrap_or_default();
                let next_desc = if let Some(ref raw_d) = input.menu_description {
                    sanitize_guest_text(raw_d, 160)
                } else {
                    prev.description.unwrap_or_default()
                };
                let next_badges = if let Some(ref raw_b) = input.menu_badges {
                    normalize_badges(raw_b)
                } else {
                    prev.badges.unwrap_or_default()
                };
                if next_desc.is_empty() && next_badges.is_empty() {
                    meta_map.remove(&variant_id);
                } else {
                    meta_map.insert(
                        variant_id.clone(),
                        EditorialMetaEntry {
                            description: if next_desc.is_empty() {
                                None
                            } else {
                                Some(next_desc)
                            },
                            badges: if next_badges.is_empty() {
                                None
                            } else {
                                Some(next_badges)
                            },
                        },
                    );
                }
                self.write_item_editorial_meta_map_on_db(db, &meta_map, &actor)?;
            }

            if active_int == 1 {
                let mut deleted_set = self.read_deleted_variant_id_set(db)?;
                if deleted_set.remove(&variant_id) {
                    let list: Vec<String> = deleted_set.into_iter().collect();
                    let json = serde_json::to_string(&list).map_err(|e| e.to_string())?;
                    db.execute(
                        "INSERT INTO store_config (key, value, is_protected, updated_by)
                         VALUES ('deleted_catalog_variant_ids', ?1, 0, ?2)
                         ON CONFLICT(key) DO UPDATE SET
                           value = excluded.value,
                           updated_by = excluded.updated_by,
                           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                        params![json, actor],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        self.list_catalog_variants_detailed_on_db(db, &outlet_id)?
            .into_iter()
            .find(|v| v.base.id == variant_id)
            .ok_or_else(|| format!("Failed to reload catalog variant {variant_id}"))
    }

    pub fn delete_catalog_variant(
        &self,
        variant_id: &str,
        performed_by_user_id: &str,
    ) -> Result<DeleteCatalogVariantResult, String> {
        let target_id = variant_id.trim().to_string();
        if target_id.is_empty() {
            return Err("variantId is required".to_string());
        }
        let actor = if performed_by_user_id.trim().is_empty() {
            "USR-OWNER-01"
        } else {
            performed_by_user_id.trim()
        };

        let mode = self.pool.execute_write_immediate(|db| {
            let existing: Option<(String, String)> = db
                .query_row(
                    "SELECT item_id, sku FROM item_variants WHERE id = ?1",
                    params![target_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((item_id, existing_sku)) = existing else {
                return Err(format!("HTTP 404 ไม่พบสินค้าที่ต้องการลบ ({target_id})"));
            };

            let in_transit: i64 = db
                .query_row(
                    "SELECT COUNT(*)
                     FROM transfer_orders tr
                     JOIN transfer_order_items toi ON toi.transfer_order_id = tr.id
                     WHERE toi.variant_id = ?1 AND tr.status IN ('PENDING', 'IN_TRANSIT')",
                    params![target_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if in_transit > 0 {
                return Err(
                    "HTTP 409 ไม่สามารถลบสินค้าที่มีใบโอนสาขากำลังรอรับเข้า (IN_TRANSIT)".to_string(),
                );
            }

            db.execute(
                "DELETE FROM item_components WHERE composite_variant_id = ?1 OR component_variant_id = ?1",
                params![target_id],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "UPDATE modifiers SET component_variant_id = NULL WHERE component_variant_id = ?1",
                params![target_id],
            )
            .map_err(|e| e.to_string())?;

            let ref_queries = [
                "SELECT COUNT(*) FROM inventory_transactions WHERE variant_id = ?1",
                "SELECT COUNT(*) FROM sales_order_items WHERE variant_id = ?1",
                "SELECT COUNT(*) FROM purchase_order_items WHERE variant_id = ?1",
                "SELECT COUNT(*) FROM transfer_order_items WHERE variant_id = ?1",
                "SELECT COUNT(*) FROM inventory_count_items WHERE variant_id = ?1",
                "SELECT COUNT(*) FROM stock_adjustment_items WHERE variant_id = ?1",
                "SELECT COUNT(*) FROM quotation_items WHERE variant_id = ?1",
                "SELECT COUNT(*) FROM delivery_order_items WHERE variant_id = ?1",
                "SELECT COUNT(*) FROM sales_return_items WHERE variant_id = ?1",
            ];
            let mut total_refs = 0i64;
            for sql in ref_queries {
                let c: i64 = db
                    .query_row(sql, params![target_id], |r| r.get(0))
                    .map_err(|e| e.to_string())?;
                total_refs += c;
            }

            let mode_str = if total_refs == 0 {
                db.execute(
                    "DELETE FROM inventory_levels WHERE variant_id = ?1",
                    params![target_id],
                )
                .map_err(|e| e.to_string())?;
                db.execute(
                    "DELETE FROM item_variants WHERE id = ?1",
                    params![target_id],
                )
                .map_err(|e| e.to_string())?;
                let siblings: i64 = db
                    .query_row(
                        "SELECT COUNT(*) FROM item_variants WHERE item_id = ?1",
                        params![item_id],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if siblings == 0 {
                    db.execute(
                        "DELETE FROM item_modifier_groups WHERE item_id = ?1",
                        params![item_id],
                    )
                    .map_err(|e| e.to_string())?;
                    db.execute("DELETE FROM items WHERE id = ?1", params![item_id])
                        .map_err(|e| e.to_string())?;
                }
                "HARD_DELETED".to_string()
            } else {
                let levels: Vec<(String, i64, i64)> = {
                    let mut stmt = db
                        .prepare(
                            "SELECT outlet_id, in_stock_milli, average_cost_micro_baht
                             FROM inventory_levels WHERE variant_id = ?1",
                        )
                        .map_err(|e| e.to_string())?;
                    let rows = stmt
                        .query_map(params![target_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                        .map_err(|e| e.to_string())?;
                    let mut list = Vec::new();
                    for row in rows {
                        list.push(row.map_err(|e| e.to_string())?);
                    }
                    list
                };

                for (out_id, cur_stock, mac) in levels {
                    if cur_stock != 0 {
                        let delta = -cur_stock;
                        db.execute(
                            "INSERT INTO inventory_transactions (
                               id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                               stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                               reference_type, reference_id, performed_by
                             ) VALUES (?1, ?2, ?3, 'ADJUSTMENT', ?4, ?5, 0, ?6, 'CATALOG_DELETE_WRITEOFF', ?7, ?8)",
                            params![
                                new_prefixed_id(&format!("TX-DEL-{target_id}-{out_id}")),
                                out_id,
                                target_id,
                                delta,
                                cur_stock,
                                mac,
                                target_id,
                                actor
                            ],
                        )
                        .map_err(|e| e.to_string())?;

                        db.execute(
                            "UPDATE inventory_levels
                             SET in_stock_milli = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                             WHERE outlet_id = ?1 AND variant_id = ?2",
                            params![out_id, target_id],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }

                let archived_sku = new_prefixed_id(&format!("{existing_sku}__DEL"));
                db.execute(
                    "UPDATE item_variants SET active = 0, barcode = NULL, sku = ?1 WHERE id = ?2",
                    params![archived_sku, target_id],
                )
                .map_err(|e| e.to_string())?;

                let mut deleted_set = self.read_deleted_variant_id_set(db)?;
                deleted_set.insert(target_id.clone());
                let list: Vec<String> = deleted_set.iter().cloned().collect();
                let json = serde_json::to_string(&list).map_err(|e| e.to_string())?;
                db.execute(
                    "INSERT INTO store_config (key, value, is_protected, updated_by)
                     VALUES ('deleted_catalog_variant_ids', ?1, 0, ?2)
                     ON CONFLICT(key) DO UPDATE SET
                       value = excluded.value,
                       updated_by = excluded.updated_by,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                    params![json, actor],
                )
                .map_err(|e| e.to_string())?;

                let mut sib_stmt = db
                    .prepare("SELECT id FROM item_variants WHERE item_id = ?1 AND active = 1")
                    .map_err(|e| e.to_string())?;
                let sib_rows = sib_stmt
                    .query_map(params![item_id], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                let mut active_siblings = 0usize;
                for row in sib_rows {
                    let sid = row.map_err(|e| e.to_string())?;
                    if !deleted_set.contains(&sid) {
                        active_siblings += 1;
                    }
                }
                if active_siblings == 0 {
                    db.execute("UPDATE items SET active = 0 WHERE id = ?1", params![item_id])
                        .map_err(|e| e.to_string())?;
                }
                "ARCHIVED_SAFE".to_string()
            };

            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('CATALOG_VARIANT_DELETED', ?1, 'POS-TERM-01', ?2, ?3, ?4)",
                params![actor, target_id, existing_sku, mode_str],
            )
            .map_err(|e| e.to_string())?;

            Ok(mode_str)
        })?;

        Ok(DeleteCatalogVariantResult {
            variant_id: target_id,
            mode,
        })
    }

    pub fn list_modifier_groups_with_modifiers(
        &self,
    ) -> Result<Vec<ModifierGroupWithItemsDto>, String> {
        let all_mods = self.list_modifiers()?;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, name, selection_type, min_selections, max_selections
                     FROM modifier_groups ORDER BY id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                let (id, name, selection_type, min_selections, max_selections) =
                    row.map_err(|e| e.to_string())?;
                let modifiers = all_mods
                    .iter()
                    .filter(|m| m.modifier_group_id == id)
                    .cloned()
                    .collect();
                out.push(ModifierGroupWithItemsDto {
                    id,
                    name,
                    selection_type,
                    min_selections,
                    max_selections,
                    modifiers,
                });
            }
            Ok(out)
        })
    }

    pub fn upsert_modifier_group(
        &self,
        input: UpsertModifierGroupInput,
    ) -> Result<ModifierGroupWithItemsDto, String> {
        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| new_prefixed_id("GRP"));
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err("Modifier group name is required".to_string());
        }
        let sel_type = if input.selection_type.trim().eq_ignore_ascii_case("MULTIPLE") {
            "MULTIPLE"
        } else {
            "SINGLE"
        };
        let min_sel = input
            .min_selections
            .unwrap_or(if sel_type == "SINGLE" { 1 } else { 0 })
            .max(0);
        let max_sel = input
            .max_selections
            .unwrap_or(if sel_type == "SINGLE" { 1 } else { 5 })
            .max(min_sel)
            .max(1);

        self.pool.execute_write_immediate(|db| {
            db.execute(
                "INSERT INTO modifier_groups (id, name, selection_type, min_selections, max_selections)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET
                   name = excluded.name,
                   selection_type = excluded.selection_type,
                   min_selections = excluded.min_selections,
                   max_selections = excluded.max_selections",
                params![id, name, sel_type, min_sel, max_sel],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })?;

        self.list_modifier_groups_with_modifiers()?
            .into_iter()
            .find(|g| g.id == id)
            .ok_or_else(|| format!("Failed to reload modifier group {id}"))
    }

    pub fn delete_modifier_group(&self, group_id: &str) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            db.execute("DELETE FROM modifier_groups WHERE id = ?1", params![group_id])
                .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn upsert_modifier_item(&self, input: UpsertModifierItemInput) -> Result<ModifierDto, String> {
        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| new_prefixed_id("MOD"));
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err("Modifier name is required".to_string());
        }

        let comp_id = if input.modifier_mode == ModifierMode::FixedQtyDelta {
            input
                .component_variant_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
        } else {
            None
        };
        let qty_delta = if input.modifier_mode == ModifierMode::FixedQtyDelta {
            input.quantity_delta_milli.unwrap_or(0)
        } else {
            0
        };
        let target_role = if input.modifier_mode == ModifierMode::RoleScaleBps {
            Some(enum_to_string(
                &input.target_component_role.unwrap_or(ComponentRole::Sweetener),
            ))
        } else {
            None
        };
        let scale_bps = if input.modifier_mode == ModifierMode::RoleScaleBps {
            input.scale_basis_points.unwrap_or(0)
        } else {
            0
        };
        assert_non_negative_i64(input.price_delta_satang, "priceDeltaSatang")
            .map_err(|e| format!("HTTP 400 {e}"))?;
        let sort_order = input.sort_order.unwrap_or(10);
        let mode_str = enum_to_string(&input.modifier_mode);

        self.pool.execute_write_immediate(|db| {
            db.execute(
                "INSERT INTO modifiers (
                   id, modifier_group_id, name, price_delta_satang, modifier_mode,
                   component_variant_id, quantity_delta_milli, target_component_role, scale_basis_points, sort_order
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(id) DO UPDATE SET
                   modifier_group_id = excluded.modifier_group_id,
                   name = excluded.name,
                   price_delta_satang = excluded.price_delta_satang,
                   modifier_mode = excluded.modifier_mode,
                   component_variant_id = excluded.component_variant_id,
                   quantity_delta_milli = excluded.quantity_delta_milli,
                   target_component_role = excluded.target_component_role,
                   scale_basis_points = excluded.scale_basis_points,
                   sort_order = excluded.sort_order",
                params![
                    id,
                    input.modifier_group_id,
                    name,
                    input.price_delta_satang,
                    mode_str,
                    comp_id,
                    qty_delta,
                    target_role,
                    scale_bps,
                    sort_order
                ],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })?;

        self.list_modifiers()?
            .into_iter()
            .find(|m| m.id == id)
            .ok_or_else(|| format!("Failed to reload modifier {id}"))
    }

    pub fn delete_modifier_item(&self, modifier_id: &str) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            db.execute("DELETE FROM modifiers WHERE id = ?1", params![modifier_id])
                .map_err(|e| e.to_string())?;
            Ok(())
        })
    }
}
