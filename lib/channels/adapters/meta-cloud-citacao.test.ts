import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OutboundEnvelope } from "@/lib/channels/types";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("../meta/credentials", () => ({
  resolveMetaCreds: async () => ({ phoneNumberId: "pn1", token: "tok" }),
}));

const { metaCloudAdapter } = await import("./meta-cloud");

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(
    new Response(JSON.stringify({ messages: [{ id: "wamid.NOVO" }] }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const envelope = (extra: Record<string, unknown> = {}) =>
  ({
    organizationId: "org1",
    sessionRef: "pn1",
    to: "5511999999999",
    body: "oi",
    ...extra,
  }) as unknown as OutboundEnvelope;

function corpoEnviado(): Record<string, unknown> {
  return JSON.parse(String(fetchMock.mock.calls[0]![1].body));
}

describe("meta_cloud — citação pela Cloud API", () => {
  it("com replyToExternalId, o envio leva context.message_id", async () => {
    await metaCloudAdapter.send(envelope({ replyToExternalId: "wamid.CITADA" }));
    expect(corpoEnviado().context).toEqual({ message_id: "wamid.CITADA" });
  });

  it("sem replyToExternalId, não há context (envio solto, como antes)", async () => {
    await metaCloudAdapter.send(envelope());
    expect("context" in corpoEnviado()).toBe(false);
  });
});
