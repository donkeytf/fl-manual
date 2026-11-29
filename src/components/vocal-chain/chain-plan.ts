/**
 * Pure ordering and rewiring logic for the vocal chain lesson. No Web Audio.
 *
 * The lesson chain has five insert stages in series (any order) and the sends, which
 * always tap the end of the series (they are parallel, so they have no place in it):
 *
 *   in -> [stage] -> [stage] -> [stage] -> [stage] -> [stage] -> out -+-> output
 *                                                                     +-> sends -> output
 *
 * A reorder is applied as a plan: the series edges to remove and the ones to add. Edges
 * that stay the same are left alone. graph.ts runs the plan while the chain is faded out,
 * so the rewire never clicks.
 */

export type InsertStageId =
  'cleanup' | 'compressor' | 'deesser' | 'saturation' | 'tone';
export type StageId = InsertStageId | 'sends';

/** The insert stages, in the lesson's default order. */
export const INSERT_STAGE_IDS: readonly InsertStageId[] = [
  'cleanup',
  'compressor',
  'deesser',
  'saturation',
  'tone',
];
export const STAGE_IDS: readonly StageId[] = [...INSERT_STAGE_IDS, 'sends'];

export const DEFAULT_ORDER: readonly InsertStageId[] = INSERT_STAGE_IDS;

export function isInsertStageId(s: unknown): s is InsertStageId {
  return (INSERT_STAGE_IDS as readonly unknown[]).includes(s);
}

/** True when `order` lists every insert stage exactly once. */
export function isValidOrder(order: readonly unknown[]): boolean {
  return (
    order.length === INSERT_STAGE_IDS.length &&
    new Set(order).size === order.length &&
    order.every(isInsertStageId)
  );
}

/** Returns a copy of `order` if it is a permutation of the insert stages; else throws. */
export function validateOrder(order: readonly unknown[]): InsertStageId[] {
  if (!isValidOrder(order))
    throw new RangeError(
      `A vocal chain order lists each of ${INSERT_STAGE_IDS.join(', ')} once; got [${order.join(', ')}].`,
    );
  return [...order] as InsertStageId[];
}

export function sameOrder(
  a: readonly InsertStageId[],
  b: readonly InsertStageId[],
): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** Moves `id` by `delta` places, clamped at the ends. Returns a new array. */
export function moveStage(
  order: readonly InsertStageId[],
  id: InsertStageId,
  delta: number,
): InsertStageId[] {
  const out = validateOrder(order);
  const from = out.indexOf(id);
  const to = Math.min(out.length - 1, Math.max(0, from + Math.trunc(delta)));
  out.splice(from, 1);
  out.splice(to, 0, id);
  return out;
}

/** Moves the stage at `from` to index `to` (drag and drop). Out-of-range indices clamp. */
export function moveToIndex(
  order: readonly InsertStageId[],
  from: number,
  to: number,
): InsertStageId[] {
  const out = validateOrder(order);
  const f = Math.min(out.length - 1, Math.max(0, Math.trunc(from)));
  const t = Math.min(out.length - 1, Math.max(0, Math.trunc(to)));
  const [id] = out.splice(f, 1);
  out.splice(t, 0, id);
  return out;
}

/** Can the stage at `index` move by `delta` without hitting an end? */
export function canMove(index: number, delta: -1 | 1, length: number): boolean {
  const to = index + delta;
  return to >= 0 && to < length;
}

/** One end of a series edge: the chain input, a stage, or the chain output (the fade). */
export type ChainPoint = 'in' | InsertStageId | 'out';
export interface ChainEdge {
  from: ChainPoint;
  to: ChainPoint;
}

/** The series edges for an order: in -> first, each stage -> next, last -> out. */
export function chainEdges(order: readonly InsertStageId[]): ChainEdge[] {
  const o = validateOrder(order);
  const points: ChainPoint[] = ['in', ...o, 'out'];
  return points.slice(0, -1).map((from, i) => ({ from, to: points[i + 1] }));
}

export interface RewirePlan {
  /** Edges of the old order that the new one does not have (disconnect these first). */
  disconnect: ChainEdge[];
  /** Edges of the new order that the old one did not have. */
  connect: ChainEdge[];
  /** Edges both orders share (left connected). */
  keep: ChainEdge[];
}

const key = (e: ChainEdge) => `${e.from}>${e.to}`;

/**
 * The minimal rewire from `prev` to `next`. Running `disconnect`, then `connect`, on the
 * graph wired for `prev` leaves exactly the edges of `next`.
 */
export function planRewire(
  prev: readonly InsertStageId[],
  next: readonly InsertStageId[],
): RewirePlan {
  const a = chainEdges(prev);
  const b = chainEdges(next);
  const inA = new Set(a.map(key));
  const inB = new Set(b.map(key));
  return {
    disconnect: a.filter((e) => !inB.has(key(e))),
    connect: b.filter((e) => !inA.has(key(e))),
    keep: b.filter((e) => inA.has(key(e))),
  };
}

/** Applies a plan to a set of edge keys (used by the tests to check plans). */
export function applyPlan(
  edges: readonly ChainEdge[],
  plan: RewirePlan,
): ChainEdge[] {
  const drop = new Set(plan.disconnect.map(key));
  return [...edges.filter((e) => !drop.has(key(e))), ...plan.connect];
}

/** Walks a set of series edges from `in` to `out` and returns the stage order. */
export function orderFromEdges(edges: readonly ChainEdge[]): InsertStageId[] {
  const next = new Map<ChainPoint, ChainPoint[]>();
  for (const e of edges) next.set(e.from, [...(next.get(e.from) ?? []), e.to]);
  const out: InsertStageId[] = [];
  let at: ChainPoint = 'in';
  for (let i = 0; i <= INSERT_STAGE_IDS.length; i++) {
    const n: ChainPoint[] = next.get(at) ?? [];
    if (n.length !== 1)
      throw new Error(`Chain point ${at} has ${n.length} outputs, expected 1.`);
    if (n[0] === 'out') return validateOrder(out);
    out.push(n[0] as InsertStageId);
    at = n[0];
  }
  throw new Error('The chain does not reach its output.');
}
