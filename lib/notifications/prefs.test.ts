import { afterEach, describe, expect, it } from "vitest";

import { canalLigado, gravarAparelho, gravarCanal, lerAparelho, lerPrefs } from "./prefs";

describe("prefs de notificação", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("liga e desliga canal por categoria", () => {
    expect(canalLigado("lead_assigned", "in_app")).toBe(true);
    gravarCanal("lead_assigned", "in_app", false);
    expect(lerPrefs().lead_assigned.in_app).toBe(false);
    expect(canalLigado("lead_won", "push")).toBe(true);
  });

  it("o aparelho grava no interruptor legado `alerts.enabled`", () => {
    gravarAparelho(false);
    expect(window.localStorage.getItem("alerts.enabled")).toBe("0");
    expect(lerAparelho()).toBe(false);
    gravarAparelho(true);
    expect(window.localStorage.getItem("alerts.enabled")).toBe("1");
    expect(lerAparelho()).toBe(true);
  });

  it("o Push de mensagem é categoria comum: desligá-lo não desliga o aparelho nem as outras", () => {
    gravarCanal("message", "push", false);
    expect(window.localStorage.getItem("alerts.enabled")).toBeNull();
    expect(lerAparelho()).toBe(true);
    expect(canalLigado("message", "push")).toBe(false);
    expect(canalLigado("task_due", "push")).toBe(true);
  });

  it("compatibilidade: `alerts.enabled = 0` de antes da separação deixa o aparelho desligado", () => {
    window.localStorage.setItem("alerts.enabled", "0");
    expect(lerAparelho()).toBe(false);
    expect(canalLigado("task_due", "push")).toBe(false);
    expect(canalLigado("task_due", "in_app")).toBe(true);
  });
});
