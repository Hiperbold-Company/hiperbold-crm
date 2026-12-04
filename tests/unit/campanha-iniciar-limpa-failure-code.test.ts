/**
 * `iniciarAcao` (lib/campanhas/acoes.ts) × retomar uma campanha PAUSADA por
 * assinatura suspensa (lib/campanhas/rodada.ts grava failure_code=
 * 'assinatura_suspensa'). Sem limpar `failure_code` ao retomar, a tela
 * (app/app/campaigns/[id]/_client.tsx) continuava mostrando "a conta está
 * suspensa" mesmo depois de a assinatura ter sido regularizada e a campanha
 * voltar a rodar. Correção segunda rodada F4, item 5.
 */
import { describe, expect, it } from "vitest";

import { agendarAcao, iniciarAcao, prepararAcao, testarAcao, type CampanhaCarregada } from "@/lib/campanhas/acoes";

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
 * D-251: com imagem, o que vira legenda vai até 1024 caracteres. `faltaParaEnviar`
 * cobra isso antes de `draft → preparing`, de `ready → running/scheduled` e do
 * envio de teste. A RETOMADA (`paused → running`) não é barrada: a lista já
 * foi preparada e congelada. Com balões, só o 1º vira legenda.
 *
 * Este arquivo cobre a recusa no nível da campanha. A régua por destinatário
 * (`legenda_longa` na preparação) está em
 * `tests/unit/campanha-preparar-legenda-por-destinatario.test.ts`.
 */
describe("ações × legenda com imagem (D-251)", () => {
  const LEGENDA = "Com imagem, o texto vira legenda e vai até 1024 caracteres.";
  const comImagem = (status: CampanhaCarregada["status"], message_body: string, split_messages = false): CampanhaCarregada => ({
    ...campanhaPausada(),
    status,
    message_body,
    split_messages,
    media_storage_path: "org-1/campanhas/c/x.jpg",
    media_mime: "image/jpeg",
    media_filename: "x.jpg",
    media_size_bytes: 10,
  });
  const recusada = { ok: false, codigo: "campanha_conteudo_invalido", status: 422, mensagem: LEGENDA };

  it("⭐ preparar (draft) com 1025 → 422 antes de qualquer update", async () => {
    const updatePayloads: Record<string, unknown>[] = [];
    const r = await prepararAcao(fakeAdmin(updatePayloads) as never, comImagem("draft", "a".repeat(1025)), new Date());
    expect(r).toMatchObject(recusada);
    expect(updatePayloads).toHaveLength(0);
  });

  it("⭐ iniciar uma campanha pronta (ready) com 1025 → 422, sem update", async () => {
    const updatePayloads: Record<string, unknown>[] = [];
    const r = await iniciarAcao(fakeAdmin(updatePayloads) as never, comImagem("ready", "a".repeat(1025)), new Date());
    expect(r).toMatchObject(recusada);
    expect(updatePayloads).toHaveLength(0);
  });

  it("⭐ agendar uma campanha pronta com 1025 → 422", async () => {
    const agora = new Date("2026-12-04T12:00:00Z");
    const r = await agendarAcao({} as never, comImagem("ready", "a".repeat(1025)), new Date("2026-12-05T12:00:00Z"), agora);
    expect(r).toMatchObject(recusada);
  });

  it("⭐ testar com 1025 → 422 (mesmo pausada: o teste manda a legenda agora)", async () => {
    for (const status of ["draft", "paused"] as const) {
      const r = await testarAcao({} as never, comImagem(status, "a".repeat(1025)), "contato-1", new Date(), "America/Sao_Paulo");
      expect(r, status).toMatchObject(recusada);
    }
  });

  it("⭐ RETOMAR uma campanha pausada com imagem e texto longo segue retomando", async () => {
    const updatePayloads: Record<string, unknown>[] = [];
    const r = await iniciarAcao(fakeAdmin(updatePayloads) as never, comImagem("paused", "a".repeat(1025)), new Date());
    expect(r).toMatchObject({ ok: true, retomada: true });
    expect(updatePayloads[0]).toMatchObject({ status: "running" });
  });

  it("⭐ INICIAR AGORA uma agendada (veio de pausa) com imagem e texto longo segue iniciando — o cron também não confere", async () => {
    const updatePayloads: Record<string, unknown>[] = [];
    const r = await iniciarAcao(fakeAdmin(updatePayloads) as never, comImagem("scheduled", "a".repeat(1500)), new Date());
    expect(r).toMatchObject({ ok: true });
    expect(updatePayloads[0]).toMatchObject({ status: "running" });
  });

  it("⭐ RETOMAR com agenda (paused → scheduled) uma campanha com imagem e texto longo segue agendando", async () => {
    const updatePayloads: Record<string, unknown>[] = [];
    const agora = new Date("2026-12-04T12:00:00Z");
    const r = await agendarAcao(
      fakeAdmin(updatePayloads) as never,
      comImagem("paused", "a".repeat(1500)),
      new Date("2026-12-05T12:00:00Z"),
      agora,
    );
    expect(r).toMatchObject({ ok: true });
    expect(updatePayloads[0]).toMatchObject({ status: "scheduled" });
  });

  it("⭐ com balões, mede só o 1º balão: 1º curto passa, 1º longo recusa", async () => {
    const agora = new Date("2026-12-04T12:00:00Z");
    const passado = new Date("2026-12-03T12:00:00Z");
    const curtoPrimeiro = `Oi!\n\n${"a".repeat(1500)}`;
    // Passa da régua da legenda e para na conferência seguinte (data no passado).
    const passou = await agendarAcao({} as never, comImagem("ready", curtoPrimeiro, true), passado, agora);
    expect(passou).toMatchObject({ ok: false, codigo: "campanha_agenda_invalida" });
    // Sem balões, o mesmo texto é a legenda inteira.
    expect(await agendarAcao({} as never, comImagem("ready", curtoPrimeiro, false), passado, agora)).toMatchObject(recusada);
    const longoPrimeiro = `${"a".repeat(1025)}\n\nTchau`;
    expect(await agendarAcao({} as never, comImagem("ready", longoPrimeiro, true), passado, agora)).toMatchObject(recusada);
  });

  it("sem imagem, o mesmo texto longo não é barrado por esta régua", async () => {
    const updatePayloads: Record<string, unknown>[] = [];
    const semImagem = { ...campanhaPausada(), message_body: "a".repeat(1025) };
    const resultado = await iniciarAcao(fakeAdmin(updatePayloads) as never, semImagem, new Date());
    expect(resultado).toMatchObject({ ok: true, retomada: true });
  });
});
