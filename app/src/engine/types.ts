// The engine's inputs and outputs: plain data, no Forge imports, no IDs made up here. The planning
// layer (src/planning/) reads core tables into a PlantModel, the engine computes a scenario from it,
// and the planning layer writes the result with its own row IDs. Keeping the engine pure is what lets
// the tests run it on hand-built plants and compare two runs byte for byte.
//
// Times are whole minutes since 1970-01-01 00:00 UTC (`Minutes`). Quantities are Decimal4: BigInt
// counts of 1/10,000, the scale of DECIMAL(18,4), so no quantity ever becomes a JavaScript float.

import type { Decimal4 } from '../data/decimal';

/** Minutes since the Unix epoch, UTC. */
export type Minutes = number;

/** The four strategies the engine runs for every disruption, in the order they are labelled A to D. */
export const AUTO_STRATEGIES = ['KEEP_SEQUENCE', 'EARLIEST_DUE_DATE', 'PRIORITY_FIRST', 'REASSIGN_EQUIPMENT'] as const;
export type AutoStrategy = (typeof AUTO_STRATEGIES)[number];
/** `MANUAL` is a what-if built from a planner's changes (schedule_scenario_change). */
export type Strategy = AutoStrategy | 'MANUAL';

export interface Item {
  id: string;
  code: string;
  name: string;
  type: string;
  category: string | null;
  uom: string;
  safetyStock: Decimal4;
}

export interface BomLine {
  componentItemId: string;
  quantityPer: Decimal4;
  /** A fraction: 0.05 is 5%. */
  scrapFactor: Decimal4;
  sequenceNo: number;
}

export interface Bom {
  bomId: string;
  parentItemId: string;
  lines: BomLine[];
}

export interface RoutingOperation {
  id: string;
  code: string;
  name: string;
  workCenterId: string;
  setupMinutes: number;
  runMinutesPerUnit: Decimal4;
  /** Wait before the operation, after the one before it in the order (not before an order's first). */
  queueMinutes: number;
  transferMinutes: number;
}

export interface CapableMachine {
  equipmentId: string;
  isPrimary: boolean;
  efficiency: Decimal4;
}

export interface Machine {
  id: string;
  code: string;
  workCenterId: string;
  active: boolean;
}

export interface WorkCenter {
  id: string;
  code: string;
}

/** One plant shift. Every machine follows its plant's shifts. */
export interface Shift {
  start: Minutes;
  end: Minutes;
  availableMinutes: number;
  working: boolean;
}

/** A window when a machine can't run: recorded downtime, or an EQUIPMENT_UNAVAILABLE effect. */
export interface DownWindow {
  equipmentId: string;
  start: Minutes;
  /** null: to the end of the planning horizon. */
  end: Minutes | null;
}

export interface ChangeoverRule {
  workCenterId: string;
  from: string;
  to: string;
  minutes: number;
}

export interface Order {
  id: string;
  number: string;
  itemId: string;
  remainingQty: Decimal4;
  due: Minutes;
  priority: number;
  status: string;
  parentOrderId: string | null;
}

/** One operation of an order in the baseline plan (core_production_order_operation). */
export interface Operation {
  id: string;
  orderId: string;
  sequenceNo: number;
  routingOperationId: string;
  workCenterId: string;
  baselineEquipmentId: string | null;
  baselineStart: Minutes | null;
  status: string;
}

/** Usable stock of an item at one location at the planning start: on hand − reserved − blocked. */
export interface StockLine {
  itemId: string;
  locationId: string;
  available: Decimal4;
}

/** What is still to arrive on an open purchase order line. */
export interface Receipt {
  purchaseOrderLineId: string;
  code: string;
  itemId: string;
  qty: Decimal4;
  time: Minutes;
}

/** Everything the engine reads about one plant, from core tables only. */
export interface PlantModel {
  plantId: string;
  /** The horizon: from the latest stock count to the end of the last shift. */
  planningStart: Minutes;
  planningEnd: Minutes;
  items: Map<string, Item>;
  /** The BOM of each item, valid at the planning start. */
  boms: Map<string, Bom>;
  routingOperations: Map<string, RoutingOperation>;
  /** Machines that may run each routing operation (core_operation_equipment). */
  capable: Map<string, CapableMachine[]>;
  machines: Map<string, Machine>;
  workCenters: Map<string, WorkCenter>;
  shifts: Shift[];
  downtime: DownWindow[];
  changeoverRules: ChangeoverRule[];
  orders: Order[];
  operations: Operation[];
  stock: StockLine[];
  receipts: Receipt[];
}

export type Effect =
  | { type: 'DELAY_RECEIPT'; purchaseOrderLineId: string; deltaMinutes: number }
  | { type: 'EQUIPMENT_UNAVAILABLE'; equipmentId: string; start: Minutes; end: Minutes | null }
  | { type: 'QUALITY_BLOCK'; itemId: string; qty: Decimal4; locationId: string | null }
  | { type: 'PRIORITY_CHANGE'; orderId: string; newPriority: number };

export type Change =
  | { type: 'ASSIGN_EQUIPMENT'; operationId: string; equipmentId: string }
  | { type: 'NOT_BEFORE'; operationId: string; notBefore: Minutes }
  | { type: 'PLACE_BEFORE'; operationId: string; beforeOperationId: string };

/**
 * What to compute. BASELINE: the existing plan, no effects. DISRUPTION: the existing plan with the
 * effects, not rescheduled (shows the impact). ALTERNATIVE: rescheduled by a strategy. MANUAL: the
 * KEEP_SEQUENCE schedule with the planner's changes as extra rules.
 */
