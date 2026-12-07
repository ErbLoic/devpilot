import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LifecycleView } from "@/components/Reports";
import type { LifecycleReport } from "@/lib/types";

const report: LifecycleReport = {
  project: "demo",
  action: "start",
  dry_run: false,
  success: false,
  steps: [
    { step: "composer install", status: "ok", message: "composer install", duration_ms: 4200 },
    {
      step: "composer audit",
      status: "error",
      message: "composer audit → code 1",
      output: "Found 1 security vulnerability advisory",
      hint: "composer audit a trouvé des failles de sécurité.",
      fixes: [
        { label: "Relancer", action: "retry" },
        { label: "Ignorer cette étape et relancer", action: "skip", arg: "composer audit" },
      ],
    },
    { step: "symfony server:start", status: "skipped", message: "non lancée : une étape précédente a échoué" },
  ],
};

describe("LifecycleView", () => {
  it("met en avant l'étape en échec avec sa sortie et son explication", () => {
    render(<LifecycleView reports={[report]} />);
    expect(screen.getByText("Échec à l'étape « composer audit »")).toBeTruthy();
    expect(screen.getByText("Found 1 security vulnerability advisory")).toBeTruthy();
    expect(screen.getByText("composer audit a trouvé des failles de sécurité.")).toBeTruthy();
  });

  it("relance en ignorant l'étape choisie", () => {
    const onRerun = vi.fn();
    render(<LifecycleView reports={[report]} onRerun={onRerun} />);
    fireEvent.click(screen.getByText("Ignorer cette étape et relancer"));
    expect(onRerun).toHaveBeenCalledWith(["composer audit"]);
    fireEvent.click(screen.getByText("Relancer"));
    expect(onRerun).toHaveBeenLastCalledWith([]);
  });
});
