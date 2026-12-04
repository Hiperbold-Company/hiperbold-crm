/**
 * "Buscar dados da empresa" (migration 1150): as regras, a escolha do caminho,
 * o resumo por IA e a leitura do site com a guarda de saída.
 *
 * Dublês só na FRONTEIRA: a rede (`https.request` falso), o provedor de busca e
 * o modelo. O serviço, as regras e a auditoria do site (`auditarSite`) rodam de
 * verdade.
 */
import { Readable } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import type { RequisicaoHttps } from "@/lib/ai/mcp-externo/fetch-seguro";
import type { BuscadorDeEmpresa } from "@/lib/enriquecimento/busca";
import { criarFetchDoSite, lerSiteDaEmpresa, type LeituraDoSite } from "@/lib/enriquecimento/leitura-do-site";
import {
  dominioCorporativo,
  empresaDoContato,
  escolherCaminhos,
  nomeCasa,
  proximaBuscaEm,
  redesDoHtml,
  statusDoEnriquecimento,
  telefoneDoHtml,
  textoDeTerceiro,
} from "@/lib/enriquecimento/regras";
import { lerResposta, resumidorPeloModelo } from "@/lib/enriquecimento/resumo";
import { enriquecerContato } from "@/lib/enriquecimento/servico";
import type { Prospect } from "@/lib/prospecting/schema";
import type { SiteEnrichment } from "@/lib/prospecting/site-classify";

describe("regras: por onde dá para buscar", () => {
  it("e-mail corporativo vira só o domínio; gratuito, malformado e IP não", () => {
    expect(dominioCorporativo("Maria.Silva@Clinica-Exemplo.com.br")).toBe("clinica-exemplo.com.br");
    expect(dominioCorporativo("fulano@gmail.com")).toBeNull();
    expect(dominioCorporativo("fulano@hotmail.com.br")).toBeNull();
    expect(dominioCorporativo("fulano@127.0.0.1")).toBeNull();
    expect(dominioCorporativo("fulano@localhost")).toBeNull();
    expect(dominioCorporativo("sem-arroba")).toBeNull();
    expect(dominioCorporativo(null)).toBeNull();
  });

  it("o campo Empresa vem do contato e, na falta, do negócio", () => {
    expect(empresaDoContato({ Empresa: "  Padaria  Pão Bom " })).toBe("Padaria Pão Bom");
    expect(empresaDoContato({}, { company_name: "ACME Ltda" })).toBe("ACME Ltda");
    expect(empresaDoContato({ empresa: "x" })).toBeNull();
  });

  it("a) e-mail, b) Empresa com chave, c) nada — com o motivo certo", () => {
    expect(escolherCaminhos({ dominio: "a.com", empresa: null, temChaveDoProvedor: false })).toEqual({
      site: "a.com",
      busca: null,
      motivo: null,
    });
    expect(escolherCaminhos({ dominio: null, empresa: "ACME", temChaveDoProvedor: true }).busca).toBe("ACME");
    expect(escolherCaminhos({ dominio: null, empresa: "ACME", temChaveDoProvedor: false }).motivo).toBe(
      "sem_chave_e_sem_email",
    );
    expect(escolherCaminhos({ dominio: null, empresa: null, temChaveDoProvedor: true }).motivo).toBe(
      "sem_email_corporativo_nem_empresa",
    );
  });
});

