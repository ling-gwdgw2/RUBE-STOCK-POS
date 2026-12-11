/**
 * RUBE-STOCK-POS v3.1 SQLite Domain Repository: CatalogModifiersDomain
 * Extracted from sqlite-engine.ts (Stage R3).
 */

import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  assertNonNegativeSafeInt,
  computeNewMovingAverageCost,
  type BasisPoints,
  type MilliUnit,
  type Satang,
} from '../../../../shared-contracts/src/fixed-point.ts';
import { normalizeGuestMenuBadges, sanitizeGuestText } from '../../../../shared-contracts/src/qr-ordering.ts';
import {
  type ComponentRole,
  type GuestMenuBadgeId,
  type ItemVariantDto,
  type ModifierDto,
} from '../../../../shared-contracts/src/ipc-commands.ts';
import type { SqliteReadWritePoolEngine } from '../sqlite-engine.ts';
import {
  type CatalogVariantDetailDto,
  type CategoryDto,
  type ModifierGroupWithItemsDto,
  type OutletDto,
  type SupplierDto,
  type UpsertCatalogVariantInput,
} from './engine-types.ts';

export class CatalogModifiersDomain {
  private readonly host: SqliteReadWritePoolEngine;

  constructor(host: SqliteReadWritePoolEngine) {
    this.host = host;
  }

