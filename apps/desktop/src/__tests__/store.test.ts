import { beforeEach, describe, expect, it } from "vitest";
import { useApp } from "@/lib/store";
import { formatBytes, formatDuration } from "@/lib/utils";

const ev = (type: string, extra: object) => ({ run_id: "r", at: "2026-01-01T00:00:00Z", source: "test", kind: { type, ...extra } }) as never;

describe("journal des logs", () => {
  beforeEach(() => useApp.setState({ logs: [], logsPaused: false }));

  it("classe les événements par niveau", () => {
    const s = useApp.getState();
    s.pushEvent(ev("stdout", { line: "ok" }));
    s.pushEvent(ev("stderr", { line: "ko" }));
    s.pushEvent(ev("step_finished", { step: "docker", status: "error", message: "down" }));
    expect(useApp.getState().logs.map((l) => l.level)).toEqual(["out", "err", "err"]);
  });

  it("n'enregistre rien en pause", () => {
    useApp.getState().setLogsPaused(true);
    useApp.getState().pushEvent(ev("stdout", { line: "x" }));
    expect(useApp.getState().logs).toHaveLength(0);
  });

  it("limite la mémoire à 20 000 lignes (rotation)", () => {
    for (let i = 0; i < 20_005; i++) useApp.getState().pushEvent(ev("stdout", { line: String(i) }));
    const logs = useApp.getState().logs;
    expect(logs).toHaveLength(20_000);
    expect(logs.at(-1)!.text).toBe("20004");
  });
});

describe("formatage", () => {
  it("formate tailles et durées", () => {
    expect(formatBytes(1536)).toBe("1.5 Ko");
    expect(formatBytes(null)).toBe("—");
    expect(formatDuration(500)).toBe("500 ms");
    expect(formatDuration(65_000)).toBe("1 min 5 s");
  });
});
