import { describe, expect, it } from "vitest";

import { travasDoComposer, type ContextoDasTravas, type ConversaDasTravas } from "@/lib/inbox/travas-do-composer";

const AGORA = new Date("2026-12-22T15:00:00Z");
const ctx = (over: Partial<ContextoDasTravas> = {}): ContextoDasTravas => ({
  agora: AGORA,
  t: (s) => s,
  usuarioId: "eu",
  suporteSomenteLeitura: false,
  podeResponder: true,
  bloqueioPelaConexao: null,
  bloquearAteAssumir: false,
  participaDoAtendimento: false,
  ...over,
});
const conversa = (over: Partial<ConversaDasTravas> = {}): ConversaDasTravas => ({
  status: "open",
  assigned_to_user_id: "outra",
  last_inbound_at: "2026-12-22T14:00:00Z",
  contacts: { is_blocked: false, is_anonymized: false },
  channel_sessions: { provider: "meta_cloud" },
  ...over,
});

describe("as travas do campo de mensagem, no Chat e por cima do funil", () => {
  it("conversa livre: nada trava", () => {
    expect(travasDoComposer(conversa(), ctx())).toEqual({
      motivoDaJanela: null,
      semPermissao: null,
      blockedReason: null,
      janelaFechada: null,
      janelaSoDe24h: false,
      disabled: false,
      aguardandoAssumir: false,
    });
  });

  it("24h vencidas na API oficial: barra a resposta, e é SÓ a janela", () => {
    const r = travasDoComposer(conversa({ last_inbound_at: "2026-12-20T14:00:00Z" }), ctx());
    expect(r.janelaFechada).toMatch(/A janela de 24h fechou há/);
    expect(r.janelaSoDe24h).toBe(true);
    const qr = conversa({ last_inbound_at: "2026-12-20T14:00:00Z", channel_sessions: { provider: "uazapi" } });
    expect(travasDoComposer(qr, ctx()).janelaFechada).toBeNull();
  });

  it("perfil sem permissão e conexão de outra pessoa barram a resposta, e não são 'só a janela'", () => {
    const vencida = conversa({ last_inbound_at: "2026-12-20T14:00:00Z" });
    expect(travasDoComposer(conversa(), ctx({ podeResponder: false })).janelaFechada).toMatch(/Seu perfil não responde/);
    expect(travasDoComposer(conversa(), ctx({ bloqueioPelaConexao: "outra conexão" })).janelaFechada).toBe("outra conexão");
    expect(travasDoComposer(vencida, ctx({ podeResponder: false })).janelaSoDe24h).toBe(false);
    expect(travasDoComposer(vencida, ctx({ bloqueioPelaConexao: "x" })).janelaSoDe24h).toBe(false);
  });

  it("contato bloqueado, suporte de leitura e conversa fechada travam o campo inteiro", () => {
    expect(travasDoComposer(conversa({ contacts: { is_blocked: true } }), ctx()).blockedReason).toMatch(/Contato bloqueado/);
    expect(travasDoComposer(conversa(), ctx({ suporteSomenteLeitura: true })).blockedReason).toMatch(/somente leitura/);
    expect(travasDoComposer(conversa({ status: "closed" }), ctx()).disabled).toBe(true);
  });

  it("assumir antes de responder: trava quem não é dono nem participa", () => {
    const ligada = { bloquearAteAssumir: true };
    expect(travasDoComposer(conversa(), ctx(ligada)).aguardandoAssumir).toBe(true);
    expect(travasDoComposer(conversa({ assigned_to_user_id: "eu" }), ctx(ligada)).aguardandoAssumir).toBe(false);
    expect(travasDoComposer(conversa(), ctx({ ...ligada, participaDoAtendimento: true })).aguardandoAssumir).toBe(false);
  });
});
