/**
 * A cópia única do material da empresa mora em `{org}/materiais/{material}-{arquivo}`,
 * fora da pasta da conversa. O handler de envio só a aceita com
 * `ctx.midiaDoMaterial`, que só o servidor monta (`sendTurnMessage`, depois de o
 * preparo resolver o material na lista do agente) — nunca pelo corpo. Mesmo
 * desenho da imagem da campanha (`campanha-imagem-posse-no-handler.test.ts`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { destinoDoMaterialParaEnvio } from "@/lib/materiais/materiais";
import { isMaterialMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";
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
const MATERIAL = "66666666-6666-4666-8666-666666666666";
const OUTRO_MATERIAL = "77777777-7777-4777-8777-777777777777";
const ARQUIVO = "abcdefab-1234-4abc-8def-1234567890ab.pdf";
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
  actor: { type: "webhook_source", id: "agent-engine" },
  requestId: "req-1",
};
const documento = (caminho: string) =>
  ({
    conversation_id: CONV,
    type: "document",
    body: "Segue o catálogo",
    media_storage_path: caminho,
    media_mime: "application/pdf",
  }) as SendMessageInput;

async function enviar(ctx: HandlerCtx, caminho: string) {
  vi.stubEnv("WAHA_API_BASE_URL", "");
  vi.stubEnv("WAHA_API_KEY", "");
  const duble = criarDubleDoHandler({ conversation: conversa, organizacao: { settings: {}, status: "active" } });
  const erro = await sendMessageHandler(duble.supabase, ctx, documento(caminho)).then(
    () => null,
    (e: unknown) => e,
  );
  return { erro, mensagens: duble.mensagens };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const DO_MATERIAL = `${ORG}/materiais/${MATERIAL}-${ARQUIVO}`;

describe("destinoDoMaterialParaEnvio — uma cópia por material, na pasta da organização", () => {
  it("o destino não depende da conversa e é o MESMO em toda chamada (idempotente)", () => {
    const a = destinoDoMaterialParaEnvio(ORG, MATERIAL, `${ORG}/${ARQUIVO}`);
    const b = destinoDoMaterialParaEnvio(ORG, MATERIAL, `${ORG}/${ARQUIVO}`);
    expect(a).toBe(DO_MATERIAL);
    expect(b).toBe(a);
    expect(isMaterialMediaPathOwnedBy(a, ORG, MATERIAL)).toBe(true);
  });
});

describe("isMaterialMediaPathOwnedBy — só a cópia do material desta organização", () => {
  it.each([
    ["outra organização", `${OUTRA_ORG}/materiais/${MATERIAL}-${ARQUIVO}`],
    ["outro prefixo (pasta de conversa)", `${ORG}/${CONV}/${MATERIAL}-${ARQUIVO}`],
    ["outro prefixo (campanhas)", `${ORG}/campanhas/${MATERIAL}-${ARQUIVO}`],
    ["subpasta", `${ORG}/materiais/x/${MATERIAL}-${ARQUIVO}`],
    ["escape", `${ORG}/materiais/../${OUTRA_ORG}/materiais/${MATERIAL}-${ARQUIVO}`],
    ["nome fora da forma", `${ORG}/materiais/catalogo.pdf`],
    ["outro material", `${ORG}/materiais/${OUTRO_MATERIAL}-${ARQUIVO}`],
  ])("recusa %s", (_caso, caminho) => {
    expect(isMaterialMediaPathOwnedBy(caminho, ORG, MATERIAL)).toBe(false);
  });
});

describe("handler × cópia do material da empresa", () => {
  it("sem o ctx confiável, a cópia do material é recusada (é o que a rota pública alcança)", async () => {
    const { erro, mensagens } = await enviar(base, DO_MATERIAL);
    expect(erro).toMatchObject({ code: "invalid_media_path" });
    expect(mensagens).toHaveLength(0);
  });

  it("com o ctx do MESMO material, passa da posse e a linha aponta para a cópia", async () => {
    const { erro, mensagens } = await enviar({ ...base, midiaDoMaterial: { materialId: MATERIAL } }, DO_MATERIAL);
    expect((erro as { code?: string } | null)?.code).not.toBe("invalid_media_path");
    expect(mensagens).toHaveLength(1);
    expect(mensagens[0]!.media_storage_path).toBe(DO_MATERIAL);
  });

  it("ctx de outro material não abre a cópia deste", async () => {
    const { erro, mensagens } = await enviar({ ...base, midiaDoMaterial: { materialId: OUTRO_MATERIAL } }, DO_MATERIAL);
    expect(erro).toMatchObject({ code: "invalid_media_path" });
    expect(mensagens).toHaveLength(0);
  });

  it("cópia de outra organização é recusada mesmo com o ctx", async () => {
    const { erro } = await enviar(
      { ...base, midiaDoMaterial: { materialId: MATERIAL } },
      `${OUTRA_ORG}/materiais/${MATERIAL}-${ARQUIVO}`,
    );
    expect(erro).toMatchObject({ code: "invalid_media_path" });
  });

  it("outro prefixo da organização é recusado mesmo com o ctx", async () => {
    const { erro } = await enviar(
      { ...base, midiaDoMaterial: { materialId: MATERIAL } },
      `${ORG}/outra-pasta/${MATERIAL}-${ARQUIVO}`,
    );
    expect(erro).toMatchObject({ code: "invalid_media_path" });
  });
});
