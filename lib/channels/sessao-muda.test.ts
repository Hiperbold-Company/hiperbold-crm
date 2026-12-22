import { describe, expect, it } from "vitest";

import { PREFIXO_DO_AVISO, vigiarSessaoMuda, type SessaoVigiada } from "./sessao-muda";

/** Banco de memória que aplica os filtros: a consulta errada não acha a linha. */
const AGORA = Date.parse("2026-12-22T15:00:00.000Z");
const ha = (min: number) => new Date(AGORA - min * 60_000).toISOString();
type Linha = Record<string, unknown>;

function banco(messages: Linha[], avisos: Linha[] = []) {
  const t: Record<string, Linha[]> = {
    messages: messages.map((m) => ({ organization_id: "o", channel_session_id: "s", direction: "outbound", ack: 0, ...m })),
    agent_inbox_items: avisos,
    organizations: [{ id: "o", timezone: "America/Sao_Paulo" }],
  };
  const from = (nome: string) => {
    const f: Array<(l: Linha) => boolean> = [];
    let patch: Linha | null = null;
    const rodar = () => {
      const achou = (t[nome] ?? []).filter((l) => f.every((x) => x(l)));
      if (patch) achou.forEach((l) => Object.assign(l, patch));
      return achou;
    };
    const q: Record<string, unknown> = {
      select: () => q, order: () => q, limit: () => q,
      update: (p: Linha) => ((patch = p), q),
      insert: async (l: Linha) => (t[nome]!.push({ id: `a${t[nome]!.length}`, status: "open", ...l }), { error: null }),
      eq: (c: string, v: unknown) => (f.push((l) => l[c] === v), q),
      in: (c: string, v: unknown[]) => (f.push((l) => v.includes(l[c])), q),
      gte: (c: string, v: string) => (f.push((l) => (l[c] as string) >= v), q),
      like: (c: string, v: string) => (f.push((l) => String(l[c]).startsWith(v.replace("%", ""))), q),
      maybeSingle: async () => ({ data: rodar()[0] ?? null, error: null }),
      then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: rodar(), error: null }).then(ok),
    };
    return q;
  };
  return { admin: { from } as never, avisos };
}
const sessao = (extra: Partial<SessaoVigiada> = {}): SessaoVigiada => ({
  id: "s", organization_id: "o", status: "WORKING", apelido: "Vendas", mudancaDeStatusEm: NaN, ...extra,
});
const presos = [
  { status: "sent", contact_id: "c1", created_at: ha(20) },
  { status: "sent", contact_id: "c2", created_at: ha(12) },
];

describe("o número conectado que não entrega", () => {
  it("avisa a equipe uma vez, com a hora no fuso da empresa", async () => {
    const b = banco(presos);
    expect(await vigiarSessaoMuda(b.admin, sessao(), AGORA)).toBe("avisado");
    expect(b.avisos).toHaveLength(1);
    expect(b.avisos[0]).toMatchObject({ kind: "channel_number_alert", severity: "critical", ref_id: "s" });
    expect(b.avisos[0]!.body).toContain("11:40");
    expect(await vigiarSessaoMuda(b.admin, sessao(), AGORA)).toBe("sem_mudanca");
    expect(b.avisos).toHaveLength(1);
  });

  it.each([
    ["um contato só (celular dele desligado)", [presos[0]!, { ...presos[1]!, contact_id: "c1" }], {}],
    ["cliente escreveu na última hora", [...presos, { direction: "inbound", contact_id: "c3", created_at: ha(30) }], {}],
    ["envio confirmado depois dos presos", [...presos, { status: "sent", ack: 1, contact_id: "c3", created_at: ha(6) }], {}],
    ["envio recente, ainda no prazo", presos.map((p) => ({ ...p, created_at: ha(2) })), {}],
    ["reconectou depois dos envios", presos, { mudancaDeStatusEm: AGORA - 6 * 60_000 }],
    ["conexão já caída, que tem o aviso dela", presos, { status: "FAILED" }],
    ["não deu para perguntar ao servidor", presos, { status: null }],
    ["mensagens de outra conexão", presos.map((p) => ({ ...p, channel_session_id: "outra" })), {}],
  ])("não avisa: %s", async (_nome, msgs, extra) => {
    const b = banco(msgs as Linha[]);
    expect(await vigiarSessaoMuda(b.admin, sessao(extra), AGORA)).toBe("sem_mudanca");
    expect(b.avisos).toHaveLength(0);
  });

  it("fecha o próprio aviso quando volta, e não o alerta de outro motivo", async () => {
    const aberto = { organization_id: "o", kind: "channel_number_alert", status: "open", ref_id: "s" };
    const b = banco([{ direction: "inbound", contact_id: "c", created_at: ha(1) }], [
      { id: "1", title: `${PREFIXO_DO_AVISO} x`, ...aberto },
      { id: "2", title: "Número SUSPENSO", ...aberto },
    ]);
    expect(await vigiarSessaoMuda(b.admin, sessao(), AGORA)).toBe("resolvido");
    expect(b.avisos.map((a) => a.status)).toEqual(["resolved", "open"]);
  });
});
