/**
 * ENRIQUECIMENTO DE CONTATOS — os achados da auditoria de segurança de 04/12.
 *
 *  - MÉDIA 1: o serviço marca o GASTO (provedor/modelo) antes da chamada paga, e a marca
 *    sobrevive a exceção; dado de terceiro fora do formato degrada o campo, não derruba;
 *    link de rede longo depois de normalizar e `tel:` com bytes inválidos não derrubam.
 *  - BAIXA 4: o negócio do contato é lido pela SESSÃO (o invisível não entra) e sem os campos
 *    não públicos quando quem pede não é administrador.
 *  - BAIXA 5: o prazo aborta a leitura do site em andamento (sem a nova tentativa) e as
 *    consultas ao provedor; sem o sinal, a chamada ao provedor segue igual.
 *
 * Dublês só na fronteira: rede (requisição https, `fetch` global), banco (clients falsos) e o
 * provedor de busca.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RequisicaoHttps } from "@/lib/ai/mcp-externo/fetch-seguro";
import type { BuscadorDeEmpresa } from "@/lib/enriquecimento/busca";
import { estadoDoContato } from "@/lib/enriquecimento/estado";
import { criarFetchDoSite, lerSiteDaEmpresa, type LeituraDoSite } from "@/lib/enriquecimento/leitura-do-site";
import { redesDoHtml, telefoneDoHtml } from "@/lib/enriquecimento/regras";
import { dadosValidos, enriquecerContato, gastoVazio } from "@/lib/enriquecimento/servico";
import { readResults, readSearch } from "@/lib/prospecting/provider";
import type { Prospect } from "@/lib/prospecting/schema";
import type { SiteEnrichment } from "@/lib/prospecting/site-classify";

const SITE: SiteEnrichment = {
  ver: 1, classe: "site-ok", problemas: [], checklist: { tem: [], falta: [] },
  final_url: "https://acme.com.br/", http_status: 200, tempo_ms: 100, conteudo_resumo: "Título: ACME",
  pagespeed: null, verificado_em: "2026-12-04T12:00:00Z", provisorio: false, tentativas: 0,
};
const leitura: LeituraDoSite = {
  url: "https://acme.com.br/", nome: "ACME", redes: [], telefone: null, resumoBruto: "Título: ACME", site: SITE,
};
const prospect: Prospect = {
  key: "p1", name: "ACME Parafusos", phone: "+5511999990000", website: "https://acme.com.br",
  category: "Fábrica", address: "Rua X", maps_url: null, rating: 4, reviews: 1, emails: [], socials: [],
};

/** Buscador que se comporta como o real: avisa o gasto ANTES da chamada paga. */
function buscadorQue(fazer: () => Promise<Prospect | null>): BuscadorDeEmpresa {
  return {
    temChave: true,
    buscar: async (_e, _l, _p, opcoes) => {
      opcoes?.aoGastar?.();
      const p = await fazer();
      return p ? { prospect: p, provedor: "apify" } : null;
    },
  };
}
const prazo = () => Date.now() + 50_000;