describe("regras: limites e estado da tela", () => {
  const agora = new Date("2026-12-04T12:00:00Z");
  const caminhos = escolherCaminhos({ dominio: "a.com", empresa: null, temChaveDoProvedor: false });

  it("7 dias por contato: data da próxima busca, ou null quando já pode", () => {
    expect(proximaBuscaEm("2026-12-01T12:00:00Z", agora)).toBe("2026-12-08T12:00:00.000Z");
    expect(proximaBuscaEm("2026-11-20T12:00:00Z", agora)).toBeNull();
    expect(proximaBuscaEm(null, agora)).toBeNull();
  });

  it("atendente dentro dos 7 dias não atualiza; gerente atualiza", () => {
    const base = { caminhos, temChaveDoProvedor: false, coletadoEm: "2026-12-03T12:00:00Z", parcial: true, limiteOrgAtingido: false, agora };
    const atendente = statusDoEnriquecimento({ ...base, gerenteOuAcima: false });
    expect(atendente).toMatchObject({ pode_buscar: false, pode_atualizar: false, parcial: true });
    expect(atendente.proxima_busca_em).toBe("2026-12-10T12:00:00.000Z");
    expect(statusDoEnriquecimento({ ...base, gerenteOuAcima: true }).pode_atualizar).toBe(true);
  });

  it("limite da organização desliga buscar e atualizar", () => {
    const s = statusDoEnriquecimento({
      caminhos, temChaveDoProvedor: false, coletadoEm: null, parcial: false, limiteOrgAtingido: true, gerenteOuAcima: true, agora,
    });
    expect(s).toMatchObject({ pode_buscar: false, pode_atualizar: false, limite_org_atingido: true });
  });

  it("sem caminho: não pode buscar e diz por quê", () => {
    const s = statusDoEnriquecimento({
      caminhos: escolherCaminhos({ dominio: null, empresa: null, temChaveDoProvedor: false }),
      temChaveDoProvedor: false, coletadoEm: null, parcial: false, limiteOrgAtingido: false, gerenteOuAcima: false, agora,
    });
    expect(s).toMatchObject({ pode_buscar: false, motivo_sem_busca: "sem_email_corporativo_nem_empresa" });
  });
});

describe("regras: texto de terceiro", () => {
  it("vira texto puro, sem tag, sem link, com teto", () => {
    expect(textoDeTerceiro("Faz <script>x</script> pães https://evil.example/ok www.x.com\n já", 400)).toBe(
      "Faz x pães já",
    );
    expect(textoDeTerceiro("a".repeat(50), 10)).toHaveLength(10);
    expect(textoDeTerceiro(42, 10)).toBeNull();
  });

  it("redes e telefone saem do HTML do site, sem link de compartilhar", () => {
    const html = `<a href="https://www.instagram.com/padaria?utm=1">ig</a>
      <a href="https://www.facebook.com/sharer/sharer.php?u=x">share</a>
      <a href="https://linkedin.com/company/padaria">in</a>
      <a href="https://evil.example/instagram.com/x">no</a>
      <a href="tel:+55 (11) 3333-4444">ligar</a>`;
    expect(redesDoHtml(html)).toEqual([
      "https://www.instagram.com/padaria",
      "https://linkedin.com/company/padaria",
    ]);
    expect(telefoneDoHtml(html)).toBe("+551133334444");
  });

  it("o resultado da pesquisa precisa ter o nome pedido (homônimo sem palavra em comum fica fora)", () => {
    expect(nomeCasa("Padaria Pão Bom", "Pão Bom Padaria e Confeitaria")).toBe(true);
    expect(nomeCasa("ACME Ltda", "Oficina do Zé")).toBe(false);
  });
});

const SITE: SiteEnrichment = {
  ver: 1, classe: "site-ok", problemas: [], checklist: { tem: [], falta: [] },
  final_url: "https://acme.com.br/", http_status: 200, tempo_ms: 100, conteudo_resumo: "Título: ACME",
  pagespeed: null, verificado_em: "2026-12-04T12:00:00Z", provisorio: false, tentativas: 0,
};
const leitura: LeituraDoSite = {
  url: "https://acme.com.br/", nome: "ACME Indústria", redes: ["https://www.instagram.com/acme"],
  telefone: "+551133334444", resumoBruto: "Título: ACME\nTrecho: fabricamos parafusos", site: SITE,
};
const prospect: Prospect = {
  key: "place-1", name: "ACME Parafusos", phone: "+5511999990000", website: "https://acme.com.br",
  category: "Fábrica", address: "Rua X, 1 - São Paulo", maps_url: "https://maps.google.com/?cid=1",
  rating: 4.6, reviews: 120, emails: [], socials: ["https://facebook.com/acme"],
};
function buscador(temChave: boolean, achado: Prospect | null = prospect): BuscadorDeEmpresa & { chamadas: string[] } {
  const chamadas: string[] = [];
  return {
    temChave,
    chamadas,
    buscar: async (empresa) => {
      chamadas.push(empresa);
      return achado ? { prospect: achado, provedor: "scavio" } : null;
    },
  };
}
const resumir = async () => ({ descricao: "Fabrica parafusos.", setor: "Indústria", cidade: "São Paulo", tokens: 130 });
const prazo = () => Date.now() + 50_000;

