import { expect, it } from "vitest";
import { parseFlowchart } from "./flowchart";
import { layoutFlowchart } from "./layout";
import * as flow from "./flowchart";

const source = `flowchart TD
A --> B --> C
C -.换人继续.-> D[转派]
D --> B
C -->|尚未彻底修复| E[初步完工]
C --> F[完工] --> G --> H
E --> I --> G`;

it("retains compact dotted edges and branch names", () => {
  const chart = parseFlowchart(source)!;
  expect(chart.skipped).toEqual([]);
  expect(chart.edges[2].label).toBe("换人继续");
});

it("keeps common completion after a repeated node and rejects broken walks", () => {
  const chart = parseFlowchart(source)!;
  const routes = flow.flowRoutes(chart.edges, { 转派: "A B C D B C F G H", broken: "A H" });
  expect(routes.map((r) => r.name)).toEqual(["转派"]);
  expect(routes[0].nodes.has("F")).toBe(true);
  expect(routes[0].edges.has("C>F")).toBe(true);
  expect(routes[0].nodes.has("E")).toBe(false);
});

it.each(["TD", "BT", "LR", "RL"])("separates labels and stays within %s bounds", (dir) => {
  const layout = layoutFlowchart(parseFlowchart(source.replace("TD", dir))!);
  for (const e of layout.edges) {
    for (const s of e.segments) {
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.y).toBeGreaterThanOrEqual(0);
      expect(s.x + s.width).toBeLessThanOrEqual(layout.width + 1);
      expect(s.y + s.height).toBeLessThanOrEqual(layout.height + 1);
    }
  }
  const labels = layout.edges.flatMap((e) => (e.labelAt ? [e.labelAt] : []));
  for (let i = 0; i < labels.length; i += 1) {
    for (let j = i + 1; j < labels.length; j += 1) {
      const a = labels[i];
      const b = labels[j];
      const overlaps =
        Math.abs(a.x - b.x) < (a.width + b.width) / 2 &&
        Math.abs(a.y - b.y) < (a.height + b.height) / 2;
      expect(overlaps).toBe(false);
    }
  }
});

it("marks return edges so the renderer can highlight back-loops", () => {
  const l = layoutFlowchart(parseFlowchart(source)!);
  const back = l.edges.find((e) => e.from === "D" && e.to === "B")!;
  const forward = l.edges.find((e) => e.from === "A" && e.to === "B")!;
  expect(back.returnEdge).toBe(true);
  expect(back.arrowAt).not.toBeNull();
  expect(forward.returnEdge).toBe(false);
});

it("keeps undirected links plain and marks self-loops as return edges without clipping", () => {
  const l = layoutFlowchart(parseFlowchart("flowchart TD\nA --> A\nA --- B")!);
  expect(l.edges[0].returnEdge).toBe(true);
  expect(l.edges[0].arrowAt).not.toBeNull();
  expect(l.edges[1].arrowAt).toBeNull();
  for (const e of l.edges) {
    for (const s of e.segments) {
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.y).toBeGreaterThanOrEqual(0);
      expect(s.x + s.width).toBeLessThanOrEqual(l.width + 1);
      expect(s.y + s.height).toBeLessThanOrEqual(l.height + 1);
    }
  }
});