describe("MÉDIA 1 — o serviço registra o que gastou", () => {
  it("site não abre e nada mais roda: nada gasto (a rota devolve a vaga)", async () => {
    const gasto = gastoVazio();
    const r = await enriquecerContato(
      { dominio: "acme.com.br", empresa: null, local: "Brasil" },
      { lerSite: async () => null, buscador: { temChave: false, buscar: vi.fn() }, resumir: vi.fn(), prazo: prazo(), gasto },
    );
    expect(r).toEqual({ ok: false, motivo: "nada_encontrado" });
    expect(gasto).toEqual({ provedor: false, modelo: false });
  });

  it("provedor chamado sem resultado: nada_encontrado, mas o gasto do provedor fica marcado", async () => {
    const gasto = gastoVazio();
    const r = await enriquecerContato(
      { dominio: null, empresa: "ACME", local: "Brasil" },
      { lerSite: async () => null, buscador: buscadorQue(async () => null), resumir: vi.fn(), prazo: prazo(), gasto },
    );
    expect(r).toEqual({ ok: false, motivo: "nada_encontrado" });
    expect(gasto.provedor).toBe(true);
  });

  it("provedor lança DEPOIS de começar a busca paga: a exceção sobe e o gasto continua marcado", async () => {
    const gasto = gastoVazio();
    await expect(
      enriquecerContato(
        { dominio: null, empresa: "ACME", local: "Brasil" },
        {
          lerSite: async () => null,
          buscador: buscadorQue(async () => {
            throw new Error("readSearch caiu");
          }),
          resumir: vi.fn(),
          prazo: prazo(),
          gasto,
        },
      ),
    ).rejects.toThrow("readSearch caiu");
    expect(gasto.provedor).toBe(true);
  });

  it("o modelo chamado marca o gasto do modelo", async () => {
    const gasto = gastoVazio();
    await enriquecerContato(
      { dominio: "acme.com.br", empresa: null, local: "Brasil" },
      {
        lerSite: async () => leitura,
        buscador: { temChave: false, buscar: vi.fn() },
        resumir: async (_t, opcoes) => {
          opcoes?.aoGastar?.();
          return null;
        },
        prazo: prazo(),
        gasto,
      },
    );
    expect(gasto).toEqual({ provedor: false, modelo: true });
  });

  it("dado de terceiro fora do formato degrada o campo ruim, não derruba a busca paga", async () => {
    const ruim: Prospect = {
      ...prospect,
      phone: "9".repeat(120),
      website: `https://acme.com.br/${"a".repeat(600)}`,
      socials: [`https://facebook.com/${"b".repeat(600)}`, "https://instagram.com/acme"],
    };
    const r = await enriquecerContato(
      { dominio: null, empresa: "ACME", local: "Brasil" },
      { lerSite: async () => null, buscador: buscadorQue(async () => ruim), resumir: vi.fn(), prazo: prazo() },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.dados).toMatchObject({ name: "ACME Parafusos", telefone: null, website: null, address: "Rua X" });
    expect(r.dados.socials).toEqual(["https://instagram.com/acme"]);
  });

  it("dadosValidos: nome longo é cortado, auditoria do site fora da faixa sai, o resto fica", () => {
    const d = dadosValidos(
      {
        name: "x".repeat(260), category: null, address: "Rua Y", website: null, maps_url: null,
        rating: 9, reviews: null, emails: [], socials: [], site: { ...SITE, tempo_ms: 999_999 },
        descricao: null, setor: null, cidade: null, telefone: null, parcial: true,
      },
      "acme.com.br",
    );
    expect(d.name).toHaveLength(200);
    expect(d.rating).toBeNull();
    expect(d.site).toBeUndefined();
    expect(d).toMatchObject({ address: "Rua Y", parcial: true });
  });
});

describe("MÉDIA 1 — HTML de terceiro não derruba a leitura", () => {
  it("link de rede que passa de 500 caracteres DEPOIS de normalizar é descartado", () => {
    // 200 "ç" cabem no limite do href cru, mas o URL codifica cada um em 6 caracteres.
    const longo = `https://www.instagram.com/${"ç".repeat(200)}`;
    expect(longo.length).toBeLessThanOrEqual(500);
    expect(new URL(longo).href.length).toBeGreaterThan(500);
    const html = `<a href="${longo}">x</a><a href="https://www.instagram.com/acme">y</a>`;
    expect(redesDoHtml(html)).toEqual(["https://www.instagram.com/acme"]);
  });

  it("`tel:` com bytes que não são UTF-8 é pulado, e o próximo vale", () => {
    const html = `<a href="tel:%C3%2899999999">a</a><a href="tel:+55 11 3333-4444">b</a>`;
    expect(() => telefoneDoHtml(html)).not.toThrow();
    expect(telefoneDoHtml(html)).toBe("+551133334444");
  });
});

