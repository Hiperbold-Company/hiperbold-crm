/**
 * A FAMÍLIA `contact.field_*` NÃO COPIA O DADO PESSOAL PARA O AUDIT.
 *
 * `api_audit_log` é append-only e a anonimização da LGPD não o alcança (só a
 * retenção de 5 anos o apaga). `contact.field_proposed`, `contact.field_confirmed`
 * e `contact.field_rejected` gravavam o e-mail/telefone/nome/nascimento ouvido
 * (`old_value`, `new_value`, `valor_recusado`) — a mesma cópia permanente que a
 * família irmã `lead.field_*` proibiu no #3415 (`lib/audit/actions.ts`).
 *
 * O `from/to` da L-06 continua existindo onde a mutação commita: o
 * `contact.updated` do `patchContactHandler`. Proposta e recusa não são mutação.
 *
 * Provas DISCRIMINANTES: o valor é uma string única e o teste reprova se ela
 * aparecer em QUALQUER ponto do metadata serializado. Mais uma cerca de fonte:
 * nenhum emissor de `contact.field_*` em `app`/`lib`/`workers` escreve chave de
 * valor no metadata — a única exceção nomeada é `contact.field_auto_applied`
 * de telefone, que é o ÚNICO registro L-06 de uma escrita direta em
 * `contacts.phone_number` (`gravarTelefoneDeFichaVazia`, sem `contact.updated`).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PropostaDeDado from "@/lib/contacts/proposta-de-dado";

type Linha = Record<string, unknown>;

const h = vi.hoisted(() => ({
  auditados: [] as { action: string; metadata?: unknown }[],
  propostas: [] as Record<string, unknown>[],
}));

const { proporDadoDoContato } = vi.hoisted(() => ({ proporDadoDoContato: vi.fn() }));

vi.mock("@/lib/audit", () => ({
  audit: async (e: { action: string; metadata?: unknown }) => {
    h.auditados.push({ action: e.action, metadata: e.metadata });
  },
}));
vi.mock("@/lib/contacts/proposta-de-dado", async (original) => ({
  ...(await original<typeof PropostaDeDado>()),
  proporDadoDoContato,
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: ORG }, user: { id: "u1", idioma: "pt-BR" } }),
}));
vi.mock("@/app/api/v1/contacts/_handler", () => ({ patchContactHandler: async () => ({ id: CONTATO }) }));

/** Cliente mínimo: aplica `eq`/`neq` e registra o update; serve à rota (usuário e serviço). */
function clienteFalso() {
  return {
    from: (tabela: string) => {
      const filtros: ((l: Linha) => boolean)[] = [];
      let patch: Linha | null = null;
      const linhas = () => (tabela === "contact_field_proposals" ? h.propostas : []).filter((l) => filtros.every((f) => f(l)));
      const executa = () => {
        const alvo = linhas();
        if (patch) for (const l of alvo) Object.assign(l, patch);
        return alvo;
      };
      const b = {
        select: () => b,
        update: (p: Linha) => ((patch = p), b),
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), b),
        neq: (c: string, v: unknown) => (filtros.push((l) => l[c] !== v), b),
        maybeSingle: async () => ({ data: executa()[0] ?? null, error: null }),
        then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: executa(), error: null }).then(ok),
      };
      return b;
    },
  };
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => clienteFalso() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteFalso() }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "33333333-3333-4333-8333-333333333333";
const PID = "44444444-4444-4444-8444-444444444444";
const EMAIL_NOVO = "titular-novo-unico@exemplo-secreto.com";
const EMAIL_ANTIGO = "titular-antigo-unico@exemplo-secreto.com";

const { crmProposeContactField } = await import("@/lib/mcp/tools/contacts");
const { POST } = await import("@/app/api/v1/contacts/[id]/proposals/[proposal_id]/route");

