/**
 * RUBE-STOCK-POS v3.1 Server-Side RBAC & Blind-Drop Sanitizers
 *
 * Enforces True Blind Drop and MAC/COGS redaction at the HTTP API boundary (BUG-08):
 * - Non-OWNER/MANAGER roles (e.g. CASHIER) NEVER receive `expectedCashSatang`,
 *   `expectedCashAfterSatang`, or `cashSalesSatang` for any `OPEN` shift.
 * - Non-OWNER/MANAGER roles NEVER receive unit costs (`averageCostMicroBaht`,
 *   `defaultPurchaseCostMicroBaht`), `totalCogsMicroBaht`, `valuationReport`, or `marginReport`.
 */

import type { StaffUserDto } from '../../../core-engine/src/runtime/sqlite-engine.ts';

export function canViewSensitiveFinancials(sessionUser: StaffUserDto | null): boolean {
  return !sessionUser || sessionUser.role === 'OWNER' || sessionUser.role === 'MANAGER';
}

export function sanitizeShiftForRole<
  T extends { status: string; expectedCashSatang: number }
>(
  shift: T | null,
  sessionUser: StaffUserDto | null
): (Omit<T, 'expectedCashSatang'> & { expectedCashSatang: number | null; expectedCashRedacted?: boolean }) | null {
  if (!shift) return null;
  if (shift.status === 'OPEN' && !canViewSensitiveFinancials(sessionUser)) {
    return {
      ...shift,
      expectedCashSatang: null,
      expectedCashRedacted: true,
    };
  }
  return shift;
}

export function sanitizeDrawerMovementForRole<
  T extends { expectedCashAfterSatang: number }
>(
  movement: T,
  isShiftOpen: boolean,
  sessionUser: StaffUserDto | null
): Omit<T, 'expectedCashAfterSatang'> & { expectedCashAfterSatang: number | null; expectedCashRedacted?: boolean } {
  if (isShiftOpen && !canViewSensitiveFinancials(sessionUser)) {
    return {
      ...movement,
      expectedCashAfterSatang: null,
      expectedCashRedacted: true,
    };
  }
  return movement;
}

export function sanitizeDrawerMovementsForRole<
  T extends { expectedCashAfterSatang: number }
>(
  movements: readonly T[],
  isShiftOpen: boolean,
  sessionUser: StaffUserDto | null
): Array<
  Omit<T, 'expectedCashAfterSatang'> & {
    expectedCashAfterSatang: number | null;
    expectedCashRedacted?: boolean;
  }
> {
  if (!isShiftOpen || canViewSensitiveFinancials(sessionUser)) {
    return [...movements];
  }
  return movements.map((m) => ({
    ...m,
    expectedCashAfterSatang: null,
    expectedCashRedacted: true,
  }));
}

export function sanitizeCatalogForRole<
  T extends { averageCostMicroBaht: number; defaultPurchaseCostMicroBaht?: number }
>(
  items: readonly T[],
  sessionUser: StaffUserDto | null
): Array<
  Omit<T, 'averageCostMicroBaht' | 'defaultPurchaseCostMicroBaht'> & {
    averageCostMicroBaht: number | null;
    defaultPurchaseCostMicroBaht?: number | null;
  }
> {
  if (canViewSensitiveFinancials(sessionUser)) {
    return [...items];
  }
  return items.map((item) => {
    const out: Record<string, unknown> = {
      ...item,
      averageCostMicroBaht: null,
    };
    if ('defaultPurchaseCostMicroBaht' in item) {
      out.defaultPurchaseCostMicroBaht = null;
    }
    return out as Omit<T, 'averageCostMicroBaht' | 'defaultPurchaseCostMicroBaht'> & {
      averageCostMicroBaht: number | null;
      defaultPurchaseCostMicroBaht?: number | null;
    };
  });
}

export function sanitizeRecentOrdersForRole<
  T extends { totalCogsMicroBaht: number }
>(
  orders: readonly T[],
  sessionUser: StaffUserDto | null
): Array<Omit<T, 'totalCogsMicroBaht'> & { totalCogsMicroBaht: number | null }> {
  if (canViewSensitiveFinancials(sessionUser)) {
    return [...orders];
  }
  return orders.map((order) => ({
    ...order,
    totalCogsMicroBaht: null,
  }));
}

export function sanitizeSalesOrderForRole<
  T extends {
    totalCogsMicroBaht?: number | null;
    totalCogsMicroBahtString?: string | null;
    lines?: ReadonlyArray<{ lineCogsMicroBaht?: number | null } & Record<string, unknown>>;
    stockDeductions?: ReadonlyArray<
      { unitCostMicroBaht?: number | null; lineCogsMicroBaht?: number | null } & Record<string, unknown>
    >;
  }
>(order: T, sessionUser: StaffUserDto | null): T {
  if (canViewSensitiveFinancials(sessionUser)) {
    return order;
  }
  return {
    ...order,
    totalCogsMicroBaht: null,
    ...('totalCogsMicroBahtString' in order ? { totalCogsMicroBahtString: null } : {}),
    ...(Array.isArray(order.lines)
      ? {
          lines: order.lines.map((line) => ({
            ...line,
            lineCogsMicroBaht: null,
          })),
        }
      : {}),
    ...(Array.isArray(order.stockDeductions)
      ? {
          stockDeductions: order.stockDeductions.map((ded) => ({
            ...ded,
            unitCostMicroBaht: null,
            lineCogsMicroBaht: null,
          })),
        }
      : {}),
  };
}

export function sanitizeZReportForRole(
  zReport: Record<string, unknown> | null,
  sessionUser: StaffUserDto | null
): Record<string, unknown> | null {
  if (!zReport) return null;
  if (zReport.status === 'OPEN' && !canViewSensitiveFinancials(sessionUser)) {
    return {
      ...zReport,
      expectedCashSatang: null,
      expectedCashFormatted: null,
      cashSalesSatang: null,
      cashSalesFormatted: null,
      fxCashSummary: undefined,
      expectedCashRedacted: true,
    };
  }
  return zReport;
}

export type RedactedSalesReturn<
  T extends { items: ReadonlyArray<{ restoredCogsMicroBaht: number }> }
> = Omit<T, 'items'> & {
  items: Array<
    Omit<T['items'][number], 'restoredCogsMicroBaht'> & {
      restoredCogsMicroBaht: number | null;
    }
  >;
};

export function sanitizeSalesReturnForRole<
  T extends { items: ReadonlyArray<{ restoredCogsMicroBaht: number }> }
>(
  salesReturn: T | null,
  sessionUser: StaffUserDto | null
): RedactedSalesReturn<T> | null {
  if (!salesReturn) return null;
  if (canViewSensitiveFinancials(sessionUser)) {
    return {
      ...salesReturn,
      items: salesReturn.items.map((item) => ({ ...item })),
    } as unknown as RedactedSalesReturn<T>;
  }
  return {
    ...salesReturn,
    items: salesReturn.items.map((item) => ({
      ...item,
      restoredCogsMicroBaht: null,
    })),
  } as unknown as RedactedSalesReturn<T>;
}

export function sanitizeSalesReturnsForRole<
  T extends { items: ReadonlyArray<{ restoredCogsMicroBaht: number }> }
>(
  salesReturns: readonly T[],
  sessionUser: StaffUserDto | null
): Array<RedactedSalesReturn<T>> {
  return salesReturns.map((sr) => sanitizeSalesReturnForRole(sr, sessionUser)!);
}
