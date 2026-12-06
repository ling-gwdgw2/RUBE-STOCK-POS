/**
 * RUBE-STOCK-POS v3.2 SQLite Domain Repository: ConstructionCatalogCustomerDomain
 *
 * Manages:
 * 1. Variant Construction Specs (`variant_construction_specs`: brand, yard station, bin, weight, coverage, floor margin)
 * 2. Multi-UOM Packs (`variant_uom_packs`: PO receiving + POS selling + dedicated pack barcodes)
 * 3. 3-Tier & Quantity-Break Pricing (`variant_price_tiers`) + Authoritative Price & MAC Floor Guard
 * 4. Bulk Price Updates by Category / Brand (`DELTA_SATANG` | `PERCENT_BPS` + rounding + dry-run preview)
 * 5. Customers & Multi-Site Contractor Projects (`customers`, `customer_projects`, live AR summary)
 * 6. Material Area Estimator, Serial/Lot/Paint-Tint Lookup & Pending Customer Pickup Summary
 */

import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  formatDateInTimeZoneYyyyMmDd,
  getStoreTimeZone,
} from '../../../../shared-contracts/src/currency.ts';
import {
  type BulkPriceUpdateInput,
  type BulkPriceUpdateLineDto,
  type BulkPriceUpdateResultDto,
  type CustomerArSummaryDto,
  type CustomerDto,
  type CustomerPriceTier,
  type CustomerProjectDto,
  type MaterialEstimatorResultDto,
  type VariantConstructionSpecDto,
  type VariantPendingCustomerPickupDto,
  type VariantPriceTierDto,
  type VariantUomPackDto,
  type YardStationCode,
  convertSoldPackToBaseMilli,
  estimatePacksForArea,
  isBelowFloorPrice,
} from '../../../../shared-contracts/src/construction.ts';
import {
  assertNonNegativeSafeInt,
  assertPositiveSafeInt,
  assertSafeInt,
  roundDivBigInt,
  SCALE_BASIS_POINTS,
  toSafeFixedPointNumber,
} from '../../../../shared-contracts/src/fixed-point.ts';
import type { SqliteReadWritePoolEngine } from '../sqlite-engine.ts';

const VALID_PRICE_TIERS = new Set<CustomerPriceTier>(['RETAIL', 'CONTRACTOR', 'WHOLESALE']);
const VALID_YARD_STATIONS = new Set<YardStationCode>([
  'NONE',
  'CEMENT_SAND',
  'STEEL_PIPE',
  'PAINT_HARDWARE',
  'TIMBER_ROOF',
]);

function applyBulkDeltaSatang(
  currentSatang: number,
  mode: 'DELTA_SATANG' | 'PERCENT_BPS',
  deltaValue: number,
  roundToNearestSatang: number
): number {
  let next: number;
  if (mode === 'DELTA_SATANG') {
    next = Math.max(0, currentSatang + deltaValue);
  } else {
    const scaled = roundDivBigInt(
      BigInt(currentSatang) * (SCALE_BASIS_POINTS + BigInt(deltaValue)),
      SCALE_BASIS_POINTS
    );
    next = Math.max(0, toSafeFixedPointNumber(scaled));
  }
  if (roundToNearestSatang > 1 && next > 0) {
    const step = BigInt(roundToNearestSatang);
    next = Math.max(0, toSafeFixedPointNumber(roundDivBigInt(BigInt(next), step) * step));
  }
  return next;
}

export class ConstructionCatalogCustomerDomain {
  private readonly host: SqliteReadWritePoolEngine;

  constructor(host: SqliteReadWritePoolEngine) {
    this.host = host;
  }

  // --------------------------------------------------------------------------
  // 1. Variant Construction Specs
  // --------------------------------------------------------------------------
  public getVariantConstructionSpecOnDb(
    db: DatabaseSync,
    variantId: string
  ): VariantConstructionSpecDto | null {
    const row = db
      .prepare(
        `SELECT
           variant_id AS variantId, brand, spec_summary AS specSummary,
           dimension_text AS dimensionText, yard_station AS yardStation,
           bin_location AS binLocation, weight_grams_per_base_unit AS weightGramsPerBaseUnit,
           coverage_milli_per_unit AS coverageMilliPerUnit,
           allow_cut_to_length AS allowCutToLength,
           cutting_fee_per_cut_satang AS cuttingFeePerCutSatang,
           require_serial_or_lot AS requireSerialOrLot,
           default_warranty_days AS defaultWarrantyDays,
           min_margin_bps AS minMarginBps,
           block_below_cost AS blockBelowCost,
           updated_at AS updatedAt
         FROM variant_construction_specs
         WHERE variant_id = ?`
      )
      .get(variantId) as Record<string, unknown> | undefined;

    if (!row) return null;
    return {
      variantId: String(row.variantId),
      brand: String(row.brand ?? ''),
      specSummary: String(row.specSummary ?? ''),
      dimensionText: String(row.dimensionText ?? ''),
      yardStation: VALID_YARD_STATIONS.has(String(row.yardStation) as YardStationCode)
        ? (String(row.yardStation) as YardStationCode)
        : 'NONE',
      binLocation: String(row.binLocation ?? ''),
      weightGramsPerBaseUnit: Number(row.weightGramsPerBaseUnit ?? 0),
      coverageMilliPerUnit: Number(row.coverageMilliPerUnit ?? 0),
      allowCutToLength: Number(row.allowCutToLength ?? 0) === 1,
      cuttingFeePerCutSatang: Number(row.cuttingFeePerCutSatang ?? 0),
      requireSerialOrLot: Number(row.requireSerialOrLot ?? 0) === 1,
      defaultWarrantyDays: Number(row.defaultWarrantyDays ?? 0),
      minMarginBps: Number(row.minMarginBps ?? 0),
      blockBelowCost: Number(row.blockBelowCost ?? 1) === 1,
      updatedAt: String(row.updatedAt ?? ''),
    };
  }

