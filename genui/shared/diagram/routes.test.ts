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
      for (const { labelAt: l } of layout.edges)
        if (l)
          expect(
            s.x + s.width <= l.x - l.width / 2 ||
              s.x >= l.x + l.width / 2 ||
              s.y + s.height <= l.y - l.height / 2 ||
              s.y >= l.y + l.height / 2,
          ).toBe(true);
    }
  }
});

it("enters a return target from the side and keeps tall flows compact", () => {
  const l = layoutFlowchart(parseFlowchart(source)!);
  const back = l.edges.find((e) => e.from === "D")!;
  const node = l.nodes.find((n) => n.id === "B")!;
  expect(back.arrowAt).toEqual({ x: node.x, y: node.y + node.height / 2, direction: "right" });
  expect(l.width).toBeLessThan(400);
  expect(back.returnEdge).toBe(true);
});

it("keeps undirected links plain and routes a root loop without clipping", () => {
  const l = layoutFlowchart(parseFlowchart("flowchart TD\nA --> A\nA --- B")!);
  expect(l.edges[0].arrowAt?.direction).toBe("right");
  expect(l.edges[1].arrowAt).toBeNull();
});
