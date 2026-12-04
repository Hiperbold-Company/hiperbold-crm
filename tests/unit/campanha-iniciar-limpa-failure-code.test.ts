/**
 * `iniciarAcao` (lib/campanhas/acoes.ts) × retomar uma campanha PAUSADA por
 * assinatura suspensa (lib/campanhas/rodada.ts grava failure_code=
 * 'assinatura_suspensa'). Sem limpar `failure_code` ao retomar, a tela
 * (app/app/campaigns/[id]/_client.tsx) continuava mostrando "a conta está
 * suspensa" mesmo depois de a assinatura ter sido regularizada e a campanha
 * voltar a rodar. Correção segunda rodada F4, item 5.
 */
import { describe, expect, it } from "vitest";

import { iniciarAcao, prepararAcao, type CampanhaCarregada } from "@/lib/campanhas/acoes";

function campanhaPausada(): CampanhaCarregada {
  return {
    id: "campanha-1",
    organization_id: "org-1",
    name: "Campanha de teste",
    status: "paused",
    channel_session_id: "canal-1",
    message_body: "Olá {{nome}}",
    base_legal: "consent",
    lia_ref: null,
    audience_filter: null,
    audience_version: 1,
    content_version: 1,
    scheduled_at: null,
    intervalo_segundos: null,
    janela_inicio_hora: null,
    janela_fim_hora: null,
    teto_diario: null,
    teto_horario: null,
    description: null,
    message_mode: "text",
    provider_template_name: null,
    provider_template_language: null,
    provider_template_variables: null,
    velocidade: "gradual",
    split_messages: false,
  };
}

function fakeAdmin(updatePayloads: Record<string, unknown>[]) {
  return {
    from: (tabela: string) => {
      if (tabela === "campaign_recipients") {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({ count: 3, data: null, error: null }),
            }),
          }),
        };
      }
      if (tabela === "campaigns") {
        return {
          update: (payload: Record<string, unknown>) => {
            updatePayloads.push(payload);
            return {
              eq: () => ({
                eq: () => ({
                  select: async () => ({ data: [{ id: "campanha-1" }], error: null }),
                }),
              }),
            };
          },
        };
      }
      throw new Error(`tabela não esperada no teste: ${tabela}`);
    },
  };
}

describe("iniciarAcao × failure_code (correção segunda rodada F4, item 5)", () => {
  it("retomar de 'paused' limpa failure_code (null) no mesmo UPDATE que volta para 'running'", async () => {
    const updatePayloads: Record<string, unknown>[] = [];
    const admin = fakeAdmin(updatePayloads);

    const resultado = await iniciarAcao(admin as never, campanhaPausada(), new Date());

    expect(resultado).toMatchObject({ ok: true, retomada: true });
    expect(updatePayloads).toHaveLength(1);
    expect(updatePayloads[0]).toMatchObject({ status: "running", failure_code: null });
  });
});

/**
 * D-251: com imagem, o texto da campanha vira legenda, e a legenda vai até 1024
 * caracteres. `faltaParaEnviar` cobra isso antes de `draft → preparing` — e,
 * por ser a mesma função, também antes de iniciar, agendar e testar.
 */
describe("prepararAcao × legenda com imagem (D-251)", () => {
  const rascunhoComImagem = (message_body: string): CampanhaCarregada => ({
    ...campanhaPausada(),
    status: "draft",
    message_body,
    media_storage_path: "org-1/campanhas/c/x.jpg",
    media_mime: "image/jpeg",
    media_filename: "x.jpg",
    media_size_bytes: 10,
  });

  it("⭐ texto de 1025 com imagem → 422 antes de qualquer update", async () => {
    const updatePayloads: Record<string, unknown>[] = [];
    const resultado = await prepararAcao(fakeAdmin(updatePayloads) as never, rascunhoComImagem("a".repeat(1025)), new Date());
    expect(resultado).toMatchObject({
      ok: false,
      codigo: "campanha_conteudo_invalido",
      status: 422,
      mensagem: "Com imagem, o texto vira legenda e vai até 1024 caracteres.",
    });
    expect(updatePayloads).toHaveLength(0);
  });

  it("⭐ retomar campanha pausada com imagem e texto longo também recusa (mesma régua)", async () => {
    const updatePayloads: Record<string, unknown>[] = [];
    const pausada = { ...rascunhoComImagem("a".repeat(1025)), status: "paused" as const };
    const resultado = await iniciarAcao(fakeAdmin(updatePayloads) as never, pausada, new Date());
    expect(resultado).toMatchObject({ ok: false, codigo: "campanha_conteudo_invalido", status: 422 });
    expect(updatePayloads).toHaveLength(0);
  });

  it("sem imagem, o mesmo texto longo não é barrado por esta régua", async () => {
    const updatePayloads: Record<string, unknown>[] = [];
    const semImagem = { ...campanhaPausada(), message_body: "a".repeat(1025) };
    const resultado = await iniciarAcao(fakeAdmin(updatePayloads) as never, semImagem, new Date());
    expect(resultado).toMatchObject({ ok: true, retomada: true });
  });
});