  public listVariantConstructionSpecs(): VariantConstructionSpecDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(`SELECT variant_id AS variantId FROM variant_construction_specs ORDER BY variant_id ASC`)
        .all() as Array<{ variantId: string }>;
      return rows
        .map((r) => this.getVariantConstructionSpecOnDb(db, r.variantId))
        .filter((s): s is VariantConstructionSpecDto => s !== null);
    });
  }

  public async upsertVariantConstructionSpec(
    input: Omit<VariantConstructionSpecDto, 'updatedAt'> & { actorUserId?: string | undefined }
  ): Promise<VariantConstructionSpecDto> {
    if (!input.variantId?.trim()) {
      throw new Error('HTTP 400 variantId is required');
    }
    if (!VALID_YARD_STATIONS.has(input.yardStation)) {
      throw new Error(`HTTP 400 Invalid yardStation: ${String(input.yardStation)}`);
    }
    const weightGrams = assertNonNegativeSafeInt(
      input.weightGramsPerBaseUnit,
      'weightGramsPerBaseUnit'
    );
    const coverageMilli = assertNonNegativeSafeInt(
      input.coverageMilliPerUnit,
      'coverageMilliPerUnit'
    );
    const cuttingFee = assertNonNegativeSafeInt(
      input.cuttingFeePerCutSatang,
      'cuttingFeePerCutSatang'
    );
    const warrantyDays = assertNonNegativeSafeInt(
      input.defaultWarrantyDays,
      'defaultWarrantyDays'
    );
    const minMarginBps = assertNonNegativeSafeInt(input.minMarginBps, 'minMarginBps');

    return this.host.executeWriteImmediate((db) => {
      const exists = db
        .prepare(`SELECT id FROM item_variants WHERE id = ?`)
        .get(input.variantId.trim()) as { id?: string } | undefined;
      if (!exists?.id) {
        throw new Error(`HTTP 404 Variant not found: ${input.variantId}`);
      }

      db.prepare(
        `INSERT INTO variant_construction_specs (
           variant_id, brand, spec_summary, dimension_text, yard_station, bin_location,
           weight_grams_per_base_unit, coverage_milli_per_unit, allow_cut_to_length,
           cutting_fee_per_cut_satang, require_serial_or_lot, default_warranty_days,
           min_margin_bps, block_below_cost, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(variant_id) DO UPDATE SET
           brand = excluded.brand,
           spec_summary = excluded.spec_summary,
           dimension_text = excluded.dimension_text,
           yard_station = excluded.yard_station,
           bin_location = excluded.bin_location,
           weight_grams_per_base_unit = excluded.weight_grams_per_base_unit,
           coverage_milli_per_unit = excluded.coverage_milli_per_unit,
           allow_cut_to_length = excluded.allow_cut_to_length,
           cutting_fee_per_cut_satang = excluded.cutting_fee_per_cut_satang,
           require_serial_or_lot = excluded.require_serial_or_lot,
           default_warranty_days = excluded.default_warranty_days,
           min_margin_bps = excluded.min_margin_bps,
           block_below_cost = excluded.block_below_cost,
           updated_at = excluded.updated_at`
      ).run(
        input.variantId.trim(),
        input.brand.trim(),
        input.specSummary.trim(),
        input.dimensionText.trim(),
        input.yardStation,
        input.binLocation.trim(),
        weightGrams,
        coverageMilli,
        input.allowCutToLength ? 1 : 0,
        cuttingFee,
        input.requireSerialOrLot ? 1 : 0,
        warrantyDays,
        minMarginBps,
        input.blockBelowCost ? 1 : 0
      );

      return this.getVariantConstructionSpecOnDb(db, input.variantId.trim())!;
    });
  }

  // --------------------------------------------------------------------------
  // 2. Multi-UOM Packs (`variant_uom_packs`)
  // --------------------------------------------------------------------------
  public mapUomPackRow(r: Record<string, unknown>): VariantUomPackDto {
    return {
      id: String(r.id),
      variantId: String(r.variantId),
      uomName: String(r.uomName),
      conversionFactorMilli: Number(r.conversionFactorMilli),
      barcode: r.barcode === null || r.barcode === undefined ? null : String(r.barcode),
      retailPriceSatang: Number(r.retailPriceSatang),
      contractorPriceSatang:
        r.contractorPriceSatang === null || r.contractorPriceSatang === undefined
          ? null
          : Number(r.contractorPriceSatang),
      wholesalePriceSatang:
        r.wholesalePriceSatang === null || r.wholesalePriceSatang === undefined
          ? null
          : Number(r.wholesalePriceSatang),
      canSell: Number(r.canSell ?? 1) === 1,
      canPurchase: Number(r.canPurchase ?? 1) === 1,
      isDefaultSell: Number(r.isDefaultSell ?? 0) === 1,
      isDefaultPurchase: Number(r.isDefaultPurchase ?? 0) === 1,
      sortOrder: Number(r.sortOrder ?? 0),
      active: Number(r.active ?? 1) === 1,
    };
  }

  public getUomPackByIdOnDb(db: DatabaseSync, packId: string): VariantUomPackDto | null {
    const row = db
      .prepare(
        `SELECT
           id, variant_id AS variantId, uom_name AS uomName,
           conversion_factor_milli AS conversionFactorMilli, barcode,
           retail_price_satang AS retailPriceSatang,
           contractor_price_satang AS contractorPriceSatang,
           wholesale_price_satang AS wholesalePriceSatang,
           can_sell AS canSell, can_purchase AS canPurchase,
           is_default_sell AS isDefaultSell, is_default_purchase AS isDefaultPurchase,
           sort_order AS sortOrder, active
         FROM variant_uom_packs WHERE id = ?`
      )
      .get(packId) as Record<string, unknown> | undefined;
    return row ? this.mapUomPackRow(row) : null;
  }

  public listVariantUomPacks(variantId?: string, includeInactive = false): VariantUomPackDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT
             id, variant_id AS variantId, uom_name AS uomName,
             conversion_factor_milli AS conversionFactorMilli, barcode,
             retail_price_satang AS retailPriceSatang,
             contractor_price_satang AS contractorPriceSatang,
             wholesale_price_satang AS wholesalePriceSatang,
             can_sell AS canSell, can_purchase AS canPurchase,
             is_default_sell AS isDefaultSell, is_default_purchase AS isDefaultPurchase,
             sort_order AS sortOrder, active
           FROM variant_uom_packs
           WHERE (? IS NULL OR variant_id = ?)
             AND (? = 1 OR active = 1)
           ORDER BY variant_id ASC, sort_order ASC, conversion_factor_milli ASC`
        )
        .all(variantId ?? null, variantId ?? null, includeInactive ? 1 : 0) as Array<
        Record<string, unknown>
      >;
      return rows.map((r) => this.mapUomPackRow(r));
    });
  }

  public findUomPackByBarcode(barcode: string): VariantUomPackDto | null {
    const clean = barcode.trim();
    if (!clean) return null;
    return this.host.executeRead((db) => {
      const row = db
        .prepare(
          `SELECT
             id, variant_id AS variantId, uom_name AS uomName,
             conversion_factor_milli AS conversionFactorMilli, barcode,
             retail_price_satang AS retailPriceSatang,
             contractor_price_satang AS contractorPriceSatang,
             wholesale_price_satang AS wholesalePriceSatang,
             can_sell AS canSell, can_purchase AS canPurchase,
             is_default_sell AS isDefaultSell, is_default_purchase AS isDefaultPurchase,
             sort_order AS sortOrder, active
           FROM variant_uom_packs
           WHERE UPPER(TRIM(barcode)) = UPPER(?) AND active = 1
           LIMIT 1`
        )
        .get(clean) as Record<string, unknown> | undefined;
      return row ? this.mapUomPackRow(row) : null;
    });
  }

  public async upsertVariantUomPack(input: {
    id?: string | undefined;
    variantId: string;
    uomName: string;
    conversionFactorMilli: number;
    barcode?: string | null | undefined;
    retailPriceSatang: number;
    contractorPriceSatang?: number | null | undefined;
    wholesalePriceSatang?: number | null | undefined;
    canSell?: boolean | undefined;
    canPurchase?: boolean | undefined;
    isDefaultSell?: boolean | undefined;
    isDefaultPurchase?: boolean | undefined;
    sortOrder?: number | undefined;
    active?: boolean | undefined;
  }): Promise<VariantUomPackDto> {
    const cleanUomName = input.uomName?.trim() ?? '';
    if (!input.variantId?.trim() || !cleanUomName) {
      throw new Error('HTTP 400 variantId and uomName are required');
    }
    const factor = assertPositiveSafeInt(input.conversionFactorMilli, 'conversionFactorMilli');
    const retailPrice = assertNonNegativeSafeInt(input.retailPriceSatang, 'retailPriceSatang');
    const contractorPrice =
      input.contractorPriceSatang === null || input.contractorPriceSatang === undefined
        ? null
        : assertNonNegativeSafeInt(input.contractorPriceSatang, 'contractorPriceSatang');
    const wholesalePrice =
      input.wholesalePriceSatang === null || input.wholesalePriceSatang === undefined
        ? null
        : assertNonNegativeSafeInt(input.wholesalePriceSatang, 'wholesalePriceSatang');
    const cleanBarcode = input.barcode?.trim() || null;
    const sortOrder = assertSafeInt(input.sortOrder ?? 0, 'sortOrder');
    const cleanVariantId = input.variantId.trim();

    return this.host.executeWriteImmediate((db) => {
      const vRow = db
        .prepare(`SELECT id FROM item_variants WHERE id = ?`)
        .get(cleanVariantId) as { id?: string } | undefined;
      if (!vRow?.id) {
        throw new Error(`HTTP 404 Variant not found: ${input.variantId}`);
      }
      const packId = input.id?.trim() || `UOM-${randomUUID()}`;
      if (input.id?.trim()) {
        const existingPack = db
          .prepare(`SELECT id, variant_id AS variantId FROM variant_uom_packs WHERE id = ?`)
          .get(packId) as { id?: string; variantId?: string } | undefined;
        if (existingPack?.id && existingPack.variantId !== cleanVariantId) {
          throw new Error(
            `HTTP 403 Forbidden: UOM pack ${packId} belongs to variant ${existingPack.variantId}`
          );
        }
      }

      const dupName = db
        .prepare(
          `SELECT id FROM variant_uom_packs WHERE variant_id = ? AND uom_name = ? AND id != ? LIMIT 1`
        )
        .get(cleanVariantId, cleanUomName, packId) as { id?: string } | undefined;
      if (dupName?.id) {
        throw new Error(
          `HTTP 409 UOM pack name '${cleanUomName}' already exists for variant ${cleanVariantId}`
        );
      }

      if (cleanBarcode) {
        const dupVar = db
          .prepare(`SELECT id FROM item_variants WHERE barcode = ? LIMIT 1`)
          .get(cleanBarcode) as { id?: string } | undefined;
        if (dupVar?.id) {
          throw new Error(
            `HTTP 409 Barcode '${cleanBarcode}' is already assigned to variant ${dupVar.id}`
          );
        }
        const dupPack = db
          .prepare(
            `SELECT id, variant_id AS variantId FROM variant_uom_packs WHERE barcode = ? AND id != ? LIMIT 1`
          )
          .get(cleanBarcode, packId) as { id?: string; variantId?: string } | undefined;
        if (dupPack?.id) {
          throw new Error(
            `HTTP 409 Barcode '${cleanBarcode}' is already assigned to UOM pack ${dupPack.id}`
          );
        }
      }

      if (input.isDefaultSell) {
        db.prepare(`UPDATE variant_uom_packs SET is_default_sell = 0 WHERE variant_id = ?`).run(
          cleanVariantId
        );
      }
      if (input.isDefaultPurchase) {
        db.prepare(`UPDATE variant_uom_packs SET is_default_purchase = 0 WHERE variant_id = ?`).run(
          cleanVariantId
        );
      }

      db.prepare(
        `INSERT INTO variant_uom_packs (
           id, variant_id, uom_name, conversion_factor_milli, barcode,
           retail_price_satang, contractor_price_satang, wholesale_price_satang,
           can_sell, can_purchase, is_default_sell, is_default_purchase, sort_order, active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           uom_name = excluded.uom_name,
           conversion_factor_milli = excluded.conversion_factor_milli,
           barcode = excluded.barcode,
           retail_price_satang = excluded.retail_price_satang,
           contractor_price_satang = excluded.contractor_price_satang,
           wholesale_price_satang = excluded.wholesale_price_satang,
           can_sell = excluded.can_sell,
           can_purchase = excluded.can_purchase,
           is_default_sell = excluded.is_default_sell,
           is_default_purchase = excluded.is_default_purchase,
           sort_order = excluded.sort_order,
           active = excluded.active`
      ).run(
        packId,
        cleanVariantId,
        cleanUomName,
        factor,
        cleanBarcode,
        retailPrice,
        contractorPrice,
        wholesalePrice,
        input.canSell === false ? 0 : 1,
        input.canPurchase === false ? 0 : 1,
        input.isDefaultSell ? 1 : 0,
        input.isDefaultPurchase ? 1 : 0,
        sortOrder,
        input.active === false ? 0 : 1
      );

      return this.getUomPackByIdOnDb(db, packId)!;
    });
  }

  public async deleteVariantUomPack(packId: string): Promise<void> {
    await this.host.executeWriteImmediate((db) => {
      db.prepare(`UPDATE variant_uom_packs SET active = 0 WHERE id = ?`).run(packId.trim());
    });
  }

  // --------------------------------------------------------------------------
  // 3. 3-Tier & Quantity-Break Pricing + Floor Guard + Bulk Price Update
  // --------------------------------------------------------------------------
  public listVariantPriceTiers(variantId?: string): VariantPriceTierDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT
             id, variant_id AS variantId, uom_pack_id AS uomPackId,
             price_tier AS priceTier, min_qty_milli AS minQtyMilli,
             unit_price_satang AS unitPriceSatang, active
           FROM variant_price_tiers
           WHERE (? IS NULL OR variant_id = ?) AND active = 1
           ORDER BY variant_id ASC, price_tier ASC, min_qty_milli ASC`
        )
        .all(variantId ?? null, variantId ?? null) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        id: String(r.id),
        variantId: String(r.variantId),
        uomPackId: r.uomPackId === null || r.uomPackId === undefined ? null : String(r.uomPackId),
        priceTier: String(r.priceTier) as CustomerPriceTier,
        minQtyMilli: Number(r.minQtyMilli),
        unitPriceSatang: Number(r.unitPriceSatang),
        active: Number(r.active ?? 1) === 1,
      }));
    });
  }

  public async upsertVariantPriceTier(input: {
    id?: string | undefined;
    variantId: string;
    uomPackId?: string | null | undefined;
    priceTier: CustomerPriceTier;
    minQtyMilli: number;
    unitPriceSatang: number;
  }): Promise<VariantPriceTierDto> {
    if (!VALID_PRICE_TIERS.has(input.priceTier)) {
      throw new Error(`HTTP 400 Invalid priceTier: ${String(input.priceTier)}`);
    }
    const minQty = assertPositiveSafeInt(input.minQtyMilli, 'minQtyMilli');
    const unitPrice = assertNonNegativeSafeInt(input.unitPriceSatang, 'unitPriceSatang');
    const cleanVariantId = input.variantId?.trim() ?? '';
    if (!cleanVariantId) {
      throw new Error('HTTP 400 variantId is required');
    }
    const packId = input.uomPackId?.trim() || null;

    return this.host.executeWriteImmediate((db) => {
      const vRow = db
        .prepare(`SELECT id FROM item_variants WHERE id = ?`)
        .get(cleanVariantId) as { id?: string } | undefined;
      if (!vRow?.id) {
        throw new Error(`HTTP 404 Variant not found: ${cleanVariantId}`);
      }
      if (packId) {
        const pRow = db
          .prepare(`SELECT id, variant_id AS variantId FROM variant_uom_packs WHERE id = ?`)
          .get(packId) as { id?: string; variantId?: string } | undefined;
        if (!pRow?.id) {
          throw new Error(`HTTP 404 UOM pack not found: ${packId}`);
        }
        if (pRow.variantId !== cleanVariantId) {
          throw new Error(
            `HTTP 400 UOM pack ${packId} does not belong to variant ${cleanVariantId}`
          );
        }
      }

      const requestedId = input.id?.trim() || null;
      const existingByKey = db
        .prepare(
          `SELECT id, variant_id AS variantId
           FROM variant_price_tiers
           WHERE variant_id = ? AND COALESCE(uom_pack_id, '') = COALESCE(?, '')
             AND price_tier = ? AND min_qty_milli = ?
           LIMIT 1`
        )
        .get(cleanVariantId, packId, input.priceTier, minQty) as
        | { id: string; variantId: string }
        | undefined;
      const existingById = requestedId
        ? (db
            .prepare(`SELECT id, variant_id AS variantId FROM variant_price_tiers WHERE id = ?`)
            .get(requestedId) as { id: string; variantId: string } | undefined)
        : undefined;

      if (existingById && existingById.variantId !== cleanVariantId) {
        throw new Error(
          `HTTP 403 Forbidden: Price tier ${requestedId} belongs to variant ${existingById.variantId}`
        );
      }
      if (existingById && existingByKey && existingById.id !== existingByKey.id) {
        throw new Error(
          `HTTP 409 Price tier rule already exists for (${cleanVariantId}, ${packId ?? 'BASE'}, ${input.priceTier}, ${minQty})`
        );
      }

      let savedId: string;
      if (existingById) {
        savedId = existingById.id;
        db.prepare(
          `UPDATE variant_price_tiers
           SET uom_pack_id = ?, price_tier = ?, min_qty_milli = ?, unit_price_satang = ?, active = 1
           WHERE id = ?`
        ).run(packId, input.priceTier, minQty, unitPrice, savedId);
      } else if (existingByKey) {
        savedId = existingByKey.id;
        db.prepare(
          `UPDATE variant_price_tiers SET unit_price_satang = ?, active = 1 WHERE id = ?`
        ).run(unitPrice, savedId);
      } else {
        savedId = requestedId || `VPT-${randomUUID()}`;
        db.prepare(
          `INSERT INTO variant_price_tiers (
             id, variant_id, uom_pack_id, price_tier, min_qty_milli, unit_price_satang, active
           ) VALUES (?, ?, ?, ?, ?, ?, 1)`
        ).run(savedId, cleanVariantId, packId, input.priceTier, minQty, unitPrice);
      }

      const saved = db
        .prepare(
          `SELECT id, variant_id AS variantId, uom_pack_id AS uomPackId,
                  price_tier AS priceTier, min_qty_milli AS minQtyMilli,
                  unit_price_satang AS unitPriceSatang, active
           FROM variant_price_tiers
           WHERE id = ?`
        )
        .get(savedId) as Record<string, unknown>;

      return {
        id: String(saved.id),
        variantId: String(saved.variantId),
        uomPackId:
          saved.uomPackId === null || saved.uomPackId === undefined
            ? null
            : String(saved.uomPackId),
        priceTier: String(saved.priceTier) as CustomerPriceTier,
        minQtyMilli: Number(saved.minQtyMilli),
        unitPriceSatang: Number(saved.unitPriceSatang),
        active: Number(saved.active ?? 1) === 1,
      };
    });
  }

  public async deleteVariantPriceTier(tierRuleId: string): Promise<void> {
    await this.host.executeWriteImmediate((db) => {
      db.prepare(`DELETE FROM variant_price_tiers WHERE id = ?`).run(tierRuleId.trim());
    });
  }

  /**
   * Resolves authoritative SQLite unit price, conversion factor, base quantity, and MAC floor-price status
   * for a line sold in `CONSTRUCTION` (or any) mode.
   */
  public resolveAuthoritativeConstructionLineOnDb(
    db: DatabaseSync,
    params: {
      outletId: string;
      variantId: string;
      baseVariantUnitName: string;
      baseVariantPriceSatang: number;
      uomPackId?: string | null | undefined;
      soldQtyMilli: number;
      effectivePriceTier: CustomerPriceTier;
    }
  ): {
    uomPack: VariantUomPackDto | null;
    soldUomName: string;
    conversionFactorMilli: number;
    baseQtyMilli: number;
    authoritativeSoldUnitPriceSatang: number;
    spec: VariantConstructionSpecDto | null;
    macMicroBaht: number;
    floorCheck: {
      belowFloor: boolean;
      effectiveBasePriceMicroBaht: number;
      minRequiredBasePriceMicroBaht: number;
    };
  } {
    const soldQtyMilli = assertPositiveSafeInt(params.soldQtyMilli, 'soldQtyMilli');
    let uomPack: VariantUomPackDto | null = null;
    if (params.uomPackId && params.uomPackId.trim()) {
      uomPack = this.getUomPackByIdOnDb(db, params.uomPackId.trim());
      if (!uomPack || !uomPack.active || uomPack.variantId !== params.variantId) {
        throw new Error(
          `HTTP 400 UOM pack '${params.uomPackId}' is invalid or inactive for variant ${params.variantId}`
        );
      }
      if (!uomPack.canSell) {
        throw new Error(
          `HTTP 400 UOM pack '${uomPack.uomName}' is configured for PO purchase only (canSell=false)`
        );
      }
    }

    const conversionFactorMilli = uomPack ? uomPack.conversionFactorMilli : 1_000;
    const soldUomName = uomPack ? uomPack.uomName : params.baseVariantUnitName;
    const baseQtyMilli = convertSoldPackToBaseMilli(soldQtyMilli, conversionFactorMilli);

    // 1. Check highest matching quantity-break rule for (variant, uomPackId, effectivePriceTier)
    //    falling back to RETAIL quantity-break if no tier-specific rule exists and tier === RETAIL
    const tierRow = db
      .prepare(
        `SELECT unit_price_satang AS unitPriceSatang
         FROM variant_price_tiers
         WHERE variant_id = ?
           AND COALESCE(uom_pack_id, '') = COALESCE(?, '')
           AND price_tier = ?
           AND min_qty_milli <= ?
           AND active = 1
         ORDER BY min_qty_milli DESC
         LIMIT 1`
      )
      .get(
        params.variantId,
        uomPack?.id ?? null,
        params.effectivePriceTier,
        soldQtyMilli
      ) as { unitPriceSatang?: number } | undefined;

    let authoritativeSoldUnitPriceSatang: number;
    if (tierRow?.unitPriceSatang !== undefined) {
      authoritativeSoldUnitPriceSatang = Number(tierRow.unitPriceSatang);
    } else if (uomPack) {
      if (params.effectivePriceTier === 'WHOLESALE' && uomPack.wholesalePriceSatang !== null) {
        authoritativeSoldUnitPriceSatang = uomPack.wholesalePriceSatang;
      } else if (
        (params.effectivePriceTier === 'CONTRACTOR' || params.effectivePriceTier === 'WHOLESALE') &&
        uomPack.contractorPriceSatang !== null
      ) {
        authoritativeSoldUnitPriceSatang = uomPack.contractorPriceSatang;
      } else {
        authoritativeSoldUnitPriceSatang = uomPack.retailPriceSatang;
      }
    } else {
      authoritativeSoldUnitPriceSatang = params.baseVariantPriceSatang;
    }

    const spec = this.getVariantConstructionSpecOnDb(db, params.variantId);
    const invRow = db
      .prepare(
        `SELECT COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht, 0) AS macMicro
         FROM item_variants v
         LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?
         WHERE v.id = ?`
      )
      .get(params.outletId, params.variantId) as { macMicro?: number } | undefined;
    const macMicroBaht = Number(invRow?.macMicro ?? 0);

    const floorCheck = isBelowFloorPrice({
      soldUnitPriceSatang: authoritativeSoldUnitPriceSatang,
      conversionFactorMilli,
      macMicroBaht,
      minMarginBps: spec?.minMarginBps ?? 0,
    });

    return {
      uomPack,
      soldUomName,
      conversionFactorMilli,
      baseQtyMilli,
      authoritativeSoldUnitPriceSatang,
      spec,
      macMicroBaht,
      floorCheck,
    };
  }

  public async executeBulkPriceUpdate(
    input: BulkPriceUpdateInput
  ): Promise<BulkPriceUpdateResultDto> {
    if (input.mode !== 'DELTA_SATANG' && input.mode !== 'PERCENT_BPS') {
      throw new Error(`HTTP 400 Invalid bulk price mode: ${String(input.mode)}`);
    }
    const deltaValue = assertSafeInt(input.deltaValue, 'deltaValue');
    if (input.mode === 'PERCENT_BPS' && deltaValue <= -10_000) {
      throw new Error('HTTP 400 Percentage decrease cannot be <= -100% (-10000 bps)');
    }
    const roundStep =
      input.roundToNearestSatang !== undefined
        ? assertNonNegativeSafeInt(input.roundToNearestSatang, 'roundToNearestSatang')
        : 0;
    const targetTiers = new Set<CustomerPriceTier>(
      input.applyToTiers && input.applyToTiers.length > 0
        ? input.applyToTiers
        : ['RETAIL', 'CONTRACTOR', 'WHOLESALE']
    );
    const dryRun = Boolean(input.dryRun);
    const cleanCategoryId = input.categoryId?.trim() || null;
    const cleanBrand = input.brand?.trim() || null;

    return this.host.executeWriteImmediate((db) => {
      const variants = db
        .prepare(
          `SELECT v.id, v.sku, v.variant_name AS variantName, v.price_satang AS priceSatang,
                  i.name AS itemName
           FROM item_variants v
           JOIN items i ON i.id = v.item_id
           LEFT JOIN categories c ON c.id = i.category_id
           LEFT JOIN variant_construction_specs cs ON cs.variant_id = v.id
           WHERE v.active = 1 AND i.active = 1
             AND COALESCE(i.category_id, '') NOT IN ('CAT-CAFE', 'CAT-RAW')
             AND UPPER(COALESCE(c.kitchen_station, 'NONE')) NOT IN ('BAR', 'MAIN', 'PREP')
             AND v.id NOT LIKE 'VAR-RET-%'
             AND v.id NOT IN ('VAR-LA-WATER', 'VAR-LA-BEER', 'VAR-LA-PORK')
             AND (? IS NULL OR i.category_id = ?)
             AND (? IS NULL OR LOWER(COALESCE(cs.brand, '')) = LOWER(?))
           ORDER BY i.name ASC, v.sku ASC`
        )
        .all(cleanCategoryId, cleanCategoryId, cleanBrand, cleanBrand) as Array<{
        id: string;
        sku: string;
        variantName: string;
        priceSatang: number;
        itemName: string;
      }>;

      const lines: BulkPriceUpdateLineDto[] = [];
      const updateVarStmt = db.prepare(`UPDATE item_variants SET price_satang = ? WHERE id = ?`);
      const getPacksStmt = db.prepare(
        `SELECT id, conversion_factor_milli AS conversionFactorMilli,
                retail_price_satang AS retailPriceSatang,
                contractor_price_satang AS contractorPriceSatang,
                wholesale_price_satang AS wholesalePriceSatang
         FROM variant_uom_packs WHERE variant_id = ? AND active = 1`
      );
      const updatePackStmt = db.prepare(
        `UPDATE variant_uom_packs
         SET retail_price_satang = ?, contractor_price_satang = ?, wholesale_price_satang = ?
         WHERE id = ?`
      );
      const getTiersStmt = db.prepare(
        `SELECT vt.id, vt.price_tier AS priceTier, vt.unit_price_satang AS unitPriceSatang,
                COALESCE(p.conversion_factor_milli, 1000) AS conversionFactorMilli
         FROM variant_price_tiers vt
         LEFT JOIN variant_uom_packs p ON p.id = vt.uom_pack_id
         WHERE vt.variant_id = ? AND vt.active = 1`
      );
      const updateTierStmt = db.prepare(
        `UPDATE variant_price_tiers SET unit_price_satang = ? WHERE id = ?`
      );

      for (const v of variants) {
        const oldRetail = Number(v.priceSatang);
        const newRetail = targetTiers.has('RETAIL')
          ? applyBulkDeltaSatang(oldRetail, input.mode, deltaValue, roundStep)
          : oldRetail;

        if (!dryRun && targetTiers.has('RETAIL')) {
          updateVarStmt.run(newRetail, v.id);
        }

        const packs = getPacksStmt.all(v.id) as Array<{
          id: string;
          conversionFactorMilli: number;
          retailPriceSatang: number;
          contractorPriceSatang: number | null;
          wholesalePriceSatang: number | null;
        }>;
        for (const p of packs) {
          const packDelta =
            input.mode === 'DELTA_SATANG'
              ? toSafeFixedPointNumber(
                  roundDivBigInt(
                    BigInt(deltaValue) * BigInt(Number(p.conversionFactorMilli || 1000)),
                    1000n
                  )
                )
              : deltaValue;
          const nextPackRetail = targetTiers.has('RETAIL')
            ? applyBulkDeltaSatang(Number(p.retailPriceSatang), input.mode, packDelta, roundStep)
            : Number(p.retailPriceSatang);
          const nextPackContractor =
            p.contractorPriceSatang === null
              ? null
              : targetTiers.has('CONTRACTOR')
                ? applyBulkDeltaSatang(
                    Number(p.contractorPriceSatang),
                    input.mode,
                    packDelta,
                    roundStep
                  )
                : Number(p.contractorPriceSatang);
          const nextPackWholesale =
            p.wholesalePriceSatang === null
              ? null
              : targetTiers.has('WHOLESALE')
                ? applyBulkDeltaSatang(
                    Number(p.wholesalePriceSatang),
                    input.mode,
                    packDelta,
                    roundStep
                  )
                : Number(p.wholesalePriceSatang);

          if (!dryRun) {
            updatePackStmt.run(nextPackRetail, nextPackContractor, nextPackWholesale, p.id);
          }
        }

        const tierRules = getTiersStmt.all(v.id) as Array<{
          id: string;
          priceTier: CustomerPriceTier;
          unitPriceSatang: number;
          conversionFactorMilli: number;
        }>;
        let updatedTierRulesCount = 0;
        for (const tr of tierRules) {
          if (!targetTiers.has(tr.priceTier)) continue;
          updatedTierRulesCount++;
          if (!dryRun) {
            const tierDelta =
              input.mode === 'DELTA_SATANG'
                ? toSafeFixedPointNumber(
                    roundDivBigInt(
                      BigInt(deltaValue) * BigInt(Number(tr.conversionFactorMilli || 1000)),
                      1000n
                    )
                  )
                : deltaValue;
            const nextTierPrice = applyBulkDeltaSatang(
              Number(tr.unitPriceSatang),
              input.mode,
              tierDelta,
              roundStep
            );
            updateTierStmt.run(nextTierPrice, tr.id);
          }
        }

        lines.push({
          variantId: v.id,
          sku: v.sku,
          itemName: v.itemName,
          variantName: v.variantName,
          oldRetailSatang: oldRetail,
          newRetailSatang: newRetail,
          updatedPacksCount: packs.length,
          updatedTierRulesCount,
        });
      }

      if (!dryRun && lines.length > 0) {
        db.prepare(
          `INSERT INTO security_audit_logs (
             event_type, actor_user_id, target_key, old_value_redacted, new_value_redacted
           ) VALUES ('BULK_PRICE_UPDATED', ?, ?, ?, ?)`
        ).run(
          input.performedByUserId ?? 'USR-OWNER-01',
          cleanCategoryId ?? cleanBrand ?? 'ALL_CATALOG',
          `${input.mode}:${deltaValue}`,
          `updatedVariants=${lines.length}`
        );
      }

      return {
        dryRun,
        updatedVariantsCount: lines.length,
        lines,
      };
    });
  }

  // --------------------------------------------------------------------------
  // 4. Customers & Multi-Site Contractor Projects (`customers`, `customer_projects`)
  // --------------------------------------------------------------------------
  public mapCustomerRow(r: Record<string, unknown>): CustomerDto {
    return {
      id: String(r.id),
      customerCode: String(r.customerCode),
      name: String(r.name),
      contactPerson: String(r.contactPerson ?? ''),
      phone: String(r.phone ?? ''),
      taxId: String(r.taxId ?? ''),
      branchCode: String(r.branchCode ?? '00000'),
      billingAddress: String(r.billingAddress ?? ''),
      defaultSiteAddress: String(r.defaultSiteAddress ?? ''),
      priceTier: VALID_PRICE_TIERS.has(String(r.priceTier) as CustomerPriceTier)
        ? (String(r.priceTier) as CustomerPriceTier)
        : 'RETAIL',
      creditEnabled: Number(r.creditEnabled ?? 0) === 1,
      creditLimitSatang: Number(r.creditLimitSatang ?? 0),
      paymentTermDays: Number(r.paymentTermDays ?? 30),
      notes: String(r.notes ?? ''),
      active: Number(r.active ?? 1) === 1,
      createdAt: String(r.createdAt ?? ''),
      updatedAt: String(r.updatedAt ?? ''),
    };
  }

  public getCustomerByIdOnDb(db: DatabaseSync, customerId: string): CustomerDto | null {
    const row = db
      .prepare(
        `SELECT
           id, customer_code AS customerCode, name, contact_person AS contactPerson,
           phone, tax_id AS taxId, branch_code AS branchCode,
           billing_address AS billingAddress, default_site_address AS defaultSiteAddress,
           price_tier AS priceTier, credit_enabled AS creditEnabled,
           credit_limit_satang AS creditLimitSatang, payment_term_days AS paymentTermDays,
           notes, active, created_at AS createdAt, updated_at AS updatedAt
         FROM customers WHERE id = ?`
      )
      .get(customerId) as Record<string, unknown> | undefined;
    return row ? this.mapCustomerRow(row) : null;
  }

  public listCustomers(search?: string, includeInactive = false): CustomerDto[] {
    const q = search?.trim() ? `%${search.trim()}%` : null;
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT
             id, customer_code AS customerCode, name, contact_person AS contactPerson,
             phone, tax_id AS taxId, branch_code AS branchCode,
             billing_address AS billingAddress, default_site_address AS defaultSiteAddress,
             price_tier AS priceTier, credit_enabled AS creditEnabled,
             credit_limit_satang AS creditLimitSatang, payment_term_days AS paymentTermDays,
             notes, active, created_at AS createdAt, updated_at AS updatedAt
           FROM customers
           WHERE (? = 1 OR active = 1)
             AND (? IS NULL OR name LIKE ? OR customer_code LIKE ? OR phone LIKE ? OR tax_id LIKE ?)
           ORDER BY name ASC, customer_code ASC`
        )
        .all(includeInactive ? 1 : 0, q, q, q, q, q) as Array<Record<string, unknown>>;
      return rows.map((r) => this.mapCustomerRow(r));
    });
  }

  public async upsertCustomer(input: {
    id?: string | undefined;
    customerCode?: string | undefined;
    name: string;
    contactPerson?: string | undefined;
    phone?: string | undefined;
    taxId?: string | undefined;
    branchCode?: string | undefined;
    billingAddress?: string | undefined;
    defaultSiteAddress?: string | undefined;
    priceTier?: CustomerPriceTier | undefined;
    creditEnabled?: boolean | undefined;
    creditLimitSatang?: number | undefined;
    paymentTermDays?: number | undefined;
    notes?: string | undefined;
    active?: boolean | undefined;
  }): Promise<CustomerDto> {
    const cleanName = input.name?.trim() ?? '';
    if (!cleanName) {
      throw new Error('HTTP 400 Customer name is required');
    }
    const priceTier = input.priceTier ?? 'RETAIL';
    if (!VALID_PRICE_TIERS.has(priceTier)) {
      throw new Error(`HTTP 400 Invalid priceTier: ${String(priceTier)}`);
    }
    const creditLimitSatang =
      input.creditLimitSatang !== undefined
        ? assertNonNegativeSafeInt(input.creditLimitSatang, 'creditLimitSatang')
        : 0;
    const paymentTermDays =
      input.paymentTermDays !== undefined
        ? assertNonNegativeSafeInt(input.paymentTermDays, 'paymentTermDays')
        : 30;

    return this.host.executeWriteImmediate((db) => {
      const id = input.id?.trim() || `CUST-${randomUUID()}`;
      let code = input.customerCode?.trim() || '';
      if (!code) {
        const existing = db
          .prepare(`SELECT customer_code AS code FROM customers WHERE id = ?`)
          .get(id) as { code?: string } | undefined;
        if (existing?.code) {
          code = existing.code;
        } else {
          const cntRow = db.prepare(`SELECT COUNT(*) AS cnt FROM customers`).get() as {
            cnt: number;
          };
          let seq = Number(cntRow.cnt) + 1;
          while (true) {
            const candidate = `C-${String(seq).padStart(4, '0')}`;
            const dup = db
              .prepare(`SELECT 1 FROM customers WHERE customer_code = ? LIMIT 1`)
              .get(candidate);
            if (!dup) {
              code = candidate;
              break;
            }
            seq++;
          }
        }
      }

      db.prepare(
        `INSERT INTO customers (
           id, customer_code, name, contact_person, phone, tax_id, branch_code,
           billing_address, default_site_address, price_tier, credit_enabled,
           credit_limit_satang, payment_term_days, notes, active, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(id) DO UPDATE SET
           customer_code = excluded.customer_code,
           name = excluded.name,
           contact_person = excluded.contact_person,
           phone = excluded.phone,
           tax_id = excluded.tax_id,
           branch_code = excluded.branch_code,
           billing_address = excluded.billing_address,
           default_site_address = excluded.default_site_address,
           price_tier = excluded.price_tier,
           credit_enabled = excluded.credit_enabled,
           credit_limit_satang = excluded.credit_limit_satang,
           payment_term_days = excluded.payment_term_days,
           notes = excluded.notes,
           active = excluded.active,
           updated_at = excluded.updated_at`
      ).run(
        id,
        code,
        cleanName,
        input.contactPerson?.trim() ?? '',
        input.phone?.trim() ?? '',
        input.taxId?.trim() ?? '',
        input.branchCode?.trim() || '00000',
        input.billingAddress?.trim() ?? '',
        input.defaultSiteAddress?.trim() ?? '',
        priceTier,
        input.creditEnabled ? 1 : 0,
        creditLimitSatang,
        paymentTermDays,
        input.notes?.trim() ?? '',
        input.active === false ? 0 : 1
      );

      return this.getCustomerByIdOnDb(db, id)!;
    });
  }

  public getCustomerProjectByIdOnDb(
    db: DatabaseSync,
    projectId: string
  ): CustomerProjectDto | null {
    const r = db
      .prepare(
        `SELECT
           id, customer_id AS customerId, project_code AS projectCode,
           project_name AS projectName, site_address AS siteAddress,
           site_contact_name AS siteContactName, site_contact_phone AS siteContactPhone,
           project_budget_satang AS projectBudgetSatang, active, created_at AS createdAt
         FROM customer_projects WHERE id = ?`
      )
      .get(projectId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      customerId: String(r.customerId),
      projectCode: String(r.projectCode),
      projectName: String(r.projectName),
      siteAddress: String(r.siteAddress ?? ''),
      siteContactName: String(r.siteContactName ?? ''),
      siteContactPhone: String(r.siteContactPhone ?? ''),
      projectBudgetSatang: Number(r.projectBudgetSatang ?? 0),
      active: Number(r.active ?? 1) === 1,
      createdAt: String(r.createdAt ?? ''),
    };
  }

  public listCustomerProjects(customerId?: string, includeInactive = false): CustomerProjectDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT
             id, customer_id AS customerId, project_code AS projectCode,
             project_name AS projectName, site_address AS siteAddress,
             site_contact_name AS siteContactName, site_contact_phone AS siteContactPhone,
             project_budget_satang AS projectBudgetSatang, active, created_at AS createdAt
           FROM customer_projects
           WHERE (? IS NULL OR customer_id = ?)
             AND (? = 1 OR active = 1)
           ORDER BY project_code ASC, project_name ASC`
        )
        .all(customerId ?? null, customerId ?? null, includeInactive ? 1 : 0) as Array<
        Record<string, unknown>
      >;
      return rows.map((r) => ({
        id: String(r.id),
        customerId: String(r.customerId),
        projectCode: String(r.projectCode),
        projectName: String(r.projectName),
        siteAddress: String(r.siteAddress ?? ''),
        siteContactName: String(r.siteContactName ?? ''),
        siteContactPhone: String(r.siteContactPhone ?? ''),
        projectBudgetSatang: Number(r.projectBudgetSatang ?? 0),
        active: Number(r.active ?? 1) === 1,
        createdAt: String(r.createdAt ?? ''),
      }));
    });
  }

  public async upsertCustomerProject(input: {
    id?: string | undefined;
    customerId: string;
    projectCode?: string | undefined;
    projectName: string;
    siteAddress?: string | undefined;
    siteContactName?: string | undefined;
    siteContactPhone?: string | undefined;
    projectBudgetSatang?: number | undefined;
    active?: boolean | undefined;
  }): Promise<CustomerProjectDto> {
    const cleanName = input.projectName?.trim() ?? '';
    if (!input.customerId?.trim() || !cleanName) {
      throw new Error('HTTP 400 customerId and projectName are required');
    }
    const budgetSatang =
      input.projectBudgetSatang !== undefined
        ? assertNonNegativeSafeInt(input.projectBudgetSatang, 'projectBudgetSatang')
        : 0;

    return this.host.executeWriteImmediate((db) => {
      const cust = this.getCustomerByIdOnDb(db, input.customerId.trim());
      if (!cust) {
        throw new Error(`HTTP 404 Customer not found: ${input.customerId}`);
      }
      const id = input.id?.trim() || `PRJ-${randomUUID()}`;
      const existingPrj = input.id?.trim()
        ? (db
            .prepare(
              `SELECT id, customer_id AS customerId, project_code AS projectCode
               FROM customer_projects WHERE id = ?`
            )
            .get(id) as { id?: string; customerId?: string; projectCode?: string } | undefined)
        : undefined;
      if (existingPrj?.id && existingPrj.customerId !== cust.id) {
        throw new Error(
          `HTTP 403 Forbidden: Project ${id} belongs to customer ${existingPrj.customerId}`
        );
      }

      let code = input.projectCode?.trim() || existingPrj?.projectCode || '';
      if (!code) {
        const cntRow = db
          .prepare(`SELECT COUNT(*) AS cnt FROM customer_projects WHERE customer_id = ?`)
          .get(cust.id) as { cnt: number };
        let seq = Number(cntRow.cnt) + 1;
        while (seq < 10_000) {
          const candidate = `SITE-${String(seq).padStart(2, '0')}`;
          const dup = db
            .prepare(
              `SELECT id FROM customer_projects WHERE customer_id = ? AND project_code = ? AND id != ? LIMIT 1`
            )
            .get(cust.id, candidate, id) as { id?: string } | undefined;
          if (!dup?.id) {
            code = candidate;
            break;
          }
          seq += 1;
        }
        if (!code) code = `SITE-${randomUUID().slice(0, 6).toUpperCase()}`;
      }

      db.prepare(
        `INSERT INTO customer_projects (
           id, customer_id, project_code, project_name, site_address,
           site_contact_name, site_contact_phone, project_budget_satang, active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           project_code = excluded.project_code,
           project_name = excluded.project_name,
           site_address = excluded.site_address,
           site_contact_name = excluded.site_contact_name,
           site_contact_phone = excluded.site_contact_phone,
           project_budget_satang = excluded.project_budget_satang,
           active = excluded.active`
      ).run(
        id,
        cust.id,
        code,
        cleanName,
        input.siteAddress?.trim() || cust.defaultSiteAddress,
        input.siteContactName?.trim() || cust.contactPerson,
        input.siteContactPhone?.trim() || cust.phone,
        budgetSatang,
        input.active === false ? 0 : 1
      );

      return this.getCustomerProjectByIdOnDb(db, id)!;
    });
  }

  public getCustomerArSummaryOnDb(db: DatabaseSync, customerId: string): CustomerArSummaryDto {
    const customer = this.getCustomerByIdOnDb(db, customerId);
    if (!customer) {
      throw new Error(`HTTP 404 Customer not found: ${customerId}`);
    }
    const fiscal = this.host.getFiscalConfigOnDb(db);
    const todayYmd = formatDateInTimeZoneYyyyMmDd(
      new Date(),
      getStoreTimeZone(fiscal.countryCode)
    );

    const projects = db
      .prepare(
        `SELECT id FROM customer_projects WHERE customer_id = ? AND active = 1 ORDER BY project_code ASC`
      )
      .all(customerId) as Array<{ id: string }>;

    const invAgg = db
      .prepare(
        `SELECT
           COUNT(*) AS openCount,
           COALESCE(SUM(balance_satang), 0) AS unpaidBalance,
           COALESCE(SUM(CASE WHEN substr(due_date_iso, 1, 10) < ? THEN 1 ELSE 0 END), 0) AS overdueCount,
           COALESCE(SUM(CASE WHEN substr(due_date_iso, 1, 10) < ? THEN balance_satang ELSE 0 END), 0) AS overdueBalance
         FROM ar_invoices
         WHERE customer_id = ? AND status IN ('OPEN', 'PARTIAL') AND balance_satang > 0`
      )
      .get(todayYmd, todayYmd, customerId) as {
      openCount: number;
      unpaidBalance: number;
      overdueCount: number;
      overdueBalance: number;
    };

    const totalUnpaidBalanceSatang = Number(invAgg.unpaidBalance ?? 0);
    const availableCreditSatang = Math.max(0, customer.creditLimitSatang - totalUnpaidBalanceSatang);
    return {
      customer,
      projects: projects
        .map((p) => this.getCustomerProjectByIdOnDb(db, p.id))
        .filter((p): p is CustomerProjectDto => p !== null),
      openInvoicesCount: Number(invAgg.openCount ?? 0),
      overdueInvoicesCount: Number(invAgg.overdueCount ?? 0),
      totalUnpaidBalanceSatang,
      overdueBalanceSatang: Number(invAgg.overdueBalance ?? 0),
      availableCreditSatang,
      isOverCreditLimit:
        customer.creditLimitSatang > 0 && totalUnpaidBalanceSatang > customer.creditLimitSatang,
    };
  }

  public getCustomerArSummary(customerId: string): CustomerArSummaryDto {
    return this.host.executeRead((db) => this.getCustomerArSummaryOnDb(db, customerId));
  }

  // --------------------------------------------------------------------------
  // 5. Material Estimator, Serial/Lot/Tint Search & Pending Pickup Helper
  // --------------------------------------------------------------------------
  public estimateMaterialQuantity(params: {
    variantId: string;
    areaSqmMilli: number;
    wasteBps?: number | undefined;
    coverageMilliOverride?: number | undefined;
  }): MaterialEstimatorResultDto {
    if (typeof params.variantId !== 'string' || !params.variantId.trim()) {
      throw new Error('HTTP 400 variantId is required');
    }
    const cleanVariantId = params.variantId.trim();
    const overrideCoverage =
      params.coverageMilliOverride !== undefined
        ? assertPositiveSafeInt(params.coverageMilliOverride, 'coverageMilliOverride')
        : undefined;
    return this.host.executeRead((db) => {
      const spec = this.getVariantConstructionSpecOnDb(db, cleanVariantId);
      const coverageMilliPerUnit = overrideCoverage ?? (spec?.coverageMilliPerUnit ?? 0);
      if (coverageMilliPerUnit <= 0) {
        throw new Error(
          `HTTP 400 Variant ${cleanVariantId} has no coverageMilliPerUnit configured for area estimation`
        );
      }
      return estimatePacksForArea({
        areaSqmMilli: params.areaSqmMilli,
        wasteBps: params.wasteBps ?? 500,
        coverageMilliPerUnit,
      });
    });
  }

  public searchSerialLotOrTintHistory(
    outletId = 'OUTLET-HQ',
    query = '',
    limit = 50
  ): Array<{
    salesOrderId: string;
    receiptNumber: string;
    abbTaxInvoiceNo: string | null;
    createdAt: string;
    customerName: string;
    variantId: string;
    sku: string;
    itemName: string;
    soldUomName: string;
    soldQtyMilli: number;
    serialOrLotTag: string;
    warrantyUntilIso: string | null;
    tintFormulaCode: string;
    cutInstructions: string;
  }> {
    const clean = query.trim();
    const likePattern = clean ? `%${clean}%` : '%';
    const clampedLimit = Math.max(1, Math.min(200, limit));
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT
             so.id AS salesOrderId,
             so.receipt_number AS receiptNumber,
             COALESCE(cm.full_tax_invoice_no, so.abb_tax_invoice_no) AS abbTaxInvoiceNo,
             so.created_at AS createdAt,
             COALESCE(cm.customer_name_snapshot, '') AS customerName,
             soi.variant_id AS variantId,
             v.sku,
             i.name AS itemName,
             um.sold_uom_name AS soldUomName,
             um.sold_qty_milli AS soldQtyMilli,
             um.serial_or_lot_tag AS serialOrLotTag,
             um.warranty_until_iso AS warrantyUntilIso,
             um.tint_formula_code AS tintFormulaCode,
             um.cut_instructions AS cutInstructions
           FROM sales_order_item_uom_meta um
           JOIN sales_order_items soi ON soi.id = um.sales_order_item_id
           JOIN sales_orders so ON so.id = soi.sales_order_id
           JOIN item_variants v ON v.id = soi.variant_id
           JOIN items i ON i.id = v.item_id
           LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
           WHERE so.outlet_id = ?
             AND so.status = 'COMPLETED'
             AND (um.serial_or_lot_tag != '' OR um.tint_formula_code != '')
             AND (
               um.serial_or_lot_tag LIKE ?
               OR um.tint_formula_code LIKE ?
               OR COALESCE(cm.customer_name_snapshot, '') LIKE ?
               OR so.receipt_number LIKE ?
             )
           ORDER BY so.created_at DESC
           LIMIT ?`
        )
        .all(outletId, likePattern, likePattern, likePattern, likePattern, clampedLimit) as Array<
        Record<string, unknown>
      >;
      return rows.map((r) => ({
        salesOrderId: String(r.salesOrderId),
        receiptNumber: String(r.receiptNumber),
        abbTaxInvoiceNo:
          r.abbTaxInvoiceNo === null || r.abbTaxInvoiceNo === undefined
            ? null
            : String(r.abbTaxInvoiceNo),
        createdAt: String(r.createdAt),
        customerName: String(r.customerName ?? ''),
        variantId: String(r.variantId),
        sku: String(r.sku),
        itemName: String(r.itemName),
        soldUomName: String(r.soldUomName),
        soldQtyMilli: Number(r.soldQtyMilli),
        serialOrLotTag: String(r.serialOrLotTag ?? ''),
        warrantyUntilIso:
          r.warrantyUntilIso === null || r.warrantyUntilIso === undefined
            ? null
            : String(r.warrantyUntilIso),
        tintFormulaCode: String(r.tintFormulaCode ?? ''),
        cutInstructions: String(r.cutInstructions ?? ''),
      }));
    });
  }

  /**
   * Computes undelivered quantities across COMPLETED construction orders (`orderedBase - netReturnedBase - deliveredBase > 0`)
   * so Physical Stocktake can display `ของฝากลูกค้ารอรับ` alongside `in_stock_milli`!
   */
  public listPendingCustomerPickupsByVariant(
    outletId = 'OUTLET-HQ'
  ): VariantPendingCustomerPickupDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT
             soi.variant_id AS variantId,
             so.id AS salesOrderId,
             soi.quantity_milli AS orderedBaseQtyMilli,
             COALESCE((
               SELECT SUM(CASE WHEN sr.entry_kind = 'REVERSAL' THEN -sri.returned_base_qty_milli ELSE sri.returned_base_qty_milli END)
               FROM sales_return_items sri
               JOIN sales_returns sr ON sr.id = sri.sales_return_id
               WHERE sri.sales_order_item_id = soi.id
             ), 0) AS netReturnedBaseQtyMilli,
             COALESCE((
               SELECT SUM(doi.delivered_base_qty_milli)
               FROM delivery_order_items doi
               JOIN delivery_orders dord ON dord.id = doi.delivery_order_id
               WHERE doi.sales_order_item_id = soi.id
                 AND dord.status != 'CANCELLED'
             ), 0) AS deliveredBaseQtyMilli
           FROM sales_order_items soi
           JOIN sales_orders so ON so.id = soi.sales_order_id
           JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
           WHERE so.outlet_id = ? AND so.status = 'COMPLETED'`
        )
        .all(outletId) as Array<{
        variantId: string;
        salesOrderId: string;
        orderedBaseQtyMilli: number;
        netReturnedBaseQtyMilli: number;
        deliveredBaseQtyMilli: number;
      }>;

      const byVariant = new Map<string, { pendingBaseQtyMilli: number; orders: Set<string> }>();
      for (const r of rows) {
        const rem = Math.max(
          0,
          Number(r.orderedBaseQtyMilli) -
            Number(r.netReturnedBaseQtyMilli) -
            Number(r.deliveredBaseQtyMilli)
        );
        if (rem <= 0) continue;
        const cur = byVariant.get(r.variantId) ?? { pendingBaseQtyMilli: 0, orders: new Set() };
        cur.pendingBaseQtyMilli += rem;
        cur.orders.add(r.salesOrderId);
        byVariant.set(r.variantId, cur);
      }

      return Array.from(byVariant.entries()).map(([variantId, agg]) => ({
        variantId,
        pendingBaseQtyMilli: agg.pendingBaseQtyMilli,
        ordersCount: agg.orders.size,
      }));
    });
  }
}
