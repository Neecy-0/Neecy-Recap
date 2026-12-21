/**
 * Adaptive balanced serpentine row planner for Continuity Flow (CON-CF-018 Section 12).
 *
 * Locked examples verified:
 * - 9  -> [3, 3, 3]
 * - 10 -> [4, 3, 3]
 * - 11 -> [4, 3, 4]
 * - 12 -> [4, 4, 4] (4 cols x 3 rows, NOT 3 x 4)
 * - 16 -> [4, 4, 4, 4]
 *
 * Max periods per row: 5.
 * Prefers 3 rows when periodCount is between 6 and 15 (balanced outer-first remainder distribution).
 */
export function planSerpentineRowCounts(periodCount: number): number[] {
  const n = Math.max(0, Math.floor(periodCount));
  if (n === 0) return [];
  if (n <= 5) return [n];

  let rowCount: number;
  if (n <= 15) {
    // Prefer 3 rows whenever balanced and each row <= 5
    rowCount = 3;
  } else {
    rowCount = Math.ceil(n / 5);
  }

  const base = Math.floor(n / rowCount);
  const rem = n - base * rowCount;
  const counts = Array<number>(rowCount).fill(base);

  // Outer-first remainder placement guarantees:
  // 10 (base=3, rem=1) -> [4, 3, 3]
  // 11 (base=3, rem=2) -> [4, 3, 4]
  // 14 (base=4, rem=2) -> [5, 4, 5]
  let left = 0;
  let right = rowCount - 1;
  for (let r = 0; r < rem; r++) {
    if (r % 2 === 0) {
      counts[left] += 1;
      left += 1;
    } else {
      counts[right] += 1;
      right -= 1;
    }
  }

  return counts;
}

export interface PlannedPeriodSlot {
  periodId: string;
  periodOrder: number;
  rowIndex: number;
  colIndex: number; // visual left-to-right column index within the row (0..rowCols-1)
  rowSize: number;
  direction: 'ltr' | 'rtl';
  isRowStart: boolean;
  isRowEnd: boolean;
  /** Side of the canvas where the U-turn exits to the next row, if this is the last period in its row */
  uTurnExitSide: 'right' | 'left' | null;
}

export interface SerpentineLayoutPlan {
  rowCounts: number[];
  rowCount: number;
  maxCols: number;
  slots: PlannedPeriodSlot[];
  slotByPeriodId: Map<string, PlannedPeriodSlot>;
  rows: PlannedPeriodSlot[][];
}

export function buildSerpentineLayoutPlan(periodIds: string[]): SerpentineLayoutPlan {
  const rowCounts = planSerpentineRowCounts(periodIds.length);
  const slots: PlannedPeriodSlot[] = [];
  const rows: PlannedPeriodSlot[][] = [];
  const slotByPeriodId = new Map<string, PlannedPeriodSlot>();

  let cursor = 0;
  for (let r = 0; r < rowCounts.length; r++) {
    const count = rowCounts[r];
    const direction: 'ltr' | 'rtl' = r % 2 === 0 ? 'ltr' : 'rtl';
    const hasNextRow = r < rowCounts.length - 1;
    const rowSlots: PlannedPeriodSlot[] = [];

    for (let i = 0; i < count; i++) {
      const periodId = periodIds[cursor];
      const colIndex = direction === 'ltr' ? i : count - 1 - i;
      const isRowStart = i === 0;
      const isRowEnd = i === count - 1;
      const slot: PlannedPeriodSlot = {
        periodId,
        periodOrder: cursor,
        rowIndex: r,
        colIndex,
        rowSize: count,
        direction,
        isRowStart,
        isRowEnd,
        uTurnExitSide: isRowEnd && hasNextRow ? (direction === 'ltr' ? 'right' : 'left') : null,
      };
      slots.push(slot);
      rowSlots.push(slot);
      slotByPeriodId.set(periodId, slot);
      cursor += 1;
    }

    rows.push(rowSlots);
  }

  return {
    rowCounts,
    rowCount: rowCounts.length,
    maxCols: rowCounts.length > 0 ? Math.max(...rowCounts) : 0,
    slots,
    slotByPeriodId,
    rows,
  };
}
