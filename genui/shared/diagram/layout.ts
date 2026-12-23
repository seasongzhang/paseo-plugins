import type { Direction, Flowchart, FlowEdge, FlowNode } from "./flowchart";

/**
 * Layered layout for a flowchart, computed here rather than in the renderer so
 * the geometry can be tested without mounting anything. React Native has no SVG,
 * so the renderer places plain Views at these coordinates and draws edges as
 * orthogonal segments.
 */

export interface LaidOutNode extends FlowNode {
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Segment {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LaidOutEdge extends FlowEdge {
  returnEdge: boolean;
  segments: Segment[];
  /** Where the arrowhead sits and which way it points. */
  arrowAt: { x: number; y: number; direction: "up" | "down" | "left" | "right" } | null;
  labelAt: { x: number; y: number; width: number; height: number } | null;
}

export interface FlowLayout {
  direction: Direction;
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
  width: number;
  height: number;
}

const NODE_FONT = 12;
export const EDGE_LABEL_FONT = 10.5;
const LINE_HEIGHT = 17;
const PADDING_X = 14;
const PADDING_Y = 10;
const MIN_WIDTH = 56;
const LAYER_GAP = 56;

const NODE_GAP = 22;
const LINE = 1.5;
/** Breadth reserved for each lane an edge that skips a layer runs through. */
const LANE_GAP = 26;

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x3130 && cp <= 0x318f) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    cp >= 0x1f000
  );
}

export function textWidth(text: string, fontSize: number): number {
  let wide = 0;
  let narrow = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isWideCodePoint(cp)) wide += 1;
    else narrow += 1;
  }
  return (wide + narrow * 0.6) * fontSize;
}

export function measureEdgeLabel(label: string): { width: number; height: number } {
  return {
    width: Math.ceil(textWidth(label, EDGE_LABEL_FONT)) + 8,
    height: 16,
  };
}

export function measureNode(node: FlowNode): { width: number; height: number } {
  const lines = node.label.split("\n");
  const longest = Math.max(...lines.map((line) => textWidth(line, NODE_FONT)), 0);
  const width = Math.max(MIN_WIDTH, Math.ceil(longest) + PADDING_X * 2);
  const height = lines.length * LINE_HEIGHT + PADDING_Y * 2;
  // A diamond is a square rotated 45 degrees, so its box has to be square too:
  // the rendered corners then touch the box edges exactly, and an edge routed to
  // the box lands on the shape instead of stopping short of it.
  if (node.shape === "diamond") {
    const side = Math.round(Math.max(width, height) * Math.SQRT2 * 0.78);
    return { width: side, height: side };
  }
  if (node.shape === "circle") {
    const side = Math.max(width, height);
    return { width: side, height: side };
  }
  return { width, height };
}

/**
 * Longest-path layering. Back edges are found first and left out of the ranking,
 * so a cycle produces a readable graph instead of an infinite descent.
 */