function semValor(metadata: unknown, ...valores: string[]) {
  const s = JSON.stringify(metadata ?? {});
  for (const v of valores) expect(s).not.toContain(v);
  for (const chave of ["old_value", "new_value", "valor_recusado", "valor_proposto", "valor_anterior"]) {
    expect(s).not.toContain(`"${chave}"`);
  }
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

beforeEach(() => {
  h.auditados = [];
  h.propostas = [
    {
      id: PID,
      organization_id: ORG,
      contact_id: CONTATO,
      campo: "email",
      valor_proposto: EMAIL_NOVO,
      valor_anterior: EMAIL_ANTIGO,
      status: "pending",
    },
  ];
  proporDadoDoContato.mockReset();
});

describe("contact.field_proposed — a ferramenta da IA", () => {
  it("⭐ grava proposal_id, campo e tinha_valor_anterior; nem o valor ouvido nem o anterior", async () => {
    proporDadoDoContato.mockResolvedValue({ criada: true, id: PID, valorAnterior: EMAIL_ANTIGO });
    await crmProposeContactField.handler(
      { contact_id: CONTATO, campo: "email", valor: EMAIL_NOVO },
      {
        organizationId: ORG,
        role: "agent",
        actor: { type: "ai_agent", id: "run-1", agent_id: null, role: "agent" },
        apiTokenId: "tok",
        requestId: "req-1",
        supabase: {} as never,
      } as never,
    );
    const evento = h.auditados.find((a) => a.action === "contact.field_proposed");
    expect(evento).toBeDefined();
    semValor(evento?.metadata, EMAIL_NOVO, EMAIL_ANTIGO);
    expect(evento?.metadata).toMatchObject({ proposal_id: PID, campo: "email", tinha_valor_anterior: true });
  });
});

describe("contact.field_confirmed / contact.field_rejected — a decisão humana", () => {
  it("⭐ confirmar não copia o par antes/depois", async () => {
    const r = await decidir({ decision: "accept" });
    expect(r.status).toBe(200);
    const evento = h.auditados.find((a) => a.action === "contact.field_confirmed");
    expect(evento).toBeDefined();
    semValor(evento?.metadata, EMAIL_NOVO, EMAIL_ANTIGO);
    expect(evento?.metadata).toMatchObject({ proposal_id: PID, campo: "email", tinha_valor_anterior: true });
    expect(JSON.stringify(evento?.metadata)).toContain("legal_basis");
  });

  it("⭐ recusar não copia o valor recusado nem o motivo livre (que pode repeti-lo)", async () => {
    const r = await decidir({ decision: "dismiss", motivo: `o certo é ${EMAIL_NOVO}` });
    expect(r.status).toBe(200);
    const evento = h.auditados.find((a) => a.action === "contact.field_rejected");
    expect(evento).toBeDefined();
    semValor(evento?.metadata, EMAIL_NOVO, EMAIL_ANTIGO);
    expect(evento?.metadata).toMatchObject({ proposal_id: PID, campo: "email", tem_motivo: true });
    // O valor e o motivo continuam na PROPOSTA, que a anonimização apaga.
    expect(h.propostas[0]).toMatchObject({ status: "dismissed", motivo_recusa: `o certo é ${EMAIL_NOVO}` });
  });
});

describe("cerca de fonte: nenhum emissor de contact.field_* põe valor no metadata", () => {
  const RAIZ = process.cwd();
  function arquivos(dir: string): string[] {
    const fora: string[] = [];
    for (const nome of readdirSync(dir)) {
      const p = join(dir, nome);
      if (nome === "node_modules" || nome.startsWith(".")) continue;
      if (statSync(p).isDirectory()) fora.push(...arquivos(p));
      else if (/\.(ts|tsx)$/u.test(nome) && !/\.test\.tsx?$/u.test(nome)) fora.push(p);
    }
    return fora;
  }
  const CHAVES_DE_VALOR = /\b(old_value|new_value|valor_recusado|valor_proposto|valor_anterior|valor|motivo|trecho)\b\s*[:,]|'(old_value|new_value|valor[a-z_]*|motivo|trecho)'/u;

  /** Cada emissão de `contact.field_*`: o objeto de `audit({...})` em TS, ou o `jsonb_build_object(...)` em SQL. */
  function emissoes(): { arquivo: string; acao: string; corpo: string }[] {
    const achadas: { arquivo: string; acao: string; corpo: string }[] = [];
    for (const arquivo of ["app", "lib", "workers"].flatMap((d) => arquivos(join(RAIZ, d)))) {
      const s = readFileSync(arquivo, "utf8");
      for (const m of s.matchAll(/action:\s*"(contact\.field_[a-z_]+)"/gu)) {
        const ini = s.lastIndexOf("audit(", m.index);
        achadas.push({ arquivo, acao: m[1] ?? "", corpo: s.slice(ini, s.indexOf("});", m.index)) });
      }
      for (const m of s.matchAll(/'(contact\.field_[a-z_]+)'/gu)) {
        const ini = s.indexOf("jsonb_build_object(", m.index);
        achadas.push({ arquivo, acao: m[1] ?? "", corpo: s.slice(ini, s.indexOf(")", ini) + 1) });
      }
    }
    return achadas;
  }

  it("acha os emissores conhecidos (a cerca não está cega)", () => {
    const acoes = emissoes().map((e) => e.acao);
    for (const a of ["contact.field_proposed", "contact.field_confirmed", "contact.field_rejected", "contact.field_auto_applied"]) {
      expect(acoes).toContain(a);
    }
  });

  it("⭐ só o telefone aplicado sozinho (L-06, escrita direta sem contact.updated) leva o valor", () => {
    const violacoes = emissoes()
      .filter((e) => CHAVES_DE_VALOR.test(e.corpo))
      .map((e) => `${e.arquivo.replace(`${RAIZ}/`, "")} ${e.acao}`);
    expect(violacoes).toEqual(["lib/mcp/tools/contacts.ts contact.field_auto_applied"]);
  });
});