/** Falso mínimo do supabase-js: filtros `eq` cobrados, `maybeSingle` e `await` direto. */
function clienteFalso(tabelas: Record<string, Array<Record<string, unknown>>>) {
  const consultas: string[] = [];
  return {
    consultas,
    from(tabela: string) {
      consultas.push(tabela);
      const filtros: Array<[string, unknown]> = [];
      const linhas = () => (tabelas[tabela] ?? []).filter((l) => filtros.every(([k, v]) => l[k] === v));
      const q: Record<string, unknown> = {};
      for (const n of ["select", "order", "limit", "not"]) q[n] = () => q;
      q.eq = (k: string, v: unknown) => {
        filtros.push([k, v]);
        return q;
      };
      q.maybeSingle = async () => ({ data: linhas()[0] ?? null, error: null });
      q.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: linhas(), error: null }).then(ok);
      return q;
    },
  };
}

const ORG = "11111111-1111-4111-8111-111111111111";
const CT = "22222222-2222-4222-8222-222222222222";
const contatoSemEmpresa = { id: CT, email: "fulano@gmail.com", custom_fields: {}, city: null, state: null };

describe("BAIXA 4 — o negócio entra pela visibilidade de quem pede", () => {
  const negocio = { organization_id: ORG, contact_id: CT, custom_fields: { empresa: "ACME Segredo" } };

  it("negócio que a RLS esconde de quem pede NÃO é lido (o admin client tem, a sessão não)", async () => {
    const admin = clienteFalso({ organizations: [{ id: ORG, settings: {} }], crm_leads: [negocio] });
    const sessao = clienteFalso({});
    const e = await estadoDoContato(admin as never, sessao as never, ORG, contatoSemEmpresa, "agent");
    expect(e.empresa).toBeNull();
    expect(sessao.consultas).toContain("crm_leads");
    expect(admin.consultas).not.toContain("crm_leads");
  });

  it("CONTROLE: negócio visível pela sessão dá a Empresa", async () => {
    const admin = clienteFalso({ organizations: [{ id: ORG, settings: {} }] });
    const sessao = clienteFalso({ crm_leads: [negocio] });
    const e = await estadoDoContato(admin as never, sessao as never, ORG, contatoSemEmpresa, "agent");
    expect(e.empresa).toBe("ACME Segredo");
  });

  // O resultado fica no contato e aparece a todos os papéis: campo restrito não entra na busca
  // nem quando quem pede é o administrador (reauditoria de 04/12).
  it("campo Empresa não público: nem o atendente nem o administrador o usam", async () => {
    const admin = clienteFalso({
      organizations: [{ id: ORG, settings: {} }],
      custom_field_definitions: [{ organization_id: ORG, key: "empresa", publico: false }],
    });
    const sessao = clienteFalso({ crm_leads: [negocio] });
    const atendente = await estadoDoContato(admin as never, sessao as never, ORG, contatoSemEmpresa, "agent");
    expect(atendente.empresa).toBeNull();
    const dono = await estadoDoContato(admin as never, sessao as never, ORG, contatoSemEmpresa, "admin");
    expect(dono.empresa).toBeNull();
  });

  it("linha só de tentativa (`nenhum`): sem dado e sem erro, mas com o intervalo armado", async () => {
    const tentativa = new Date(Date.now() - 86_400_000).toISOString();
    const admin = clienteFalso({
      organizations: [{ id: ORG, settings: {} }],
      contact_enrichments: [
        { organization_id: ORG, contact_id: CT, fonte: "nenhum", dados: {}, coletado_em: tentativa, tentativa_em: tentativa },
      ],
    });
    const e = await estadoDoContato(
      admin as never,
      clienteFalso({}) as never,
      ORG,
      { ...contatoSemEmpresa, email: "compras@acme.com.br" },
      "manager",
    );
    expect(e.registro).toBeNull();
    expect(e.registroInvalido).toBe(false);
    expect(e.status.proxima_busca_em).toEqual(expect.any(String));
    expect(e.status.pode_buscar).toBe(false);
    // "Atualizar" é para dado existente: sem dado, não aparece nem para o gerente.
    expect(e.status.pode_atualizar).toBe(false);
  });
});

