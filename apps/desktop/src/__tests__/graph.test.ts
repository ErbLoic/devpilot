import { describe, expect, it } from "vitest";
import { branchesOf, layoutGraph, type Commit } from "@/pages/GitGraph";

const c = (hash: string, parents: string[], refs: Commit["refs"] = []): Commit => ({ hash, parents, refs, author: "T", date: "2026-01-01", subject: hash });

describe("layoutGraph", () => {
  it("garde un historique linéaire sur une seule voie", () => {
    const { nodes, width } = layoutGraph([c("c", ["b"]), c("b", ["a"]), c("a", [])]);
    expect(width).toBe(1);
    expect(nodes.every((n) => n.lane === 0)).toBe(true);
  });

  it("place une branche sur une voie distincte et garde le tronc à gauche", () => {
    // D -> merge(M) <- feature F2,F1 ; tronc : M, C, B, A
    const commits = [c("D", ["M"]), c("M", ["C", "F2"]), c("F2", ["F1"]), c("F1", ["B"]), c("C", ["B"]), c("B", ["A"]), c("A", [])];
    const { nodes, edges, width } = layoutGraph(commits);
    const lane = (h: string) => nodes.find((n) => n.c.hash === h)!.lane;
    expect(width).toBe(2);
    expect(["D", "M", "C", "B", "A"].map(lane)).toEqual([0, 0, 0, 0, 0]);
    expect(lane("F1")).toBe(1);
    expect(edges.filter((e) => e.merge)).toHaveLength(1);
    // une arête par parent
    expect(edges).toHaveLength(commits.reduce((n, x) => n + x.parents.length, 0));
  });

  it("prolonge une arête dont le parent est hors de la fenêtre", () => {
    const { edges } = layoutGraph([c("b", ["a"])]);
    expect(edges[0]!.to.row).toBe(1);
  });

  it("donne une couleur différente à chaque branche", () => {
    const { nodes } = layoutGraph([c("x", ["m"]), c("y", ["m"]), c("m", [])]);
    expect(new Set(nodes.map((n) => n.color)).size).toBeGreaterThan(1);
  });
});

describe("branchesOf", () => {
  it("préfère la référence locale et ignore les tags", () => {
    const b = branchesOf(c("a", [], [
      { name: "origin/feature/x", kind: "remote" },
      { name: "feature/x", kind: "local" },
      { name: "origin/main", kind: "remote" },
      { name: "v1.0", kind: "tag" },
    ]));
    expect(b.map((g) => g.ref)).toEqual(["feature/x", "origin/main"]);
  });
});
