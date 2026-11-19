// "Show the working": the rows behind a figure under Options and Scenario analysis, and the rows
// behind an affected order. Shared by the resolvers (src/planning/working.ts, order-impact.ts) and the
// UI Kit frontend. Nothing here is calculated again by a model: every row is read from what the engine
// stored for the option's calculation run, and the figure is added up again in code as a check.
// Quantities travel as DECIMAL strings and times as UTC `YYYY-MM-DD HH:MM:SS` text.

import type { ViolationLine } from './planning';

/** At most this many rows in one list; the rest are counted, never dropped silently. */
export const WORKING_ROWS_SHOWN = 100;

/** At most this many components get a stock-over-time list in an order's working, and points in each. */
export const STOCK_ITEMS_SHOWN = 3;
export const STOCK_POINTS_SHOWN = 30;

/** One production order as a figure about orders counts it (from fact_order_delivery_risk). */
export interface FigureOrderRow {
  orderNumber: string;
  itemCode: string;
  due: string;
  /** Finish of its last operation; null when it can't be finished within the planning horizon. */
  expectedCompletion: string | null;
  latenessMinutes: number;
  onTime: boolean;
}

/** One operation as a figure about operations counts it (from schedule_operation). */
export interface FigureOperationRow {
  /** `MO-1002 op 10 (ASM)`. */
  operation: string;
  workCenter: string;
  /** Machine and start in the plan before the disruption; null when the plan had none. */
  baselineMachine: string | null;
  baselineStart: string | null;
  machine: string | null;
  /** Start of setup; for an operation that could not be placed, the end of the planning horizon. */
  start: string;
  placed: boolean;
  /** Changeover before it on its machine, and what ran just before it there. */
  changeoverMinutes: number;
  previous: string | null;
  /** Its item's changeover group, and the group of the operation before it. */
  category: string | null;
  previousCategory: string | null;
  /** |start − baseline start|; null when it has no baseline start. */
  shiftMinutes: number | null;
  moved: boolean;
  /** Why it counts as moved, in words, such as "Machine ASM-02 → ASM-01; starts 340 minutes later". */
  why: string;
}

/** One machine used in the option, over the whole horizon (from fact_equipment_capacity). */
export interface FigureMachineRow {
  machine: string;
  workCenter: string;
  shifts: number;
  availableMinutes: number;
  loadMinutes: number;
  /** load ÷ available × 100, as a DECIMAL string. */
  utilization: string;
}

/** One component and its worst point against safety stock (from fact_material_projection). */
export interface FigureItemRow {
  itemCode: string;
  uom: string;
  safetyStock: string;
  /** The projected stock at its worst point (negative: a stockout), and when. */
  projectedAtWorst: string;
  worstAt: string;
  /** safety stock − max(0, projected) at that point: what it adds to the figure. */
  breach: string;
  points: number;
}

export type FigureRows =
  | { kind: 'ORDERS'; rows: FigureOrderRow[] }
  | { kind: 'OPERATIONS'; rows: FigureOperationRow[] }
  | { kind: 'MACHINES'; rows: FigureMachineRow[] }
  | { kind: 'ITEMS'; rows: FigureItemRow[] };

export interface FigureCheck {
  /** The figure stored with the option (schedule_kpi): the one on the screen. */
  shown: string;
  /** The same figure worked out again here from every row; null when there were too many rows to read. */
  recomputed: string | null;
  /** For a percentage: what it divides, as whole numbers (orders on time of orders; minutes of load of minutes available). */
  part: string | null;
  whole: string | null;
}

export interface FigureWorking {
  scenarioId: string;
  scenarioName: string;
  timezone: string;
  kpi: string;
  unit: string;
  /** How the figure is worked out, in words. */
  rule: string;
  check: FigureCheck;
  /** The rows that add to the figure (all rows, for a percentage), biggest first. */
  rows: FigureRows;
  /** Rows that add to the figure but are past WORKING_ROWS_SHOWN. */
  moreRows: number;
  /** The rows left out because they add nothing, such as "21 other orders finish on time."; empty when none. */
  rest: string;
  /** Where the rows come from. */
  source: { calculationRunId: string | null; tables: string[] };
}

/** One component of the order (from fact_material_requirement). */
export interface ImpactMaterialRow {
  itemCode: string;
  uom: string;
  /** Before scrap, and with scrap: what the order takes. */
  grossQty: string;
  neededQty: string;
  /** Stock and receipts still free when it is needed, before this order takes any. */
  availableQty: string;
  allocatedQty: string;
  shortQty: string;
  requiredBy: string;
  /** How far the component is below safety stock at that time; "0.0000" when it is not. */
  belowSafetyQty: string;
}

/** One change point of a component's stock (from fact_material_projection). */
export interface ImpactStockPoint {
  time: string;
  /** "Stock at the planning start", "Receipt POL-3001", "Needed by MO-1001 (6), MO-1002 (8)". */
  what: string;
  incomingQty: string;
  demandQty: string;
  projectedQty: string;
  belowSafetyQty: string;
  stockoutQty: string;
  /** This order takes stock at this point. */
  thisOrder: boolean;
}

export interface ImpactStock {
  itemCode: string;
  uom: string;
  safetyStock: string;
  points: ImpactStockPoint[];
  morePoints: number;
  /** More points than Qorren reads at once: none are listed. */
  tooMany: boolean;
}

/** One operation of the order (from schedule_operation and fact_equipment_capacity). */
export interface ImpactOperationRow {
  operation: string;
  workCenter: string;
  baselineMachine: string | null;
  baselineStart: string | null;
  machine: string | null;
  start: string;
  end: string;
  setupMinutes: number;
  changeoverMinutes: number;
  runMinutes: number;
  placed: boolean;
  /** When a breakdown stopped it after it had started: it stops at start and carries on at end. */
  pause: { start: string; end: string } | null;
  /** FEASIBLE or INFEASIBLE, as the engine stored it. */
  status: string;
  /** The busiest shift of its machine that it runs in: the basis of the capacity risk. */
  busiestShift: { start: string; end: string; availableMinutes: number; loadMinutes: number; utilization: string } | null;
}

export interface OrderImpact {
  orderNumber: string;
  itemCode: string;
  quantity: string;
  uom: string;
  priority: number;
  timezone: string;
  /** The plan this reads: the original plan, with only the disruption applied. */
  scenarioName: string;
  planningEnd: string;
  risk: { material: string; capacity: string; delivery: string; reason: string } | null;
  delivery: { due: string; expectedCompletion: string | null; latenessMinutes: number; slackMinutes: number | null } | null;
  /** This order's problems, errors first, at most VIOLATIONS_SHOWN; problemCount counts them all. */
  problems: ViolationLine[];
  problemCount: number;
  material: ImpactMaterialRow[];
  /** Stock over time for the components that run short or fall below safety stock for this order. */
  stock: ImpactStock[];
  moreStockItems: number;
  operations: ImpactOperationRow[];
  source: { calculationRunId: string | null; tables: string[] };
}
