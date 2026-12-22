import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Callback = (s: string) => void;
const mock = vi.hoisted(() => ({ channel: vi.fn(), remove: vi.fn(), callbacks: [] as Callback[] }));

vi.mock("@/lib/supabase/browser", () => ({
  prepareRealtimeAuthentication: async () => {},
  createClient: () => ({ channel: mock.channel, removeChannel: mock.remove }),
}));

import { useRealtimeChannel } from "@/hooks/realtime/useRealtimeChannel";

function aba(estado: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => estado });
  document.dispatchEvent(new Event("visibilitychange"));
}
const passar = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  mock.callbacks = [];
  mock.channel.mockReset().mockImplementation(() => {
    const canal = {
      on: () => canal,
      subscribe: (cb: Callback) => (mock.callbacks.push(cb), canal),
    };
    return canal;
  });
  mock.remove.mockReset();
});
afterEach(() => {
  aba("visible");
  vi.useRealTimers();
});

async function montar(pausarOculta?: boolean) {
  const entregas: unknown[] = [];
  renderHook(() =>
    useRealtimeChannel({ name: "quadro", onChange: (p) => entregas.push(p), pausarOculta }),
  );
  await act(async () => {});
  await act(async () => mock.callbacks[0]!("SUBSCRIBED"));
  return entregas;
}

it("solta o canal na aba oculta e, na volta, reassina e avisa para reler", async () => {
  const entregas = await montar(true);
  await act(async () => aba("hidden"));
  await passar(60_000);
  expect(mock.remove).toHaveBeenCalledTimes(1);

  await act(async () => aba("visible"));
  await passar(0);
  expect(mock.channel).toHaveBeenCalledTimes(2);
  expect(entregas).toEqual([]);
  await act(async () => mock.callbacks[1]!("SUBSCRIBED"));
  expect(entregas).toEqual([{ tipo: "reassinado" }]);
});

it("a volta da pausa não conta como entrega perdida", async () => {
  const { result } = renderHook(() =>
    useRealtimeChannel({ name: "quadro", onChange: () => {}, pausarOculta: true }),
  );
  await act(async () => {});
  await act(async () => aba("hidden"));
  await passar(60_000);
  const antesDaVolta = Date.now();
  await act(async () => aba("visible"));
  expect(result.current.ultimaEntrega.current).toBeGreaterThanOrEqual(antesDaVolta);
});

it("troca rápida de aba não derruba o canal", async () => {
  await montar(true);
  await act(async () => aba("hidden"));
  await passar(30_000);
  await act(async () => aba("visible"));
  await passar(60_000);
  expect(mock.remove).not.toHaveBeenCalled();
});

it("quem não pede continua assinado com a aba oculta", async () => {
  await montar();
  await act(async () => aba("hidden"));
  await passar(600_000);
  expect(mock.remove).not.toHaveBeenCalled();
});
