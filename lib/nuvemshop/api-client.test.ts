import { afterEach, expect, it, vi } from "vitest";
import { NuvemshopApiClient } from "./api-client";

const client = new NuvemshopApiClient({ storeId: "123", accessToken: "test-token" });

afterEach(() => vi.unstubAllGlobals());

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
