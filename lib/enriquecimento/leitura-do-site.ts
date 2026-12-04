/**
 * LER O SITE DA EMPRESA — server-only (resolve DNS, abre socket).
 *
 * A auditoria é a MESMA da Prospecção (`auditarSite`, `lib/prospecting/site-fetch.ts`):
 * redirects manuais revalidados a cada salto, corpo cortado em 200 KB, timeout
 * por tentativa e o veredito `SiteEnrichment` que a tela já sabe mostrar.
 *
 * O que muda é o `fetch` injetado nela, mais estrito que o padrão:
 *   - só https (o padrão aceita http e só sonda o https depois);
 *   - a conexão abre NO ENDEREÇO QUE A GUARDA VALIDOU (`buscarNoEnderecoValidado`,
 *     o mesmo do cliente MCP), sem a janela de rebinding de deixar o `fetch`
 *     resolver o nome de novo;
 *   - o corpo é lido aqui, com teto, e guardado para extrair redes e telefone.
 */
import { request as requisicaoHttps } from "node:https";

import { buscarNoEnderecoValidado, type RequisicaoHttps } from "@/lib/ai/mcp-externo/fetch-seguro";
import { resolverDestinoSeguro } from "@/lib/automation/outbound-ip";
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { conteudoDoTitulo } from "@/lib/prospecting/leitura-do-html";
import type { SiteEnrichment } from "@/lib/prospecting/site-classify";
import { auditarSite, type VerificadorDeHost } from "@/lib/prospecting/site-fetch";

import { redesDoHtml, telefoneDoHtml, textoDeTerceiro } from "./regras";

const MAX_BYTES = 200_000;

async function lerComTeto(res: Response): Promise<string> {
  const leitor = res.body?.getReader();
  if (!leitor) return "";
  const decoder = new TextDecoder();
  let total = 0;
  let texto = "";
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    const cabe = MAX_BYTES - total;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      // Guarda o que cabe no teto e para de ler: o resto nunca chega à memória inteira.
      texto += decoder.decode(value.subarray(0, Math.max(0, cabe)), { stream: true });
      await leitor.cancel().catch(() => undefined);
      break;
    }
    texto += decoder.decode(value, { stream: true });
  }
  texto += decoder.decode();
  return texto.slice(0, MAX_BYTES);
}

export interface FetchDoSite {
  fetchFn: typeof fetch;
  /** O HTML da última resposta final (não-3xx) lida, ou `null`. */
  ultimoHtml: () => string | null;
}

/** O `fetch` https-only, preso ao IP validado, que guarda o corpo lido. */
export function criarFetchDoSite(
  deps: {
    resolver?: (host: string) => Promise<string[]>;
    requisitar?: RequisicaoHttps;
  } = {},
): FetchDoSite {
  const resolver = deps.resolver ?? resolverDestinoSeguro;
  const requisitar = deps.requisitar ?? requisicaoHttps;
  let ultimo: string | null = null;
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    if (url.protocol !== "https:") throw new Error("unsafe_url:https_required");
    assertSafeOutboundUrl(url.href, { httpsSempre: true });
    const enderecos = await resolver(url.hostname);
    const res = await buscarNoEnderecoValidado(url.href, { ...init, redirect: "manual" }, enderecos, requisitar);
    if (res.status >= 300 && res.status < 400) return res;
    const texto = await lerComTeto(res);
    ultimo = texto;
    const semCorpo = res.status === 204 || res.status === 205 || res.status === 304;
    return new Response(semCorpo ? null : texto, { status: res.status, headers: res.headers });
  }) as typeof fetch;
  return { fetchFn, ultimoHtml: () => ultimo };
}

export interface LeituraDoSite {
  url: string;
  nome: string | null;
  redes: string[];
  telefone: string | null;
  /** Título, descrição, cabeçalhos e trecho do site (até 1200 caracteres), para o resumo. */
  resumoBruto: string | null;
  site: SiteEnrichment;
}

/** Classe em que a página foi de fato lida (há HTML do site para aproveitar). */
function lida(site: SiteEnrichment): boolean {
  return (site.classe === "site-ok" || site.classe === "site-ruim") && (site.http_status ?? 0) < 400;
}

/**
 * Lê `https://<dominio>` e, se não abrir, `https://www.<dominio>`. `null` quando
 * nenhum dos dois entregou página. `prazo` (epoch ms) evita a segunda tentativa
 * quando o orçamento de tempo da rota já foi gasto; `sinal` aborta a leitura em
 * andamento quando ele vence (vai até o `fetch` e corta a nova tentativa).
 */
export async function lerSiteDaEmpresa(
  endereco: string,
  deps: {
    criarFetch?: () => FetchDoSite;
    verificar?: VerificadorDeHost;
    agora?: () => Date;
    prazo?: number;
    sinal?: AbortSignal;
  } = {},
): Promise<LeituraDoSite | null> {
  const criar = deps.criarFetch ?? (() => criarFetchDoSite());
  const agora = deps.agora ?? (() => new Date());
  let base: URL;
  try {
    base = new URL(/^https?:\/\//i.test(endereco) ? endereco : `https://${endereco}`);
  } catch {
    return null;
  }
  base.protocol = "https:";
  const candidatos = [base.origin + base.pathname];
  if (!base.hostname.startsWith("www.")) candidatos.push(`https://www.${base.hostname}/`);
  for (const url of candidatos) {
    if (deps.prazo !== undefined && Date.now() >= deps.prazo) break;
    if (deps.sinal?.aborted) break;
    const { fetchFn, ultimoHtml } = criar();
    const opcoes = { sinal: deps.sinal };
    const site = deps.verificar
      ? await auditarSite(url, agora().toISOString(), fetchFn, deps.verificar, 0, opcoes)
      : await auditarSite(url, agora().toISOString(), fetchFn, undefined, 0, opcoes);
    const html = ultimoHtml();
    if (!lida(site) || !html) continue;
    return {
      url: site.final_url ?? url,
      nome: textoDeTerceiro(conteudoDoTitulo(html), 200),
      redes: redesDoHtml(html),
      telefone: telefoneDoHtml(html),
      resumoBruto: site.conteudo_resumo,
      site,
    };
  }
  return null;
}