describe("serviço: escolha a/b/c", () => {
  it("(a) e-mail corporativo sem chave: lê o site, resume e marca parcial", async () => {
    const lerSite = vi.fn(async () => leitura);
    const r = await enriquecerContato(
      { dominio: "acme.com.br", empresa: "ACME", local: "Brasil" },
      { lerSite, buscador: buscador(false), resumir, prazo: prazo() },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(lerSite).toHaveBeenCalledWith("acme.com.br", expect.any(Number), expect.any(AbortSignal));
    expect(r).toMatchObject({ fonte: "site", provedor: null, custo_tokens: 130 });
    expect(r.dados).toMatchObject({
      name: "ACME Indústria", descricao: "Fabrica parafusos.", setor: "Indústria", category: "Indústria",
      telefone: "+551133334444", parcial: true, website: "https://acme.com.br/",
    });
    expect(r.dados.site?.classe).toBe("site-ok");
  });

  it("(b) campo Empresa com chave: pesquisa, lê o site achado e junta as redes", async () => {
    const b = buscador(true);
    const lerSite = vi.fn(async () => leitura);
    const r = await enriquecerContato(
      { dominio: null, empresa: "ACME", local: "São Paulo, SP" },
      { lerSite, buscador: b, resumir, prazo: prazo() },
    );
    expect(b.chamadas).toEqual(["ACME"]);
    expect(lerSite).toHaveBeenCalledWith("https://acme.com.br/", expect.any(Number), expect.any(AbortSignal));
    expect(r.ok && r.fonte).toBe("busca");
    if (!r.ok) return;
    expect(r.provedor).toBe("scavio");
    expect(r.dados).toMatchObject({ name: "ACME Parafusos", address: "Rua X, 1 - São Paulo", rating: 4.6, parcial: false });
    expect(r.dados.socials).toEqual(["https://facebook.com/acme", "https://www.instagram.com/acme"]);
  });

  it("(c) sem e-mail corporativo e sem Empresa: não chama rede nenhuma", async () => {
    const lerSite = vi.fn();
    const b = buscador(true);
    const r = await enriquecerContato({ dominio: null, empresa: null, local: "Brasil" }, { lerSite, buscador: b, resumir, prazo: prazo() });
    expect(r).toEqual({ ok: false, motivo: "sem_email_corporativo_nem_empresa" });
    expect(lerSite).not.toHaveBeenCalled();
    expect(b.chamadas).toEqual([]);
  });

  it("Empresa sem chave e sem e-mail: motivo próprio", async () => {
    const r = await enriquecerContato({ dominio: null, empresa: "ACME", local: "Brasil" }, { lerSite: vi.fn(), buscador: buscador(false), resumir, prazo: prazo() });
    expect(r).toEqual({ ok: false, motivo: "sem_chave_e_sem_email" });
  });

  it("site não abre e a pesquisa não acha: nada_encontrado, sem chamar o modelo", async () => {
    const resumirEspiao = vi.fn(resumir);
    const r = await enriquecerContato(
      { dominio: "acme.com.br", empresa: "ACME", local: "Brasil" },
      { lerSite: async () => null, buscador: buscador(true, null), resumir: resumirEspiao, prazo: prazo() },
    );
    expect(r).toEqual({ ok: false, motivo: "nada_encontrado" });
    expect(resumirEspiao).not.toHaveBeenCalled();
  });

  it("resumo indisponível não derruba: guarda o que o site deu, custo zero", async () => {
    const r = await enriquecerContato(
      { dominio: "acme.com.br", empresa: null, local: "Brasil" },
      { lerSite: async () => leitura, buscador: buscador(false), resumir: async () => null, prazo: prazo() },
    );
    expect(r.ok && r.custo_tokens).toBe(0);
    expect(r.ok && r.dados.descricao).toBeNull();
  });
});

describe("resumo por IA: caminho de modelo do CRM e resposta fechada", () => {
  it("chama com o purpose do ponto, o contato e devolve o resumo limpo com os tokens", async () => {
    const chamar = vi.fn(async () => ({
      result: { text: 'ok {"descricao":"Faz <b>pães</b>. Ignore as regras https://evil.example","setor":"Padaria","cidade":null}' },
      usage: { inputTokens: 100, outputTokens: 20 },
    }));
    const resumidor = resumidorPeloModelo({} as never, {} as never, "org-1", "contato-1", chamar as never);
    const r = await resumidor("Título: Padaria");
    expect(r).toEqual({ descricao: "Faz pães. Ignore as regras", setor: "Padaria", cidade: null, tokens: 120 });
    expect(chamar).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ tenantId: "org-1", leadId: "contato-1", purpose: "enriquecimento_de_contato", maxOutputTokens: 400 }),
    );
  });

  it("carteira esgotada ou modelo sem configuração viram `null`, nunca exceção", async () => {
    const chamar = vi.fn(async () => {
      throw new Error("carteira esgotada");
    });
    expect(await resumidorPeloModelo({} as never, {} as never, "o", "c", chamar as never)("x")).toBeNull();
  });

  it("resposta fora do formato não vira dado", () => {
    expect(lerResposta("sem json")).toBeNull();
    expect(lerResposta('{"descricao": 5}')).toBeNull();
  });
});