  public readDeletedVariantIdSet(db: DatabaseSync): Set<string> {
    const row = db
      .prepare(`SELECT value FROM store_config WHERE key = 'deleted_catalog_variant_ids'`)
      .get() as { value?: string } | undefined;
    if (!row?.value || !row.value.trim()) return new Set();
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value) as unknown;
    } catch (err) {
      throw new Error(
        `Corrupted store_config JSON for key 'deleted_catalog_variant_ids': ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (!Array.isArray(parsed)) {
      throw new Error(
        `Corrupted store_config JSON for key 'deleted_catalog_variant_ids': expected JSON array`
      );
    }
    return new Set(parsed.map((id) => String(id)));
  }

  public listInventoryCatalog(outletId: string = 'OUTLET-HQ'): ItemVariantDto[] {
    return this.host.executeRead((db) => {
      const deletedIds = this.readDeletedVariantIdSet(db);
      const rows = db
        .prepare(
          `SELECT
             v.id,
             v.item_id AS itemId,
             i.name AS itemName,
             v.variant_name AS variantName,
             v.sku,
             v.barcode,
             i.unit_name AS unitName,
             v.price_satang AS priceSatang,
             COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht) AS averageCostMicroBaht,
             COALESCE(il.in_stock_milli, 0) AS inStockMilli,
             i.is_composite AS isComposite,
             i.use_production AS useProduction,
             i.is_weighted_scale AS isWeightedScale
           FROM item_variants v
           JOIN items i ON i.id = v.item_id
           LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?
           ORDER BY v.id`
        )
        .all(outletId) as Array<Record<string, unknown>>;

      return rows
        .filter((r) => !deletedIds.has(String(r.id)))
        .map((r) => ({
          id: String(r.id),
          itemId: String(r.itemId),
          itemName: String(r.itemName),
          variantName: String(r.variantName),
          sku: String(r.sku),
          barcode: r.barcode === null ? null : String(r.barcode),
          unitName: String(r.unitName),
          priceSatang: Number(r.priceSatang),
          averageCostMicroBaht: Number(r.averageCostMicroBaht),
          inStockMilli: Number(r.inStockMilli),
          isComposite: Number(r.isComposite) === 1,
          useProduction: Number(r.useProduction) === 1,
          isWeightedScale: Number(r.isWeightedScale) === 1,
        }));
    });
  }

  public listModifiers(): ModifierDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT
             id,
             modifier_group_id AS modifierGroupId,
             name,
             price_delta_satang AS priceDeltaSatang,
             modifier_mode AS modifierMode,
             component_variant_id AS componentVariantId,
             quantity_delta_milli AS quantityDeltaMilli,
             target_component_role AS targetComponentRole,
             scale_basis_points AS scaleBasisPoints
           FROM modifiers
           ORDER BY sort_order, id`
        )
        .all() as Array<Record<string, unknown>>;

      return rows.map((r) => ({
        id: String(r.id),
        modifierGroupId: String(r.modifierGroupId),
        name: String(r.name),
        priceDeltaSatang: Number(r.priceDeltaSatang),
        modifierMode: String(r.modifierMode) as ModifierDto['modifierMode'],
        componentVariantId: r.componentVariantId === null ? null : String(r.componentVariantId),
        quantityDeltaMilli: Number(r.quantityDeltaMilli),
        targetComponentRole:
          r.targetComponentRole === null ? null : (String(r.targetComponentRole) as ComponentRole),
        scaleBasisPoints: Number(r.scaleBasisPoints),
      }));
    });
  }

  public listOutlets(): OutletDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT id, code, name, tax_id AS taxId, branch_code AS branchCode, rd_pos_reg_no AS rdPosRegNo, is_warehouse AS isWarehouse, active
           FROM outlets ORDER BY is_warehouse DESC, id ASC`
        )
        .all() as Array<Record<string, unknown>>;

      return rows.map((r) => ({
        id: String(r.id),
        code: String(r.code),
        name: String(r.name),
        taxId: r.taxId === null ? null : String(r.taxId),
        branchCode: String(r.branchCode ?? '00000'),
        rdPosRegNo: r.rdPosRegNo === null ? null : String(r.rdPosRegNo),
        isWarehouse: Number(r.isWarehouse) === 1,
        active: Number(r.active) === 1,
      }));
    });
  }

  public listCategories(): CategoryDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT id, name, display_color AS displayColor, kitchen_station AS kitchenStation, sort_order AS sortOrder
           FROM categories ORDER BY sort_order ASC, name ASC`
        )
        .all() as Array<Record<string, unknown>>;

      return rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        displayColor: String(r.displayColor ?? '#2563EB'),
        kitchenStation: String(r.kitchenStation ?? 'NONE'),
        sortOrder: Number(r.sortOrder ?? 0),
      }));
    });
  }

  public async upsertCategory(input: {
    id?: string | undefined;
    name: string;
    displayColor?: string | undefined;
    kitchenStation?: string | undefined;
    sortOrder?: number | undefined;
  }): Promise<CategoryDto> {
    const id = input.id?.trim() || `CAT-${randomUUID().slice(0, 6).toUpperCase()}`;
    const name = input.name.trim();
    if (!name) throw new Error('Category name is required');
    const displayColor = input.displayColor?.trim() || '#2563EB';
    const kitchenStation = input.kitchenStation?.trim() || 'NONE';
    const sortOrder = input.sortOrder ?? 10;

    await this.host.executeWriteImmediate((db) => {
      db.prepare(
        `INSERT INTO categories (id, name, display_color, kitchen_station, sort_order)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           display_color = excluded.display_color,
           kitchen_station = excluded.kitchen_station,
           sort_order = excluded.sort_order`
      ).run(id, name, displayColor, kitchenStation, sortOrder);
    });

    return { id, name, displayColor, kitchenStation, sortOrder };
  }

  public async deleteCategory(categoryId: string): Promise<{ deletedCategoryId: string }> {
    const targetId = categoryId.trim();
    if (!targetId) throw new Error('Category id is required');

    await this.host.executeWriteImmediate((db) => {
      const deletedIds = this.readDeletedVariantIdSet(db);
      const variantsInCat = db
        .prepare(
          `SELECT v.id FROM item_variants v JOIN items i ON i.id = v.item_id WHERE i.category_id = ?`
        )
        .all(targetId) as Array<{ id: string }>;

      const activeUsingCount = variantsInCat.filter((r) => !deletedIds.has(String(r.id))).length;
      if (activeUsingCount > 0) {
        throw new Error(
          `ไม่สามารถลบหมวดหมู่นี้ได้ เนื่องจากยังมีสินค้าใช้งานอยู่ ${activeUsingCount} รายการ กรุณาย้ายหรือลบสินค้าก่อน`
        );
      }

      // Detach any soft-deleted items referencing this category before deleting
      db.prepare(`UPDATE items SET category_id = NULL WHERE category_id = ?`).run(targetId);
      db.prepare(`DELETE FROM categories WHERE id = ?`).run(targetId);
    });

    return { deletedCategoryId: targetId };
  }

  public listSuppliers(): SupplierDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT id, code, name, tax_id AS taxId, phone, active
           FROM suppliers ORDER BY code ASC`
        )
        .all() as Array<Record<string, unknown>>;

      return rows.map((r) => ({
        id: String(r.id),
        code: String(r.code),
        name: String(r.name),
        taxId: r.taxId === null ? null : String(r.taxId),
        phone: r.phone === null ? null : String(r.phone),
        active: Number(r.active) === 1,
      }));
    });
  }

  public async upsertSupplier(input: {
    id?: string | undefined;
    code: string;
    name: string;
    taxId?: string | null | undefined;
    phone?: string | null | undefined;
  }): Promise<SupplierDto> {
    const id = input.id?.trim() || `SUP-${randomUUID().slice(0, 6).toUpperCase()}`;
    const code = input.code.trim().toUpperCase();
    const name = input.name.trim();
    if (!code || !name) throw new Error('Supplier code and name are required');

    await this.host.executeWriteImmediate((db) => {
      db.prepare(
        `INSERT INTO suppliers (id, code, name, tax_id, phone, active)
         VALUES (?, ?, ?, ?, ?, 1)
         ON CONFLICT(id) DO UPDATE SET
           code = excluded.code,
           name = excluded.name,
           tax_id = excluded.tax_id,
           phone = excluded.phone`
      ).run(id, code, name, input.taxId?.trim() || null, input.phone?.trim() || null);
    });

    return {
      id,
      code,
      name,
      taxId: input.taxId?.trim() || null,
      phone: input.phone?.trim() || null,
      active: true,
    };
  }

  private readExplicitModifierItemSetOnDb(db: DatabaseSync): Set<string> {
    const row = db
      .prepare(`SELECT value FROM store_config WHERE key = 'explicit_modifier_binding_item_ids'`)
      .get() as { value?: string } | undefined;
    if (!row?.value || !row.value.trim()) return new Set();
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value) as unknown;
    } catch (err) {
      throw new Error(
        `Corrupted store_config JSON for key 'explicit_modifier_binding_item_ids': ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (!Array.isArray(parsed)) {
      throw new Error(
        `Corrupted store_config JSON for key 'explicit_modifier_binding_item_ids': expected JSON array`
      );
    }
    return new Set(parsed.map((id) => String(id)));
  }

  private writeExplicitModifierItemSetOnDb(
    db: DatabaseSync,
    itemIdSet: ReadonlySet<string>,
    actorUserId: string
  ): void {
    db.prepare(
      `INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
       VALUES ('explicit_modifier_binding_item_ids', ?, 0, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_by = excluded.updated_by,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    ).run(JSON.stringify(Array.from(itemIdSet).sort()), actorUserId);
  }

  private readItemModifierBindingsMapOnDb(db: DatabaseSync): Map<string, string[]> {
    const rows = db
      .prepare(
        `SELECT item_id AS itemId, modifier_group_id AS modifierGroupId
         FROM item_modifier_groups
         ORDER BY item_id ASC, sort_order ASC, modifier_group_id ASC`
      )
      .all() as Array<{ itemId?: unknown; modifierGroupId?: unknown }>;
    const map = new Map<string, string[]>();
    for (const r of rows) {
      const itemId = String(r.itemId ?? '');
      const gid = String(r.modifierGroupId ?? '');
      if (!itemId || !gid) continue;
      const list = map.get(itemId);
      if (list) list.push(gid);
      else map.set(itemId, [gid]);
    }
    return map;
  }

  public resolveItemModifierGroupIdsOnDb(
    db: DatabaseSync,
    itemId: string,
    bindingsMap?: Map<string, string[]>,
    explicitSet?: Set<string>
  ): string[] | undefined {
    if (bindingsMap && explicitSet) {
      if (bindingsMap.has(itemId)) return bindingsMap.get(itemId)!;
      if (explicitSet.has(itemId)) return [];
      return undefined;
    }
    const rows = db
      .prepare(
        `SELECT modifier_group_id AS modifierGroupId
         FROM item_modifier_groups
         WHERE item_id = ?
         ORDER BY sort_order ASC, modifier_group_id ASC`
      )
      .all(itemId) as Array<{ modifierGroupId?: unknown }>;
    if (rows.length > 0) {
      return rows.map((r) => String(r.modifierGroupId));
    }
    const exp = explicitSet ?? this.readExplicitModifierItemSetOnDb(db);
    return exp.has(itemId) ? [] : undefined;
  }

  private readItemEditorialMetaMapOnDb(
    db: DatabaseSync
  ): Record<string, { description?: string; badges?: GuestMenuBadgeId[] }> {
    const row = db
      .prepare(`SELECT value FROM store_config WHERE key = 'guest_item_editorial_meta'`)
      .get() as { value?: string } | undefined;
    if (!row?.value || !row.value.trim()) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value) as unknown;
    } catch (err) {
      throw new Error(
        `Corrupted store_config JSON for key 'guest_item_editorial_meta': ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(
        `Corrupted store_config JSON for key 'guest_item_editorial_meta': expected JSON object`
      );
    }
    return parsed as Record<string, { description?: string; badges?: GuestMenuBadgeId[] }>;
  }

  private writeItemEditorialMetaMapOnDb(
    db: DatabaseSync,
    metaMap: Record<string, { description?: string; badges?: GuestMenuBadgeId[] }>,
    actorUserId: string
  ): void {
    db.prepare(
      `INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
       VALUES ('guest_item_editorial_meta', ?, 0, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_by = excluded.updated_by,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    ).run(JSON.stringify(metaMap), actorUserId);
  }

  public listCatalogVariantsDetailed(outletId = 'OUTLET-HQ'): CatalogVariantDetailDto[] {
    return this.host.executeRead((db) => {
      const deletedIds = this.readDeletedVariantIdSet(db);
      const modifierBindingsMap = this.readItemModifierBindingsMapOnDb(db);
      const explicitModItemSet = this.readExplicitModifierItemSetOnDb(db);
      const editorialMetaMap = this.readItemEditorialMetaMapOnDb(db);
      const rows = db
        .prepare(
          `SELECT
             v.id,
             v.item_id AS itemId,
             i.name AS itemName,
             v.variant_name AS variantName,
             v.sku,
             v.barcode,
             i.unit_name AS unitName,
             v.price_satang AS priceSatang,
             v.default_purchase_cost_micro_baht AS defaultPurchaseCostMicroBaht,
             COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht) AS averageCostMicroBaht,
             COALESCE(il.in_stock_milli, 0) AS inStockMilli,
             COALESCE(il.optimal_stock_milli, 200000) AS optimalStockMilli,
             COALESCE(il.low_stock_threshold_milli, 10000) AS lowStockThresholdMilli,
             i.is_composite AS isComposite,
             i.use_production AS useProduction,
             i.is_weighted_scale AS isWeightedScale,
             i.category_id AS categoryId,
             COALESCE(c.name, 'ทั่วไป') AS categoryName,
             COALESCE(c.display_color, '#64748B') AS categoryColor,
             COALESCE(c.kitchen_station, 'NONE') AS kitchenStation,
             v.active AS active
           FROM item_variants v
           JOIN items i ON i.id = v.item_id
           LEFT JOIN categories c ON c.id = i.category_id
           LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?
           ORDER BY COALESCE(c.sort_order, 99) ASC, i.name ASC, v.id ASC`
        )
        .all(outletId) as Array<Record<string, unknown>>;

      return rows
        .filter((r) => !deletedIds.has(String(r.id)))
        .map((r) => {
          const variantId = String(r.id);
          const itemId = String(r.itemId);
          const modifierGroupIds = this.resolveItemModifierGroupIdsOnDb(
            db,
            itemId,
            modifierBindingsMap,
            explicitModItemSet
          );
          const meta = editorialMetaMap[variantId];
          const menuDescription =
            typeof meta?.description === 'string' && meta.description.trim()
              ? meta.description.trim()
              : undefined;
          const menuBadges = Array.isArray(meta?.badges) && meta.badges.length > 0
            ? normalizeGuestMenuBadges(meta.badges)
            : undefined;
          return {
            id: variantId,
            itemId,
            itemName: String(r.itemName),
            variantName: String(r.variantName),
            sku: String(r.sku),
            barcode: r.barcode === null ? null : String(r.barcode),
            unitName: String(r.unitName),
            priceSatang: Number(r.priceSatang),
            defaultPurchaseCostMicroBaht: Number(r.defaultPurchaseCostMicroBaht),
            averageCostMicroBaht: Number(r.averageCostMicroBaht),
            inStockMilli: Number(r.inStockMilli),
            optimalStockMilli: Number(r.optimalStockMilli),
            lowStockThresholdMilli: Number(r.lowStockThresholdMilli),
            isComposite: Number(r.isComposite) === 1,
            useProduction: Number(r.useProduction) === 1,
            isWeightedScale: Number(r.isWeightedScale) === 1,
            categoryId: r.categoryId === null ? null : String(r.categoryId),
            categoryName: String(r.categoryName),
            categoryColor: String(r.categoryColor),
            kitchenStation: String(r.kitchenStation),
            active: Number(r.active) === 1,
            ...(modifierGroupIds !== undefined ? { modifierGroupIds } : {}),
            ...(menuDescription !== undefined ? { menuDescription } : {}),
            ...(menuBadges !== undefined ? { menuBadges } : {}),
          };
        });
    });
  }

  public async upsertCatalogVariant(
    input: UpsertCatalogVariantInput
  ): Promise<CatalogVariantDetailDto> {
    const outletId = input.outletId ?? 'OUTLET-HQ';
    const variantId = input.variantId?.trim() || `VAR-${randomUUID().slice(0, 8).toUpperCase()}`;
    const itemId = input.itemId?.trim() || `ITM-${variantId.replace(/^VAR-/, '')}`;
    const itemName = input.itemName.trim();
    const variantName = input.variantName?.trim() || 'ปกติ';
    const sku = input.sku.trim();
    const barcode = input.barcode?.trim() ? input.barcode.trim() : null;
    const unitName = input.unitName.trim() || 'ชิ้น';

    if (!itemName || !sku) {
      throw new Error('itemName and sku are required');
    }
    if (input.priceSatang < 0 || input.defaultPurchaseCostMicroBaht < 0) {
      throw new Error('priceSatang and defaultPurchaseCostMicroBaht must be >= 0');
    }

    await this.host.executeWriteImmediate((db) => {
      const existingVariant = db
        .prepare(`SELECT id, item_id AS itemId FROM item_variants WHERE id = ?`)
        .get(variantId) as { id: string; itemId: string } | undefined;

      if (barcode) {
        const packConflict = db
          .prepare(
            `SELECT p.id, p.uom_name AS uomName, v.sku
             FROM variant_uom_packs p
             JOIN item_variants v ON v.id = p.variant_id
             WHERE UPPER(TRIM(p.barcode)) = UPPER(?) AND p.active = 1
             LIMIT 1`
          )
          .get(barcode) as { id: string; uomName: string; sku: string } | undefined;
        if (packConflict) {
          throw new Error(
            `HTTP 409 Barcode '${barcode}' is already assigned to UOM pack '${packConflict.uomName}' on SKU ${packConflict.sku}`
          );
        }
      }

      const resolvedItemId = existingVariant?.itemId ?? itemId;
      const activeInt = input.active === false ? 0 : 1;

      db.prepare(
        `INSERT INTO items (
           id, name, category_id, unit_name, track_stock, is_composite, use_production, is_weighted_scale, active
         ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           category_id = excluded.category_id,
           unit_name = excluded.unit_name,
           is_composite = excluded.is_composite,
           use_production = excluded.use_production,
           is_weighted_scale = excluded.is_weighted_scale,
           active = excluded.active`
      ).run(
        resolvedItemId,
        itemName,
        input.categoryId ?? 'CAT-RETAIL',
        unitName,
        input.isComposite ? 1 : 0,
        input.useProduction ? 1 : 0,
        input.isWeightedScale ? 1 : 0,
        activeInt
      );

      db.prepare(
        `INSERT INTO item_variants (
           id, item_id, variant_name, sku, barcode, price_satang, default_purchase_cost_micro_baht, active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           variant_name = excluded.variant_name,
           sku = excluded.sku,
           barcode = excluded.barcode,
           price_satang = excluded.price_satang,
           default_purchase_cost_micro_baht = excluded.default_purchase_cost_micro_baht,
           active = excluded.active`
      ).run(
        variantId,
        resolvedItemId,
        variantName,
        sku,
        barcode,
        input.priceSatang,
        input.defaultPurchaseCostMicroBaht,
        activeInt
      );

      const existingInv = db
        .prepare(
          `SELECT id, in_stock_milli, average_cost_micro_baht FROM inventory_levels WHERE outlet_id = ? AND variant_id = ?`
        )
        .get(outletId, variantId) as
        | { id: string; in_stock_milli: number; average_cost_micro_baht: number }
        | undefined;

      const lowStockMilli = input.lowStockThresholdMilli ?? 10_000;
      const optimalStockMilli = input.optimalStockMilli ?? 200_000;
      const receiveDelta =
        input.receiveStockDeltaMilli !== undefined
          ? assertNonNegativeSafeInt(input.receiveStockDeltaMilli, 'receiveStockDeltaMilli')
          : 0;
      const receiveUnitCost =
        input.receiveStockUnitCostMicroBaht !== undefined
          ? assertNonNegativeSafeInt(
              input.receiveStockUnitCostMicroBaht,
              'receiveStockUnitCostMicroBaht'
            )
          : input.defaultPurchaseCostMicroBaht;

      if (!existingInv) {
        const initStock = Math.max(
          0,
          receiveDelta > 0 ? receiveDelta : (input.initialStockMilli ?? 0)
        );
        const initMac = receiveDelta > 0 ? receiveUnitCost : input.defaultPurchaseCostMicroBaht;
        db.prepare(
          `INSERT INTO inventory_levels (
             id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht, optimal_stock_milli, low_stock_threshold_milli
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          `INV-${outletId}-${variantId}`,
          outletId,
          variantId,
          initStock,
          initMac,
          optimalStockMilli,
          lowStockMilli
        );

        if (initStock > 0) {
          db.prepare(
            `INSERT INTO inventory_transactions (
               id, outlet_id, variant_id, transaction_type, quantity_change_milli,
               stock_before_milli, stock_after_milli, unit_cost_micro_baht,
               reference_type, reference_id, performed_by
             ) VALUES (?, ?, ?, 'PO_RECEIVE', ?, 0, ?, ?, ?, ?, ?)`
          ).run(
            `TX-OPEN-${variantId}-${randomUUID().slice(0, 8)}`,
            outletId,
            variantId,
            initStock,
            initStock,
            initMac,
            receiveDelta > 0
              ? (input.receiveStockReferenceType ?? 'STAFF_MOBILE_DRAFT')
              : 'CATALOG_OPENING_STOCK',
            receiveDelta > 0 ? (input.receiveStockReferenceId ?? variantId) : variantId,
            input.performedByUserId ?? 'USR-OWNER-01'
          );
        }
      } else if (receiveDelta > 0) {
        const stockBefore = Number(existingInv.in_stock_milli);
        const macBefore = Number(existingInv.average_cost_micro_baht);
        const stockAfter = stockBefore + receiveDelta;
        const macAfter = computeNewMovingAverageCost(
          stockBefore,
          macBefore,
          receiveDelta,
          receiveUnitCost
        );
        db.prepare(
          `UPDATE inventory_levels
           SET in_stock_milli = ?, average_cost_micro_baht = ?,
               low_stock_threshold_milli = ?, optimal_stock_milli = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE outlet_id = ? AND variant_id = ?`
        ).run(stockAfter, macAfter, lowStockMilli, optimalStockMilli, outletId, variantId);

        db.prepare(
          `INSERT INTO inventory_transactions (
             id, outlet_id, variant_id, transaction_type, quantity_change_milli,
             stock_before_milli, stock_after_milli, unit_cost_micro_baht,
             reference_type, reference_id, performed_by
           ) VALUES (?, ?, ?, 'PO_RECEIVE', ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          `TX-RCV-${variantId}-${randomUUID().slice(0, 8)}`,
          outletId,
          variantId,
          receiveDelta,
          stockBefore,
          stockAfter,
          receiveUnitCost,
          input.receiveStockReferenceType ?? 'STAFF_MOBILE_DRAFT',
          input.receiveStockReferenceId ?? variantId,
          input.performedByUserId ?? 'USR-OWNER-01'
        );
      } else {
        if (Number(existingInv.in_stock_milli) <= 0) {
          db.prepare(
            `UPDATE inventory_levels
             SET low_stock_threshold_milli = ?, optimal_stock_milli = ?, average_cost_micro_baht = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE outlet_id = ? AND variant_id = ?`
          ).run(
            lowStockMilli,
            optimalStockMilli,
            input.defaultPurchaseCostMicroBaht,
            outletId,
            variantId
          );
        } else {
          db.prepare(
            `UPDATE inventory_levels
             SET low_stock_threshold_milli = ?, optimal_stock_milli = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE outlet_id = ? AND variant_id = ?`
          ).run(lowStockMilli, optimalStockMilli, outletId, variantId);
        }
      }

      if (input.modifierGroupIds !== undefined) {
        const validGroupRows = db
          .prepare(`SELECT id FROM modifier_groups`)
          .all() as Array<{ id?: unknown }>;
        const validGroupIds = new Set(validGroupRows.map((g) => String(g.id)));
        const requestedGroupIds = Array.from(
          new Set(
            input.modifierGroupIds
              .map((gid) => String(gid).trim())
              .filter((gid) => gid.length > 0 && validGroupIds.has(gid))
          )
        );
        db.prepare(`DELETE FROM item_modifier_groups WHERE item_id = ?`).run(resolvedItemId);
        const insertBindStmt = db.prepare(
          `INSERT INTO item_modifier_groups (item_id, modifier_group_id, sort_order) VALUES (?, ?, ?)`
        );
        requestedGroupIds.forEach((gid, idx) => {
          insertBindStmt.run(resolvedItemId, gid, idx);
        });
        const explicitSet = this.readExplicitModifierItemSetOnDb(db);
        explicitSet.add(resolvedItemId);
        this.writeExplicitModifierItemSetOnDb(
          db,
          explicitSet,
          input.performedByUserId ?? 'USR-OWNER-01'
        );
      }

      if (input.menuDescription !== undefined || input.menuBadges !== undefined) {
        const editorialMetaMap = this.readItemEditorialMetaMapOnDb(db);
        const prevMeta = editorialMetaMap[variantId] ?? {};
        const nextDescription =
          input.menuDescription !== undefined
            ? sanitizeGuestText(input.menuDescription, 160)
            : (prevMeta.description ?? '');
        const nextBadges =
          input.menuBadges !== undefined
            ? normalizeGuestMenuBadges(input.menuBadges)
            : (prevMeta.badges ?? []);
        if (!nextDescription && nextBadges.length === 0) {
          delete editorialMetaMap[variantId];
        } else {
          editorialMetaMap[variantId] = {
            ...(nextDescription ? { description: nextDescription } : {}),
            ...(nextBadges.length > 0 ? { badges: nextBadges } : {}),
          };
        }
        this.writeItemEditorialMetaMapOnDb(
          db,
          editorialMetaMap,
          input.performedByUserId ?? 'USR-OWNER-01'
        );
      }

      if (activeInt === 1) {
        const deletedSet = this.readDeletedVariantIdSet(db);
        if (deletedSet.delete(variantId)) {
          db.prepare(
            `INSERT INTO store_config (key, value, is_protected, updated_by)
             VALUES ('deleted_catalog_variant_ids', ?, 0, ?)
             ON CONFLICT(key) DO UPDATE SET
               value = excluded.value,
               updated_by = excluded.updated_by,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
          ).run(JSON.stringify(Array.from(deletedSet)), input.performedByUserId ?? 'USR-OWNER-01');
        }
      }
    });

    const reloaded = this.listCatalogVariantsDetailed(outletId).find((v) => v.id === variantId);
    if (!reloaded) {
      throw new Error(`Failed to reload catalog variant ${variantId}`);
    }
    return reloaded;
  }

  public async deleteCatalogVariant(
    variantId: string,
    performedByUserId = 'USR-OWNER-01'
  ): Promise<{ variantId: string; mode: 'HARD_DELETED' | 'ARCHIVED_SAFE' }> {
    const targetId = variantId.trim();
    if (!targetId) {
      throw new Error('variantId is required');
    }

    let mode: 'HARD_DELETED' | 'ARCHIVED_SAFE' = 'HARD_DELETED';

    await this.host.executeWriteImmediate((db) => {
      const existing = db
        .prepare(`SELECT id, item_id AS itemId, sku FROM item_variants WHERE id = ?`)
        .get(targetId) as { id: string; itemId: string; sku: string } | undefined;

      if (!existing) {
        throw new Error(`ไม่พบสินค้าที่ต้องการลบ (${targetId})`);
      }

      const inTransitRow = db
        .prepare(
          `SELECT count(*) AS cnt
           FROM transfer_orders tr
           JOIN transfer_order_items toi ON toi.transfer_order_id = tr.id
           WHERE toi.variant_id = ? AND tr.status IN ('PENDING', 'IN_TRANSIT')`
        )
        .get(targetId) as { cnt?: number } | undefined;
      if (Number(inTransitRow?.cnt ?? 0) > 0) {
        throw new Error('HTTP 409 ไม่สามารถลบสินค้าที่มีใบโอนสาขากำลังรอรับเข้า (IN_TRANSIT)');
      }

      // Detach BOM graph edges and modifier links
      db.prepare(
        `DELETE FROM item_components WHERE composite_variant_id = ? OR component_variant_id = ?`
      ).run(targetId, targetId);
      db.prepare(
        `UPDATE modifiers SET component_variant_id = NULL WHERE component_variant_id = ?`
      ).run(targetId);

      const countRef = (sql: string): number => {
        const row = db.prepare(sql).get(targetId) as { cnt?: number } | undefined;
        return Number(row?.cnt ?? 0);
      };

      const totalRefs =
        countRef(`SELECT count(*) AS cnt FROM inventory_transactions WHERE variant_id = ?`) +
        countRef(`SELECT count(*) AS cnt FROM sales_order_items WHERE variant_id = ?`) +
        countRef(`SELECT count(*) AS cnt FROM purchase_order_items WHERE variant_id = ?`) +
        countRef(`SELECT count(*) AS cnt FROM transfer_order_items WHERE variant_id = ?`) +
        countRef(`SELECT count(*) AS cnt FROM inventory_count_items WHERE variant_id = ?`) +
        countRef(`SELECT count(*) AS cnt FROM stock_adjustment_items WHERE variant_id = ?`) +
        countRef(`SELECT count(*) AS cnt FROM quotation_items WHERE variant_id = ?`) +
        countRef(`SELECT count(*) AS cnt FROM delivery_order_items WHERE variant_id = ?`) +
        countRef(`SELECT count(*) AS cnt FROM sales_return_items WHERE variant_id = ?`);

      if (totalRefs === 0) {
        mode = 'HARD_DELETED';
        db.prepare(`DELETE FROM inventory_levels WHERE variant_id = ?`).run(targetId);
        db.prepare(`DELETE FROM item_variants WHERE id = ?`).run(targetId);

        const siblingCount = Number(
          (
            db
              .prepare(`SELECT count(*) AS cnt FROM item_variants WHERE item_id = ?`)
              .get(existing.itemId) as { cnt?: number } | undefined
          )?.cnt ?? 0
        );
        if (siblingCount === 0) {
          db.prepare(`DELETE FROM item_modifier_groups WHERE item_id = ?`).run(existing.itemId);
          db.prepare(`DELETE FROM items WHERE id = ?`).run(existing.itemId);
        }
      } else {
        mode = 'ARCHIVED_SAFE';
        // Write balanced zero-out ledger entries so Ledger Conservation Invariant stays 100% valid
        const levels = db
          .prepare(
            `SELECT outlet_id AS outletId, in_stock_milli AS inStockMilli, average_cost_micro_baht AS mac
             FROM inventory_levels WHERE variant_id = ?`
          )
          .all(targetId) as Array<{ outletId: string; inStockMilli: number; mac: number }>;

        for (const lvl of levels) {
          const curStock = Number(lvl.inStockMilli);
          if (curStock !== 0) {
            const delta = -curStock;
            db.prepare(
              `INSERT INTO inventory_transactions (
                 id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                 stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                 reference_type, reference_id, performed_by
               ) VALUES (?, ?, ?, 'ADJUSTMENT', ?, ?, 0, ?, 'CATALOG_DELETE_WRITEOFF', ?, ?)`
            ).run(
              `TX-DEL-${targetId}-${lvl.outletId}-${randomUUID().slice(0, 8)}`,
              lvl.outletId,
              targetId,
              delta,
              curStock,
              Number(lvl.mac),
              targetId,
              performedByUserId
            );

            db.prepare(
              `UPDATE inventory_levels
               SET in_stock_milli = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
               WHERE outlet_id = ? AND variant_id = ?`
            ).run(lvl.outletId, targetId);
          }
        }

        // Release barcode & SKU so user can immediately scan/re-create a fresh product with the same barcode
        const archivedSku = `${existing.sku}__DEL_${randomUUID().slice(0, 8)}`;
        db.prepare(
          `UPDATE item_variants SET active = 0, barcode = NULL, sku = ? WHERE id = ?`
        ).run(archivedSku, targetId);

        const deletedSet = this.readDeletedVariantIdSet(db);
        deletedSet.add(targetId);
        db.prepare(
          `INSERT INTO store_config (key, value, is_protected, updated_by)
           VALUES ('deleted_catalog_variant_ids', ?, 0, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
        ).run(JSON.stringify(Array.from(deletedSet)), performedByUserId);

        const activeSiblings = (
          db
            .prepare(`SELECT id FROM item_variants WHERE item_id = ? AND active = 1`)
            .all(existing.itemId) as Array<{ id: string }>
        ).filter((r) => !deletedSet.has(String(r.id)));
        if (activeSiblings.length === 0) {
          db.prepare(`UPDATE items SET active = 0 WHERE id = ?`).run(existing.itemId);
        }
      }

      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('CATALOG_VARIANT_DELETED', ?, 'POS-TERM-01', ?, ?, ?)`
      ).run(performedByUserId, targetId, existing.sku, mode);
    });

    return { variantId: targetId, mode };
  }

  public listModifierGroupsWithModifiers(): ModifierGroupWithItemsDto[] {
    return this.host.executeRead((db) => {
      const groups = db
        .prepare(
          `SELECT id, name, selection_type AS selectionType, min_selections AS minSelections, max_selections AS maxSelections
           FROM modifier_groups ORDER BY id ASC`
        )
        .all() as Array<Record<string, unknown>>;

      const mods = this.listModifiers();
      return groups.map((g) => {
        const groupId = String(g.id);
        return {
          id: groupId,
          name: String(g.name),
          selectionType: String(g.selectionType) as 'SINGLE' | 'MULTIPLE',
          minSelections: Number(g.minSelections),
          maxSelections: Number(g.maxSelections),
          modifiers: mods.filter((m) => m.modifierGroupId === groupId),
        };
      });
    });
  }

  public async upsertModifierGroup(input: {
    id?: string | undefined;
    name: string;
    selectionType: 'SINGLE' | 'MULTIPLE';
    minSelections?: number | undefined;
    maxSelections?: number | undefined;
  }): Promise<ModifierGroupWithItemsDto> {
    const id = input.id?.trim() || `GRP-${randomUUID().slice(0, 6).toUpperCase()}`;
    const name = input.name.trim();
    if (!name) throw new Error('Modifier group name is required');
    const minSel = Math.max(0, input.minSelections ?? (input.selectionType === 'SINGLE' ? 1 : 0));
    const maxSel = Math.max(
      1,
      Math.max(minSel, input.maxSelections ?? (input.selectionType === 'SINGLE' ? 1 : 5))
    );

    await this.host.executeWriteImmediate((db) => {
      db.prepare(
        `INSERT INTO modifier_groups (id, name, selection_type, min_selections, max_selections)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           selection_type = excluded.selection_type,
           min_selections = excluded.min_selections,
           max_selections = excluded.max_selections`
      ).run(id, name, input.selectionType, minSel, maxSel);
    });

    const group = this.listModifierGroupsWithModifiers().find((g) => g.id === id);
    if (!group) throw new Error(`Failed to reload modifier group ${id}`);
    return group;
  }

  public async deleteModifierGroup(groupId: string): Promise<void> {
    await this.host.executeWriteImmediate((db) => {
      db.prepare(`DELETE FROM modifier_groups WHERE id = ?`).run(groupId);
    });
  }

  public async upsertModifierItem(input: {
    id?: string | undefined;
    modifierGroupId: string;
    name: string;
    priceDeltaSatang: Satang;
    modifierMode: 'FIXED_QTY_DELTA' | 'ROLE_SCALE_BPS';
    componentVariantId?: string | null | undefined;
    quantityDeltaMilli?: MilliUnit | undefined;
    targetComponentRole?: ComponentRole | null | undefined;
    scaleBasisPoints?: BasisPoints | undefined;
    sortOrder?: number | undefined;
  }): Promise<ModifierDto> {
    const id = input.id?.trim() || `MOD-${randomUUID().slice(0, 6).toUpperCase()}`;
    const name = input.name.trim();
    if (!name) throw new Error('Modifier name is required');

    const compId =
      input.modifierMode === 'FIXED_QTY_DELTA' && input.componentVariantId?.trim()
        ? input.componentVariantId.trim()
        : null;
    const qtyDelta = input.modifierMode === 'FIXED_QTY_DELTA' ? (input.quantityDeltaMilli ?? 0) : 0;
    const targetRole =
      input.modifierMode === 'ROLE_SCALE_BPS' ? (input.targetComponentRole ?? 'SWEETENER') : null;
    const scaleBps = input.modifierMode === 'ROLE_SCALE_BPS' ? (input.scaleBasisPoints ?? 0) : 0;
    const sortOrder = input.sortOrder ?? 10;

    await this.host.executeWriteImmediate((db) => {
      db.prepare(
        `INSERT INTO modifiers (
           id, modifier_group_id, name, price_delta_satang, modifier_mode,
           component_variant_id, quantity_delta_milli, target_component_role, scale_basis_points, sort_order
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           modifier_group_id = excluded.modifier_group_id,
           name = excluded.name,
           price_delta_satang = excluded.price_delta_satang,
           modifier_mode = excluded.modifier_mode,
           component_variant_id = excluded.component_variant_id,
           quantity_delta_milli = excluded.quantity_delta_milli,
           target_component_role = excluded.target_component_role,
           scale_basis_points = excluded.scale_basis_points,
           sort_order = excluded.sort_order`
      ).run(
        id,
        input.modifierGroupId,
        name,
        input.priceDeltaSatang,
        input.modifierMode,
        compId,
        qtyDelta,
        targetRole,
        scaleBps,
        sortOrder
      );
    });

    const mod = this.listModifiers().find((m) => m.id === id);
    if (!mod) throw new Error(`Failed to reload modifier ${id}`);
    return mod;
  }

  public async deleteModifierItem(modifierId: string): Promise<void> {
    await this.host.executeWriteImmediate((db) => {
      db.prepare(`DELETE FROM modifiers WHERE id = ?`).run(modifierId);
    });
  }
}
