/** Com o Modo TV aberto, o aviso novo da Central não toca; fora dele, toca. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentInboxItem } from "@/hooks/ai/useAgentInbox";
import { useSonsDaCentral } from "@/hooks/notifications/useSonsDaCentral";
import { playSound } from "@/lib/notifications/sounds";
import { sonsNovos } from "@/lib/notifications/sons-da-org";

vi.mock("@/lib/notifications/sounds", () => ({ playSound: vi.fn() }));

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const item = (id: string) => ({ id, kind: "handoff", ref_kind: null, title: "x" }) as unknown as AgentInboxItem;

function chegaUmAviso() {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data: {} }), { status: 200 }));
  const qc = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const { rerender } = renderHook(({ avisos }) => useSonsDaCentral(avisos), {
    wrapper,
    initialProps: { avisos: [item("a")] },
  });
  rerender({ avisos: [item("a"), item("b")] });
}

describe("sons da Central", () => {
  it("o aviso do teste é um que toca", () => {
    expect(sonsNovos(new Set(["a"]), [item("b")])).toHaveLength(1);
  });
  it("sem a TV, toca", () => {
    chegaUmAviso();
    expect(playSound).toHaveBeenCalledTimes(1);
  });
  it("com a TV aberta, não toca", () => {
    document.body.innerHTML = "<div data-modo-tv></div>";
    chegaUmAviso();
    expect(playSound).not.toHaveBeenCalled();
  });
});
