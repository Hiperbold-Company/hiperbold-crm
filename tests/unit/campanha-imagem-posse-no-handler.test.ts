/**
 * A imagem da campanha (1091) mora em `{org}/campanhas/{campanha}/…`, fora da
 * pasta da conversa. O handler de envio só a aceita com `ctx.midiaDaCampanha`,
 * que só o servidor monta (a rodada e o teste da campanha) — nunca pelo corpo.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SendMessageInput } from "@/lib/schemas";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) },
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const CONV = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "66666666-6666-4666-8666-666666666666";
const OUTRA_CAMPANHA = "77777777-7777-4777-8777-777777777777";
const conversa = {
  id: CONV,
  organization_id: ORG,
  contact_id: "33333333-3333-4333-8333-333333333333",
  channel_session_id: "44444444-4444-4444-8444-444444444444",
  is_group: false,
  group_chat_id: null,
  contacts: { phone_number: "+5531999998888", wa_identity: null, is_blocked: false },
  channel_sessions: { provider: "waha", waha_session_name: "default", status: "WORKING", archived_at: null },
};
const base: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "webhook_source", id: `campaign:${CAMPANHA}` },
  requestId: "req-1",
};
const imagem = (caminho: string) =>
  ({ conversation_id: CONV, type: "image", body: "legenda", media_storage_path: caminho, media_mime: "image/jpeg" }) as SendMessageInput;

async function enviar(ctx: HandlerCtx, caminho: string) {
  vi.stubEnv("WAHA_API_BASE_URL", "");
  vi.stubEnv("WAHA_API_KEY", "");
  const duble = criarDubleDoHandler({ conversation: conversa, organizacao: { settings: {}, status: "active" } });
  const erro = await sendMessageHandler(duble.supabase, ctx, imagem(caminho)).then(
    () => null,
    (e: unknown) => e,
  );
  return { erro, mensagens: duble.mensagens };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("handler × imagem da campanha", () => {
  const DA_CAMPANHA = `${ORG}/campanhas/${CAMPANHA}/abc.jpg`;

  it("⭐ sem o ctx confiável, o caminho da campanha é recusado (é o que a rota pública alcança)", async () => {
    const { erro, mensagens } = await enviar(base, DA_CAMPANHA);
    expect(erro).toMatchObject({ code: "invalid_media_path" });
    expect(mensagens).toHaveLength(0);
  });

  it("⭐ com o ctx da MESMA campanha, passa da posse e a linha nasce apontando para a imagem", async () => {
    const { erro, mensagens } = await enviar({ ...base, midiaDaCampanha: { campaignId: CAMPANHA } }, DA_CAMPANHA);
    expect((erro as { code?: string } | null)?.code).not.toBe("invalid_media_path");
    expect(mensagens).toHaveLength(1);
    expect(mensagens[0]!.media_storage_path).toBe(DA_CAMPANHA);
  });

  it("⭐ ctx de outra campanha não abre a imagem desta", async () => {
    const { erro, mensagens } = await enviar({ ...base, midiaDaCampanha: { campaignId: OUTRA_CAMPANHA } }, DA_CAMPANHA);
    expect(erro).toMatchObject({ code: "invalid_media_path" });
    expect(mensagens).toHaveLength(0);
  });

  it("⭐ caminho de outra organização é recusado mesmo com o ctx", async () => {
    const { erro } = await enviar(
      { ...base, midiaDaCampanha: { campaignId: CAMPANHA } },
      `${OUTRA_ORG}/campanhas/${CAMPANHA}/abc.jpg`,
    );
    expect(erro).toMatchObject({ code: "invalid_media_path" });
  });

  it("escape do prefixo é recusado mesmo com o ctx", async () => {
    const { erro } = await enviar(
      { ...base, midiaDaCampanha: { campaignId: CAMPANHA } },
      `${ORG}/campanhas/${CAMPANHA}/../${OUTRA_CAMPANHA}/abc.jpg`,
    );
    expect(erro).toMatchObject({ code: "invalid_media_path" });
  });
});
