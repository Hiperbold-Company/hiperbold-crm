/**
 * O AVISO `troca_de_email_proposta` FECHA QUANDO A PROPOSTA DE E-MAIL SAI DE `pending`.
 *
 * A migration 1077 deu ao aviso um índice único parcial — um item NÃO RESOLVIDO por contato
 * (`status <> 'resolved'`) — e o gravador lê o 23505 como "já existe". Sem nada que o resolvesse,
 * o item ficava aberto para sempre e a próxima troca do mesmo contato não abria aviso nenhum.
 *
 * Aqui: confirmar, recusar (inclusive com a escrita do aceite barrada) e vencer resolvem o item do
 * contato, só dele e só da organização; e, depois disso, a próxima troca abre item novo. O falso de
 * Supabase emula o índice (o próprio índice é provado contra Postgres em
 * `tests/invariants/aviso-de-troca-de-email.test.ts`).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

type Linha = Record<string, unknown>;

const h = vi.hoisted(() => ({
  db: {} as Record<string, Record<string, unknown>[]>,
  erroNoAceite: null as Error | null,
}));

function clienteFalso() {
  return {
    from: (tabela: string) => {
      const filtros: ((l: Linha) => boolean)[] = [];
      let patch: Linha | null = null;
      let novo: Linha | null = null;
      const linhas = () => (h.db[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
      const executa = (): { data: unknown; error: { message: string; code?: string } | null } => {
        if (novo) {
          const n = novo;
          const tabelaAtual = (h.db[tabela] ??= []);
          const duplicado =
            tabela === "agent_inbox_items" &&
            n.kind === "troca_de_email_proposta" &&
            tabelaAtual.some(
              (l) =>
                l.kind === n.kind && l.organization_id === n.organization_id && l.ref_id === n.ref_id && l.status !== "resolved",
            );
          if (duplicado) return { data: null, error: { message: "duplicate key", code: "23505" } };
          const linha = { id: `item-${tabelaAtual.length + 1}`, ...n };
          tabelaAtual.push(linha);
          return { data: [linha], error: null };
        }
        const alvo = linhas();
        if (patch) for (const l of alvo) Object.assign(l, patch);
        return { data: alvo, error: null };
      };
      const b = {
        select: () => b,
        insert: (l: Linha) => ((novo = l), b),
        update: (p: Linha) => ((patch = p), b),
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), b),
        neq: (c: string, v: unknown) => (filtros.push((l) => l[c] !== v), b),
        lt: (c: string, v: unknown) => (filtros.push((l) => String(l[c]) < String(v)), b),
        maybeSingle: async () => {
          const r = executa();
          return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error };
        },
        then: (ok: (r: unknown) => unknown) => Promise.resolve(executa()).then(ok),
      };
      return b;
    },
  };
}

vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: ORG }, user: { id: "u1", idioma: "pt-BR" } }),
}));
vi.mock("@/app/api/v1/contacts/_handler", () => ({
  patchContactHandler: async () => {
    if (h.erroNoAceite) throw h.erroNoAceite;
    return { id: CONTATO };
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => clienteFalso() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteFalso() }));

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const CONTATO = "33333333-3333-4333-8333-333333333333";
const OUTRO_CONTATO = "55555555-5555-4555-8555-555555555555";
const PID = "44444444-4444-4444-8444-444444444444";

const { POST } = await import("@/app/api/v1/contacts/[id]/proposals/[proposal_id]/route");
const { abrirAvisoDeTrocaDeEmail } = await import("@/lib/contacts/aviso-de-troca-de-email");
const { vencePropostasDeDado } = await import("@/lib/contacts/proposta-de-dado");

function proposta(over: Linha = {}): Linha {
  return {
    id: PID,
    organization_id: ORG,
    contact_id: CONTATO,
    campo: "email",
    valor_proposto: "novo@exemplo.com",
    valor_anterior: "antigo@exemplo.com",
    status: "pending",
    expires_at: new Date(Date.now() + 3 * 24 * 3600_000).toISOString(),
    ...over,
  };
}

function decidir(corpo: unknown) {
  return POST(
    new NextRequest("http://localhost/api/v1/contacts/x/proposals/y", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(corpo),
    }),
    { params: Promise.resolve({ id: CONTATO, proposal_id: PID }) },
  );
}

const itens = (contato = CONTATO, org = ORG) =>
  (h.db.agent_inbox_items ?? []).filter((i) => i.kind === "troca_de_email_proposta" && i.ref_id === contato && i.organization_id === org);

async function abrir(contato = CONTATO, org = ORG) {
  await abrirAvisoDeTrocaDeEmail(clienteFalso() as never, { organizationId: org, contactId: contato });
}

beforeEach(async () => {
  h.db = { organizations: [{ id: ORG, locale: "pt-BR" }], contact_field_proposals: [proposta()], agent_inbox_items: [] };
  h.erroNoAceite = null;
  await abrir();
  // Controles: o mesmo kind em outro contato e em outra organização.
  await abrir(OUTRO_CONTATO);
  await abrir(CONTATO, OUTRA_ORG);
});

describe("decidir a proposta de e-mail resolve o aviso do contato", () => {
  it("o gravador, sem conserto, NÃO abre segundo item enquanto o primeiro está aberto (o defeito)", async () => {
    await abrir();
    expect(itens()).toHaveLength(1);
  });

  it("⭐ confirmar resolve o item e a próxima troca abre um novo", async () => {
    expect((await decidir({ decision: "accept" })).status).toBe(200);
    expect(itens()).toEqual([expect.objectContaining({ status: "resolved", resolved_at: expect.any(String) })]);
    await abrir();
    expect(itens().map((i) => i.status)).toEqual(["resolved", "open"]);
  });

  it("⭐ recusar resolve o item", async () => {
    expect((await decidir({ decision: "dismiss" })).status).toBe(200);
    expect(itens()[0]).toMatchObject({ status: "resolved" });
  });

  it("⭐ resolve também o item em `ack` (o índice cobre todo status fora de `resolved`)", async () => {
    itens()[0]!.status = "ack";
    await decidir({ decision: "dismiss" });
    expect(itens()[0]).toMatchObject({ status: "resolved" });
  });

  it("⭐ aceite barrado (403 de anonimizado) ainda fecha: a proposta já está decidida", async () => {
    h.erroNoAceite = new ApiError(403, "lgpd_anonymization_irreversible", undefined, "req", "anonimizado");
    expect((await decidir({ decision: "accept" })).status).toBe(403);
    expect(itens()[0]).toMatchObject({ status: "resolved" });
  });

  it("CONTROLE: não toca o aviso de outro contato nem o da outra organização", async () => {
    await decidir({ decision: "accept" });
    expect(itens(OUTRO_CONTATO)[0]).toMatchObject({ status: "open" });
    expect(itens(CONTATO, OUTRA_ORG)[0]).toMatchObject({ status: "open" });
  });

  it("CONTROLE: decidir proposta de OUTRO campo não fecha o aviso de e-mail", async () => {
    h.db.contact_field_proposals = [proposta({ campo: "name", valor_proposto: "Fulana", valor_anterior: null })];
    await decidir({ decision: "accept" });
    expect(itens()[0]).toMatchObject({ status: "open" });
  });
});

describe("vencer a proposta de e-mail resolve o aviso do contato", () => {
  it("⭐ vencida: item resolvido, e a próxima troca abre um novo", async () => {
    h.db.contact_field_proposals = [proposta({ expires_at: new Date(Date.now() - 3600_000).toISOString() })];
    const r = await vencePropostasDeDado(clienteFalso() as never, ORG, new Date());
    expect(r.vencidas).toBe(1);
    expect(itens()[0]).toMatchObject({ status: "resolved" });
    expect(itens(OUTRO_CONTATO)[0]).toMatchObject({ status: "open" });
    await abrir();
    expect(itens().map((i) => i.status)).toEqual(["resolved", "open"]);
  });

  it("CONTROLE: proposta dentro do prazo não fecha nada", async () => {
    await vencePropostasDeDado(clienteFalso() as never, ORG, new Date());
    expect(itens()[0]).toMatchObject({ status: "open" });
  });
});