export type ScenarioSpec =
  | { kind: 'BASELINE' }
  | { kind: 'DISRUPTION'; effects: Effect[] }
  | { kind: 'ALTERNATIVE'; strategy: AutoStrategy; effects: Effect[] }
  | { kind: 'MANUAL'; effects: Effect[]; changes: Change[] };

/** One operation as the scheduler placed it. */
export interface ScheduledOperation {
  operationId: string;
  orderId: string;
  routingOperationId: string;
  workCenterId: string;
  equipmentId: string | null;
  /** False when the operation could not be placed within the horizon (see `unplacedReason`). */
  placed: boolean;
  unplacedReason?: string;
  /** Start of setup; for an unplaced operation, the end of the horizon. */
  start: Minutes;
  /** End of run; equal to `start` when unplaced. */
  end: Minutes;
  setupMinutes: number;
  changeoverMinutes: number;
  runMinutes: number;
  /** Position on its machine in this scenario, from 1; 0 when unplaced. */
  machineSequence: number;
  baselineStart: Minutes | null;
  baselineEquipmentId: string | null;
  /**
   * Set only for an operation that had started when a machine went down under it: it stops at
   * `start`, waits, and runs the rest of its minutes from `end` (see scheduler.ts, "Frozen work").
   */
  pause?: { start: Minutes; end: Minutes } | null;
}

export type ConstraintType = 'MATERIAL' | 'CAPACITY' | 'SEQUENCE' | 'CALENDAR' | 'DOWNTIME' | 'EQUIPMENT' | 'SAFETY_STOCK' | 'DUE_DATE';
export type Severity = 'ERROR' | 'WARNING';
export type EntityType = 'ORDER' | 'ITEM' | 'WORK_CENTER' | 'EQUIPMENT';

export interface Violation {
  constraintType: ConstraintType;
  severity: Severity;
  entityType: EntityType;
  entityId: string;
  /** The operation it concerns, when there is one (not stored; used to mark operations infeasible). */
  operationId?: string;
  minutes?: number;
  qty?: Decimal4;
  /** Written by code from a template. */
  description: string;
}

export interface ExplosionRow {
  orderId: string;
  parentItemId: string;
  componentItemId: string;
  bomId: string;
  level: number;
  requiredQty: Decimal4;
  uom: string;
  coveredByOrderId: string | null;
}

export interface RequirementRow {
  orderId: string;
  itemId: string;
  grossQty: Decimal4;
  scrapAdjustedQty: Decimal4;
  allocatedQty: Decimal4;
  /** Unallocated supply at `requiredBy`, before this order. */
  availableQty: Decimal4;
  shortageQty: Decimal4;
  requiredBy: Minutes;
}

export interface ProjectionRow {
  itemId: string;
  time: Minutes;
  openingQty: Decimal4;
  incomingQty: Decimal4;
  demandQty: Decimal4;
  projectedQty: Decimal4;
  safetyStockQty: Decimal4;
  stockoutQty: Decimal4;
  safetyBreachQty: Decimal4;
}

export interface EquipmentCapacityRow {
  equipmentId: string;
  shiftStart: Minutes;
  shiftEnd: Minutes;
  scheduledMinutes: number;
  downtimeMinutes: number;
  availableMinutes: number;
  loadMinutes: number;
  /** Percent, 4 decimal places. */
  utilizationPct: Decimal4;
}

export interface WorkCenterCapacityRow {
  workCenterId: string;
  shiftStart: Minutes;
  shiftEnd: Minutes;
  availableMinutes: number;
  loadMinutes: number;
  remainingMinutes: number;
  utilizationPct: Decimal4;
}

export type RiskLevel = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH';

export interface DeliveryRiskRow {
  orderId: string;
  /** null when the order could not be finished within the horizon. */
  expectedCompletion: Minutes | null;
  due: Minutes;
  latenessMinutes: number;
  materialRisk: RiskLevel;
  capacityRisk: RiskLevel;
  deliveryRisk: RiskLevel;
  reason: string;
}

export const KPI_NAMES = [
  'ON_TIME_RATE',
  'TOTAL_LATENESS',
  'LATE_ORDERS',
  'UTILIZATION',
  'CHANGEOVER_TIME',
  'OPS_MOVED',
  'START_SHIFT_MINUTES',
  'SAFETY_BREACH_QTY',
] as const;
export type KpiName = (typeof KPI_NAMES)[number];
export type KpiUnit = 'PERCENT' | 'MINUTES' | 'COUNT' | 'QUANTITY';

export const KPI_UNITS: Record<KpiName, KpiUnit> = {
  ON_TIME_RATE: 'PERCENT',
  TOTAL_LATENESS: 'MINUTES',
  LATE_ORDERS: 'COUNT',
  UTILIZATION: 'PERCENT',
  CHANGEOVER_TIME: 'MINUTES',
  OPS_MOVED: 'COUNT',
  START_SHIFT_MINUTES: 'MINUTES',
  SAFETY_BREACH_QTY: 'QUANTITY',
};

export type Kpis = Record<KpiName, Decimal4>;

export interface ScenarioResult {
  operations: ScheduledOperation[];
  violations: Violation[];
  /** From the validator: true when no ERROR violation exists. Never set any other way. */
  feasible: boolean;
  kpis: Kpis;
  explosion: ExplosionRow[];
  requirements: RequirementRow[];
  projection: ProjectionRow[];
  equipmentCapacity: EquipmentCapacityRow[];
  workCenterCapacity: WorkCenterCapacityRow[];
  deliveryRisk: DeliveryRiskRow[];
}