describe("BAIXA 5 — o prazo aborta o que está em andamento", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Requisição https que nunca responde e só termina quando o sinal aborta. */
  function redeQueNaoResponde() {
    const chamadas: string[] = [];
    const requisitar = ((url: URL, opts: { signal?: AbortSignal }) => {
      chamadas.push(url.href);
      let aoErrar: (e: Error) => void = () => undefined;
      const req = {
        on: (evento: string, fn: (e: Error) => void) => {
          if (evento === "error") aoErrar = fn;
          return req;
        },
        write: () => true,
        end: () => {
          opts.signal?.addEventListener("abort", () => aoErrar(new Error("aborted")), { once: true });
        },
      };
      return req;
    }) as unknown as RequisicaoHttps;
    return { requisitar, chamadas };
  }

  it("leitura do site pendurada termina quando o sinal aborta, sem a nova tentativa nem o www", async () => {
    const { requisitar, chamadas } = redeQueNaoResponde();
    const abortador = new AbortController();
    setTimeout(() => abortador.abort(), 150);
    const t0 = Date.now();
    const r = await lerSiteDaEmpresa("acme.com.br", {
      criarFetch: () => criarFetchDoSite({ requisitar, resolver: async () => ["93.184.216.34"] }),
      verificar: async () => undefined,
      sinal: abortador.signal,
    });
    expect(r).toBeNull();
    // Sem o sinal, a auditoria esperaria o timeout de 8 s por tentativa e mais 1 s de nova tentativa;
    // uma chamada só prova que não houve nova tentativa nem o www.
    expect(Date.now() - t0).toBeLessThan(4_000);
    expect(chamadas).toEqual(["https://acme.com.br/"]);
  });

  it("o serviço dispara o sinal no prazo da rede (prazo total menos a margem do resumo)", async () => {
    let sinalVisto: AbortSignal | undefined;
    const t0 = Date.now();
    const r = await enriquecerContato(
      { dominio: "acme.com.br", empresa: null, local: "Brasil" },
      {
        lerSite: (_e, _p, sinal) =>
          new Promise((resolve) => {
            sinalVisto = sinal;
            sinal?.addEventListener("abort", () => resolve(null), { once: true });
          }),
        buscador: { temChave: false, buscar: vi.fn() },
        resumir: vi.fn(),
        // 8 s de margem para o resumo + 120 ms de rede.
        prazo: Date.now() + 8_120,
      },
    );
    expect(r).toEqual({ ok: false, motivo: "nada_encontrado" });
    expect(sinalVisto?.aborted).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it("site lido e a busca abortada pelo prazo: fica o que o site deu, e o gasto do provedor conta", async () => {
    const gasto = gastoVazio();
    const r = await enriquecerContato(
      { dominio: "acme.com.br", empresa: "ACME", local: "Brasil" },
      {
        lerSite: async () => leitura,
        buscador: {
          temChave: true,
          buscar: async (_e, _l, _p, opcoes) => {
            opcoes?.aoGastar?.();
            // O buscador real devolve null quando o sinal aborta no meio da chamada.
            await new Promise((resolve) => opcoes?.sinal?.addEventListener("abort", resolve, { once: true }));
            return null;
          },
        },
        resumir: async () => null,
        prazo: Date.now() + 8_120,
        gasto,
      },
    );
    expect(r).toMatchObject({ ok: true, fonte: "site" });
    expect(gasto.provedor).toBe(true);
  });

  it("consulta ao provedor recebe o prazo de quem chama; sem ele, o mesmo teto de sempre", async () => {
    const sinais: AbortSignal[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        sinais.push(init.signal!);
        if (init.signal!.aborted) throw new DOMException("aborted", "AbortError");
        return new Response(JSON.stringify({ data: { id: "r1", status: "RUNNING" } }), { status: 200 });
      }),
    );
    const abortado = AbortSignal.abort();
    await expect(readSearch("chave", "r1", { sinal: abortado })).rejects.toThrow(/não confirmou/);
    await expect(readResults("chave", "d1", 3, { sinal: abortado })).rejects.toThrow(/não confirmou/);
    // Controle: sem sinal, a chamada sai com o teto próprio (não abortado) e responde.
    await expect(readSearch("chave", "r1")).resolves.toMatchObject({ id: "r1", status: "RUNNING" });
    expect(sinais[2]!.aborted).toBe(false);
  });
});
