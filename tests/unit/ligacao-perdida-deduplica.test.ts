/**
 * LIGAÇÃO PERDIDA DEDUPLICADA NA PUBLICAÇÃO: no máximo um `voice_call.missed` por (organização,
 * contato — ou número, sem contato) a cada 30 minutos. Quem liga e deixa cair dez vezes gera UM
 * aviso, não dez mensagens (cota do canal; identificador de chamada forjado).
 *
 * O dublê é só o banco: guarda os eventos emitidos e responde à consulta de "aviso recente" filtrando
 * pelas colunas que a função pede, para que um filtro errado (sem organização, sem contato) apareça.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  EVENTO_LIGACAO_PERDIDA,
  JANELA_DE_DEDUPLICACAO_MS,
  publicarLigacaoPerdida,
} from "@/lib/voip/evento-de-ligacao-perdida";

type Evento = Record<string, unknown> & { created_at: string; payload: Record<string, unknown> };

function bancoFake(opts: { leituraFalha?: boolean } = {}) {
  const eventos: Evento[] = [];
  const admin = {
    from(tabela: string) {
      expect(tabela).toBe("event_log");
      const filtros: Array<(e: Evento) => boolean> = [];
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => {
          filtros.push((e) => (col === "payload->>peer_phone" ? e.payload.peer_phone === v : e[col] === v));
          return q;
        },
        gte: (col: string, v: string) => {
          filtros.push((e) => String(e[col]) >= v);
          return q;
        },
        limit: async () =>
          opts.leituraFalha
            ? { data: null, error: { message: "fora do ar" } }
            : { data: eventos.filter((e) => filtros.every((f) => f(e))), error: null },
      };
      return q;
    },
    rpc: async (_nome: string, a: Record<string, unknown>) => {
      eventos.push({
        organization_id: a.p_organization_id,
        event_type: a.p_event_type,
        entity_id: a.p_entity_id,
        payload: a.p_payload as Record<string, unknown>,
        created_at: new Date().toISOString(),
      });
      return { data: "id", error: null };
    },
  };
  return { admin: admin as never, eventos };
}

const ORG = "org-a";
const base = { organizationId: ORG, contactId: "contato-1", peerPhone: "5527999990000", endReason: "timeout" };

describe("publicarLigacaoPerdida deduplica por contato/número", () => {
  it("a segunda ligação perdida do mesmo contato na janela não publica", async () => {
    const { admin, eventos } = bancoFake();
    expect(await publicarLigacaoPerdida(admin, { ...base, callId: "c1" })).toBe(true);
    expect(await publicarLigacaoPerdida(admin, { ...base, callId: "c2" })).toBe(false);
    expect(eventos).toHaveLength(1);
    expect(eventos[0]!.event_type).toBe(EVENTO_LIGACAO_PERDIDA);
  });

  it("CONTROLE: outro contato, e o mesmo contato em outra organização, publicam", async () => {
    const { admin, eventos } = bancoFake();
    await publicarLigacaoPerdida(admin, { ...base, callId: "c1" });
    expect(await publicarLigacaoPerdida(admin, { ...base, contactId: "contato-2", callId: "c2" })).toBe(true);
    expect(await publicarLigacaoPerdida(admin, { ...base, organizationId: "org-b", callId: "c3" })).toBe(true);
    expect(eventos).toHaveLength(3);
  });

  it("sem contato, deduplica pelo número de quem ligou", async () => {
    const { admin, eventos } = bancoFake();
    const semContato = { ...base, contactId: null };
    expect(await publicarLigacaoPerdida(admin, { ...semContato, callId: "c1" })).toBe(true);
    expect(await publicarLigacaoPerdida(admin, { ...semContato, callId: "c2" })).toBe(false);
    expect(await publicarLigacaoPerdida(admin, { ...semContato, peerPhone: "5527888880000", callId: "c3" })).toBe(true);
    expect(eventos).toHaveLength(2);
  });

  it("passada a janela, o mesmo contato volta a publicar", async () => {
    const { admin, eventos } = bancoFake();
    await publicarLigacaoPerdida(admin, { ...base, callId: "c1" });
    eventos[0]!.created_at = new Date(Date.now() - JANELA_DE_DEDUPLICACAO_MS - 60_000).toISOString();
    expect(await publicarLigacaoPerdida(admin, { ...base, callId: "c2" })).toBe(true);
    expect(eventos).toHaveLength(2);
  });

  it("leitura que falha não cala o aviso", async () => {
    const { admin, eventos } = bancoFake({ leituraFalha: true });
    expect(await publicarLigacaoPerdida(admin, { ...base, callId: "c1" })).toBe(true);
    expect(eventos).toHaveLength(1);
  });
});