export function assignLayers(nodes: FlowNode[], edges: FlowEdge[]): Map<string, number> {
  const ids = new Set(nodes.map((node) => node.id));
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) continue;
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge.to]);
  }

  const back = new Set<FlowEdge>();
  const state = new Map<string, "open" | "done">();
  const walk = (id: string) => {
    state.set(id, "open");
    for (const next of outgoing.get(id) ?? []) {
      const seen = state.get(next);
      if (seen === "open") {
        for (const edge of edges) if (edge.from === id && edge.to === next) back.add(edge);
        continue;
      }
      if (seen === undefined) walk(next);
    }
    state.set(id, "done");
  };
  for (const node of nodes) if (!state.has(node.id)) walk(node.id);

  const forward = edges.filter((edge) => !back.has(edge) && ids.has(edge.from) && ids.has(edge.to));
  const layer = new Map<string, number>(nodes.map((node) => [node.id, 0]));

  // Relax until stable; the graph is a DAG now, so this settles in at most |V| rounds.
  for (let round = 0; round < nodes.length; round += 1) {
    let moved = false;
    for (const edge of forward) {
      const candidate = (layer.get(edge.from) ?? 0) + 1;
      if (candidate > (layer.get(edge.to) ?? 0)) {
        layer.set(edge.to, candidate);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return layer;
}

/** One barycentre pass: each node drifts toward the average position of its parents. */
export function orderLayers(nodes: FlowNode[], edges: FlowEdge[], layers: Map<string, number>): string[][] {
  const depth = Math.max(...[...layers.values()], 0) + 1;
  const rows: string[][] = Array.from({ length: depth }, () => []);
  for (const node of nodes) rows[layers.get(node.id) ?? 0].push(node.id);

  for (let index = 1; index < rows.length; index += 1) {
    const previous = new Map(rows[index - 1].map((id, position) => [id, position]));
    const score = new Map<string, number>();
    for (const id of rows[index]) {
      const parents = edges
        .filter((edge) => edge.to === id && previous.has(edge.from))
        .map((edge) => previous.get(edge.from) as number);
      score.set(
        id,
        parents.length > 0 ? parents.reduce((a, b) => a + b, 0) / parents.length : Number.MAX_SAFE_INTEGER,
      );
    }
    const original = new Map(rows[index].map((id, position) => [id, position]));
    rows[index] = [...rows[index]].sort(
      (left, right) =>
        (score.get(left) as number) - (score.get(right) as number) ||
        (original.get(left) as number) - (original.get(right) as number),
    );
  }
  return rows;
}

const horizontal = (direction: Direction) => direction === "LR" || direction === "RL";

export function layoutFlowchart(chart: Flowchart): FlowLayout {
  // Edge labels render on one line; collapse line breaks from `<br>` here so
  // measurement and rendering agree.
  const edges = chart.edges.map((edge) =>
    edge.label ? { ...edge, label: edge.label.replace(/\s*\n\s*/g, " ") } : edge,
  );
  const layers = assignLayers(chart.nodes, edges);
  const rows = orderLayers(chart.nodes, edges, layers);
  const sizes = new Map(chart.nodes.map((node) => [node.id, measureNode(node)]));
  const byId = new Map(chart.nodes.map((node) => [node.id, node]));
  const across = horizontal(chart.direction);

  // "Depth" runs along the flow, "breadth" across it; transposing at the end is
  // what makes LR fall out of the same maths as TD.
  const depthOffsets: number[] = [];
  let depthCursor = 0;
  const rowBreadth = rows.map((row) => {
    const total = row.reduce((sum, id) => {
      const size = sizes.get(id) as { width: number; height: number };
      return sum + (across ? size.height : size.width);
    }, 0);
    return total + Math.max(0, row.length - 1) * NODE_GAP;
  });
  // Work in breadth/depth coordinates. Every conditional row has a separate
  // strip of ports, including a clear pass-through for unlabelled siblings.
  const bands = rows.map((row, i) => {
    const outgoing = edges.filter((e) => layers.get(e.from) === i && layers.has(e.to));
    const slots = outgoing.map((e) => {
      const size = measureEdgeLabel(e.label ?? "");
      return { e, size, span: (across ? size.height : size.width) + 16 };
    });
    const labelled = outgoing.some((e) => e.label);
    const thickness = labelled ? Math.max(...slots.map((s) => (across ? s.size.width : s.size.height))) : 0;
    const depth = Math.max(0, ...row.map((id) => (across ? sizes.get(id)!.width : sizes.get(id)!.height)));
    depthOffsets.push(depthCursor);
    const gap = outgoing.length ? Math.max(LAYER_GAP, thickness + 48) : 0;
    depthCursor += depth + gap;
    return { slots, labelled, depth, gap, width: labelled ? slots.reduce((n, s) => n + s.span, 0) : 0 };
  });
  const breadth = Math.max(0, ...rowBreadth, ...bands.map((b) => b.width));
  const external = edges.filter((e) => layers.get(e.to) !== (layers.get(e.from) ?? 0) + 1);
  const returns = external.filter((e) => layers.get(e.to)! <= layers.get(e.from)!);
  const inset = returns.length * LANE_GAP;
  const rails = new Map<FlowEdge, number>();
  let left = inset,
    right = inset + breadth;
  for (const e of external) {
    if (returns.includes(e)) {
      rails.set(e, left - LANE_GAP / 2);
      left -= LANE_GAP;
    } else {
      rails.set(e, right + LANE_GAP / 2);
      right += LANE_GAP;
    }
  }
  const extent = breadth + external.length * LANE_GAP;
  const flip = chart.direction === "BT" || chart.direction === "RL";
  const point = (b: number, d: number) => {
    const v = flip ? depthCursor - d : d;
    return across ? { x: v, y: b } : { x: b, y: v };
  };
  const centers = new Map<string, number>();
  const nodes = rows.flatMap((row, i) => {
    let cursor = inset + (breadth - rowBreadth[i]) / 2;
    return row.map((id) => {
      const size = sizes.get(id)!;
      const span = across ? size.height : size.width;
      centers.set(id, cursor + span / 2);
      const pos = point(cursor, depthOffsets[i] + (flip ? (across ? size.width : size.height) : 0));
      cursor += span + NODE_GAP;
      return { ...byId.get(id)!, ...size, ...pos, layer: i };
    });
  });
  const ports = new Map<FlowEdge, number>();
  for (const band of bands) {
    let cursor = inset + (breadth - band.width) / 2;
    const order = (e: FlowEdge) => rails.get(e) ?? centers.get(e.to)!;
    for (const slot of band.slots.sort((a, b) => order(a.e) - order(b.e))) {
      ports.set(slot.e, cursor + slot.span / 2);
      cursor += slot.span;
    }
  }

  const routed = edges.map((e): LaidOutEdge => {
    const i = layers.get(e.from)!;
    const j = layers.get(e.to)!;
    const band = bands[i];
    const start = centers.get(e.from)!;
    const size = sizes.get(e.from)!;
    const base = depthOffsets[i] + band.depth;
    const lane = rails.get(e);
    const incoming = edges
      .filter((other) => other.to === e.to)
      .sort((a, b) => (rails.get(a) ?? centers.get(a.from)!) - (rails.get(b) ?? centers.get(b.from)!));
    const portStep = Math.min(
      13,
      (across ? sizes.get(e.to)!.height : sizes.get(e.to)!.width) / (incoming.length + 1),
    );
    const end = centers.get(e.to)! + (incoming.indexOf(e) - (incoming.length - 1) / 2) * portStep;
    const target = depthOffsets[j];
    const exit = lane ?? end;
    const segments: Segment[] = [];
    let prev = point(start, depthOffsets[i] + (across ? size.width : size.height));
    function line(b: number, d: number) {
      const next = point(b, d);
      const w = Math.abs(next.x - prev.x),
        h = Math.abs(next.y - prev.y);
      if (w || h)
        segments.push({
          x: Math.min(next.x, prev.x) - (w ? 0 : LINE / 2),
          y: Math.min(next.y, prev.y) - (h ? 0 : LINE / 2),
          width: w || LINE,
          height: h || LINE,
        });
      prev = next;
    }
    const mid = base + band.gap / 2;
    let labelAt: LaidOutEdge["labelAt"] = null;
    if (band.labelled) {
      const center = ports.get(e)!;
      const box = e.label ? measureEdgeLabel(e.label) : null;
      // Run alongside the label so even transparent text never masks a line.
      const offset = box ? (across ? box.height : box.width) / 2 : 0;
      const port = box ? center - offset - 3 : center;
      line(start, base + 12);
      line(port, base + 12);
      if (box) labelAt = { ...point(center + 2, mid), ...box };
      line(port, base + band.gap - 20);
      line(exit, base + band.gap - 20);
    } else {
      line(start, mid);
      line(exit, mid);
    }
    // Keep return paths on their own rail. Enter layer zero through the
    // trailing face so a loop never draws outside the canvas.
    const dest = sizes.get(e.to)!;
    if (j <= i && rows[j][0] === e.to) {
      const side = centers.get(e.to)! - (across ? dest.height : dest.width) / 2;
      const middle = target + (across ? dest.width : dest.height) / 2;
      line(exit, middle);
      line(side, middle);
      return {
        ...e,
        segments,
        labelAt,
        returnEdge: true,
        arrowAt: e.arrow ? { ...prev, direction: across ? "down" : "right" } : null,
      };
    }
    const rootReturn = lane !== undefined && j === 0;
    if (lane !== undefined) {
      const turn = rootReturn ? bands[0].depth + 12 : target - 12;
      line(exit, turn);
      line(end, turn);
    }
    line(end, rootReturn ? (across ? dest.width : dest.height) : target);
    const reverse = flip !== rootReturn;
    return {
      ...e,
      segments,
      labelAt,
      returnEdge: j <= i,
      arrowAt: e.arrow
        ? { ...prev, direction: across ? (reverse ? "left" : "right") : reverse ? "up" : "down" }
        : null,
    };
  });
  return {
    direction: chart.direction,
    nodes,
    edges: routed,
    width: across ? depthCursor : extent,
    height: across ? extent : depthCursor,
  };
}

/* -------------------------------------------------------------------------- */
/* Sequence diagrams                                                            */
/* -------------------------------------------------------------------------- */

export interface SequenceColumn {
  id: string;
  label: string;
  actor: boolean;
  centerX: number;
  width: number;
}

export interface SequenceRow {
  y: number;
  height: number;
}

export interface SequenceLayout {
  columns: SequenceColumn[];
  rows: SequenceRow[];
  headerHeight: number;
  width: number;
  height: number;
}

const SEQ_ROW = 44;
const SEQ_HEADER = 40;
const SEQ_GAP = 40;
const SEQ_MIN_COLUMN = 96;

/**
 * Columns are sized to their own label, not to a shared width: one participant
 * called "Payment gateway" should not push every other column that wide.
 */
export function layoutSequence(
  participants: { id: string; label: string; actor: boolean }[],
  eventCount: number,
): SequenceLayout {
  const columns: SequenceColumn[] = [];
  let cursor = 0;

  for (const participant of participants) {
    const width = Math.max(
      SEQ_MIN_COLUMN,
      Math.ceil(textWidth(participant.label, NODE_FONT)) + PADDING_X * 2,
    );
    columns.push({ ...participant, width, centerX: cursor + width / 2 });
    cursor += width + SEQ_GAP;
  }

  const rows = Array.from({ length: eventCount }, (_, index) => ({
    y: SEQ_HEADER + index * SEQ_ROW,
    height: SEQ_ROW,
  }));

  return {
    columns,
    rows,
    headerHeight: SEQ_HEADER,
    width: Math.max(0, cursor - SEQ_GAP),
    height: SEQ_HEADER + eventCount * SEQ_ROW + 12,
  };
}

/* -------------------------------------------------------------------------- */
/* Fitting a drawing to the space it gets                                       */
/* -------------------------------------------------------------------------- */

/** Below this the labels stop being readable; scroll instead of shrinking further. */
export const MIN_SCALE = 0.55;
/** Above this a three-node diagram would look like a poster. */
export const MAX_SCALE = 1.3;

/**
 * How much to scale a drawing for the width it was actually given.
 *
 * A diagram has no business being rendered at whatever size its node labels
 * happened to add up to. Wide ones shrink to fit, small ones grow a little so
 * they do not sit lost in a wide row, and the shrinking stops where the text
 * stops being readable — past that the caller scrolls instead.
 */
export function fitScale(available: number, natural: number): number {
  if (!(available > 0) || !(natural > 0)) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, available / natural));
}

/**
 * True when the drawing still does not fit after shrinking as far as it may,
 * or when the reader has zoomed a fitted drawing past the row.
 */
export function overflowsAfterFit(available: number, natural: number, zoom = 1): boolean {
  if (!(available > 0) || !(natural > 0)) return false;
  return natural * fitScale(available, natural) * zoom > available + 0.5;
}
