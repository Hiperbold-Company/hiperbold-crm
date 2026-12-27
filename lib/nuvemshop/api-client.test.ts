import { afterEach, expect, it, vi } from "vitest";
import { NuvemshopApiClient } from "./api-client";

const client = new NuvemshopApiClient({ storeId: "123", accessToken: "test-token" });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps successful webhook deletion without a response body", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

  await expect(client.deleteWebhook(42)).resolves.toBeUndefined();
});

it("preserves the status and classification of an empty error response", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 429 })));

  await expect(client.getStore()).rejects.toMatchObject({
    name: "NuvemshopApiError",
    status: 429,
    code: "rate_limited",
    body: "",
  });
});

it("DELETE com 404 e corpo vazio é sucesso (webhook já removido)", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));

  await expect(client.deleteWebhook(42)).resolves.toBeUndefined();
});

it("404 com corpo, ou em GET, continua sendo erro", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 404 })));
  await expect(client.deleteWebhook(42)).rejects.toMatchObject({ status: 404, code: "not_found" });

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
  await expect(client.getStore()).rejects.toMatchObject({ status: 404, code: "not_found" });
});

function pendingUntilAbort<T>(signal: AbortSignal | null | undefined) {
  let cancel = () => {};
  const promise = new Promise<T>((_resolve, reject) => {
    cancel = () => reject(new Error("test finished"));
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  return { promise, cancel };
}

it("consulta travada termina no prazo de 15 s, como falha de rede", async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  let cancel = () => {};
  const fetcher = vi.fn<typeof fetch>().mockImplementationOnce((_url, options) => {
    const pending = pendingUntilAbort<Response>(options?.signal);
    cancel = pending.cancel;
    return pending.promise;
  });
  vi.stubGlobal("fetch", fetcher);

  const result = client.getStore().catch((error: unknown) => error);
  try {
    expect(timeout).toHaveBeenCalledWith(15_000);
    deadline.abort(new DOMException("Request timed out", "TimeoutError"));
    await expect(result).resolves.toMatchObject({ name: "NuvemshopApiError", status: 0, code: "network_error" });
  } finally {
    cancel();
    await result;
  }
});

it("o prazo também vale para o corpo da resposta que trava", async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  let cancel = () => {};
  const text = vi.fn<(signal: AbortSignal | null | undefined) => Promise<string>>((signal) => {
    const pending = pendingUntilAbort<string>(signal);
    cancel = pending.cancel;
    return pending.promise;
  });
  const fetcher = vi.fn<typeof fetch>(async (_url, options) => ({
    status: 200,
    ok: true,
    text: () => text(options?.signal),
  }) as Response);
  vi.stubGlobal("fetch", fetcher);

  const result = client.getStore().catch((error: unknown) => error);
  try {
    await vi.waitFor(() => expect(text).toHaveBeenCalledTimes(1));
    expect(timeout).toHaveBeenCalledWith(15_000);
    expect(text).toHaveBeenCalledWith(deadline.signal);

    deadline.abort(new DOMException("Response body timed out", "TimeoutError"));

    await expect(result).resolves.toMatchObject({ name: "NuvemshopApiError", status: 0, code: "network_error" });
  } finally {
    cancel();
    await result;
  }
});