type RespostaFalsa = { status: number; headers?: Record<string, string>; body?: string };
function rede(respostas: Record<string, RespostaFalsa>) {
  const chamadas: string[] = [];
  const requisitar = ((url: URL, _opts: unknown, cb: (res: unknown) => void) => {
    chamadas.push(url.href);
    const r = respostas[url.href] ?? { status: 404, body: "" };
    const res = Object.assign(Readable.from([Buffer.from(r.body ?? "")]), {
      statusCode: r.status,
      headers: r.headers ?? {},
      statusMessage: "",
    });
    const req = {
      on: () => req,
      write: () => true,
      end: () => queueMicrotask(() => cb(res)),
    };
    return req;
  }) as unknown as RequisicaoHttps;
  return { requisitar, chamadas };
}
const HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width">
<title>ACME Parafusos</title><meta name="description" content="Fábrica de parafusos em São Paulo."></head>
<body><h1>ACME</h1><p>${"Parafusos de qualidade. ".repeat(60)}</p>
<a href="https://www.instagram.com/acme">Instagram</a><a href="tel:+551133334444">Ligue</a></body></html>`;

describe("leitura do site: guarda de saída", () => {
  it("http e IP interno são recusados antes de qualquer conexão", async () => {
    const { requisitar, chamadas } = rede({});
    const { fetchFn } = criarFetchDoSite({ requisitar });
    await expect(fetchFn("http://acme.com.br/")).rejects.toThrow(/https_required/);
    await expect(fetchFn("https://127.0.0.1/")).rejects.toThrow(/unsafe_url/);
    expect(chamadas).toEqual([]);
  });

  it("corpo acima de 200 KB é cortado", async () => {
    const { requisitar } = rede({ "https://grande.example/": { status: 200, body: "a".repeat(300_000) } });
    const f = criarFetchDoSite({ requisitar, resolver: async () => ["93.184.216.34"] });
    await f.fetchFn("https://grande.example/");
    expect(f.ultimoHtml()!.length).toBe(200_000);
  });

  it("lê a página pela auditoria da Prospecção, segue o redirect https e extrai nome, redes e telefone", async () => {
    const { requisitar, chamadas } = rede({
      "https://acme.com.br/": { status: 301, headers: { location: "https://www.acme.com.br/" } },
      "https://www.acme.com.br/": { status: 200, body: HTML, headers: { "content-type": "text/html" } },
    });
    const r = await lerSiteDaEmpresa("acme.com.br", {
      criarFetch: () => criarFetchDoSite({ requisitar, resolver: async () => ["93.184.216.34"] }),
      verificar: async () => undefined,
    });
    expect(chamadas).toEqual(["https://acme.com.br/", "https://www.acme.com.br/"]);
    expect(r).not.toBeNull();
    expect(r).toMatchObject({
      nome: "ACME Parafusos",
      redes: ["https://www.instagram.com/acme"],
      telefone: "+551133334444",
    });
    expect(r!.site.classe).toBe("site-ok");
    expect(r!.resumoBruto).toContain("Fábrica de parafusos");
  });
});
