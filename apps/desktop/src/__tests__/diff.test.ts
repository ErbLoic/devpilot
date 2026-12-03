import { describe, expect, it } from "vitest";
import { toSideBySide } from "@/components/Diff";

describe("toSideBySide", () => {
  it("aligne suppressions et ajouts avec les bons numéros de ligne", () => {
    const patch = "@@ -1,3 +1,3 @@\n un\n-deux\n+DEUX\n trois";
    const rows = toSideBySide(patch);
    expect(rows[0]!.hunk).toContain("@@");
    expect(rows[1]).toMatchObject({ left: { n: 1, text: "un" }, right: { n: 1, text: "un" } });
    expect(rows[2]).toMatchObject({ left: { n: 2, text: "deux", kind: "del" }, right: { n: 2, text: "DEUX", kind: "add" } });
    expect(rows[3]).toMatchObject({ left: { n: 3 }, right: { n: 3 } });
  });

  it("gère les ajouts sans suppression", () => {
    const rows = toSideBySide("@@ -5,1 +5,2 @@\n a\n+b");
    expect(rows.at(-1)).toMatchObject({ left: undefined, right: { n: 6, text: "b", kind: "add" } });
  });
});
