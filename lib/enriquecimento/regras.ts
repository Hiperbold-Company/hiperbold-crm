/**
 * ENRIQUECIMENTO DE CONTATOS ("Buscar dados da empresa") — as regras puras.
 *
 * Sem rede e sem banco: o que decide POR ONDE buscar, o formato do que se
 * guarda e o estado que a tela lê. A rota (`app/api/v1/contacts/[id]/enriquecimento`)
 * e o resumo do painel (`crm-summary`) leem as MESMAS funções, para o botão
 * nunca prometer uma busca que a rota recusaria.
 *
 * Só dado de EMPRESA (pessoa jurídica, público). Do contato saem para fora
 * apenas o DOMÍNIO do e-mail e o texto do campo Empresa — nunca o e-mail
 * inteiro, o nome, o telefone ou o endereço da pessoa.
 */
import { z } from "zod";

import { cargoEEmpresa } from "@/lib/contacts/cargo-e-empresa";
import { prospectEnrichmentSchema } from "@/lib/prospecting/schema";

/** Teto de buscas por organização a cada dia (UTC), contado no Upstash. */
export const LIMITE_DIARIO_POR_ORGANIZACAO = 200;
/** Buscas por pessoa por hora, com ou sem gasto (teto contra uso repetido do servidor). */
export const LIMITE_POR_PESSOA_POR_HORA = 30;
/** Buscas por organização por hora, com ou sem gasto: a vaga diária volta quando nada pago rodou. */
export const LIMITE_POR_ORGANIZACAO_POR_HORA = 120;
/** Janela do contador da organização: um dia. */
export const JANELA_DIARIA_SEGUNDOS = 86_400;
/** Intervalo mínimo entre duas buscas do MESMO contato (gerente pode forçar). */
export const DIAS_ENTRE_BUSCAS_DO_CONTATO = 7;

/** Teto do texto de terceiro que se guarda e se mostra (descrição do site). */
export const MAX_CHARS_DESCRICAO = 400;

/** Provedores de e-mail gratuito: domínio deles não é o site da empresa. */
const DOMINIOS_GRATUITOS = new Set([
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.com.br", "outlook.com", "outlook.com.br",
  "live.com", "live.com.br", "msn.com", "yahoo.com", "yahoo.com.br", "ymail.com", "rocketmail.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "uol.com.br", "bol.com.br", "terra.com.br",
  "ig.com.br", "globo.com", "globomail.com", "r7.com", "zipmail.com.br", "oi.com.br",
  "protonmail.com", "proton.me", "pm.me", "gmx.com", "gmx.net", "mail.com", "yandex.com",
  "yandex.ru", "tutanota.com", "zoho.com", "hey.com", "qq.com", "163.com",
]);

/**
 * O domínio do e-mail, quando ele é CORPORATIVO; `null` para gratuito, malformado,
 * literal de IP ou nome sem ponto. Devolve só o domínio: o resto do endereço
 * (que identifica a pessoa) nunca sai daqui.
 */
export function dominioCorporativo(email: string | null | undefined): string | null {
  if (typeof email !== "string") return null;
  const limpo = email.trim().toLowerCase();
  const arroba = limpo.lastIndexOf("@");
  if (arroba <= 0 || arroba === limpo.length - 1) return null;
  const dominio = limpo.slice(arroba + 1).replace(/\.$/, "");
  if (dominio.length > 253) return null;
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(dominio)) return null;
  if (DOMINIOS_GRATUITOS.has(dominio)) return null;
  return dominio;
}

/** O campo Empresa do contato (custom_fields `empresa`/`company`/`company_name`), com o do negócio de reserva. */
export function empresaDoContato(
  camposDoContato: Record<string, unknown> | null | undefined,
  camposDoNegocio?: Record<string, unknown> | null,
): string | null {
  const empresa = cargoEEmpresa(camposDoContato, camposDoNegocio).empresa;
  if (!empresa) return null;
  const texto = empresa.replace(/\s+/g, " ").trim().slice(0, 120);
  return texto.length >= 2 ? texto : null;
}

export type MotivoSemBusca = "sem_email_corporativo_nem_empresa" | "sem_chave_e_sem_email";

export interface CaminhosDaBusca {
  /** (a) ler o site do domínio do e-mail. */
  site: string | null;
  /** (b) pesquisar o campo Empresa no provedor da Prospecção. */
  busca: string | null;
  /** Nenhum caminho: o porquê, para a tela explicar. */
  motivo: MotivoSemBusca | null;
}

/** Por onde dá para buscar, na ordem do plano: e-mail corporativo, depois o campo Empresa. */
export function escolherCaminhos(entrada: {
  dominio: string | null;
  empresa: string | null;
  temChaveDoProvedor: boolean;
}): CaminhosDaBusca {
  const site = entrada.dominio;
  const busca = entrada.empresa && entrada.temChaveDoProvedor ? entrada.empresa : null;
  if (site || busca) return { site, busca, motivo: null };
  return {
    site: null,
    busca: null,
    motivo: entrada.empresa ? "sem_chave_e_sem_email" : "sem_email_corporativo_nem_empresa",
  };
}

/**
 * O que fica em `contact_enrichments.dados`: o formato do enriquecimento da
 * Prospecção (que `LeadEnrichment` já lê) mais o que só esta busca traz.
 * Estendido, e não o schema da Prospecção puro: aquele descarta chave
 * desconhecida e a descrição sumiria calada na leitura.
 */
export const dadosDoEnriquecimentoSchema = prospectEnrichmentSchema.extend({
  descricao: z.string().max(MAX_CHARS_DESCRICAO).nullable().default(null),
  setor: z.string().max(80).nullable().default(null),
  cidade: z.string().max(80).nullable().default(null),
  telefone: z.string().max(40).nullable().default(null),
  /** Faltou a chave do provedor: só a leitura do site rodou. */
  parcial: z.boolean().default(false),
});
export type DadosDoEnriquecimento = z.infer<typeof dadosDoEnriquecimentoSchema>;

export type FonteDoEnriquecimento = "site" | "busca";

/** `fonte` da linha que só registra uma tentativa paga sem resultado (sem dado para mostrar). */
export const FONTE_SEM_RESULTADO = "nenhum";

/**
 * Texto de terceiro (site, provedor) vira texto PURO e curto: sem tag, sem
 * link, sem quebra de linha, sem caractere de controle. É o que a tela mostra
 * e o que pode chegar a um contexto de IA — nunca instrução.
 */
export function textoDeTerceiro(valor: unknown, max: number): string | null {
  if (typeof valor !== "string") return null;
  const limpo = valor
    .replace(/<[^>]*>/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/www\.\S+/gi, " ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
  if (!limpo) return null;
  return limpo.length > max ? `${limpo.slice(0, max - 1).trimEnd()}…` : limpo;
}

const REDES = /^(?:www\.|m\.|pt-br\.)?(instagram\.com|facebook\.com|linkedin\.com|youtube\.com|tiktok\.com|x\.com|twitter\.com)$/i;

/** Links de rede social que o próprio site publica (até 5, só https/http, sem link de compartilhar). */
export function redesDoHtml(html: string): string[] {
  const achadas = new Set<string>();
  for (const m of html.matchAll(/href\s*=\s*["']([^"'\s]{8,500})["']/gi)) {
    let url: URL;
    try {
      url = new URL(m[1]!);
    } catch {
      continue;
    }
    if (!["https:", "http:"].includes(url.protocol)) continue;
    if (!REDES.test(url.hostname)) continue;
    if (/share|sharer|intent|plugins|dialog/i.test(url.pathname)) continue;
    if (url.pathname === "/" || url.pathname === "") continue;
    url.search = "";
    url.hash = "";
    // O teto vale DEPOIS de normalizar: o `URL` codifica acento e espaço, e um href de 500
    // caracteres pode sair com mais — o que reprovaria o schema de `socials` na gravação.
    if (url.href.length > 500) continue;
    achadas.add(url.href);
    if (achadas.size >= 5) break;
  }
  return [...achadas];
}

/** O primeiro `tel:` do site, só dígitos e `+`, entre 8 e 15 dígitos. */
export function telefoneDoHtml(html: string): string | null {
  for (const m of html.matchAll(/href\s*=\s*["']tel:([^"']{4,40})["']/gi)) {
    let bruto: string;
    try {
      bruto = decodeURIComponent(m[1]!.replace(/%(?![0-9a-f]{2})/gi, "%25"));
    } catch {
      // Sequência de bytes que não é UTF-8 (`%E0%A4%A`): o link é lixo, não derruba a leitura.
      continue;
    }
    const digitos = bruto.replace(/\D/g, "");
    if (digitos.length >= 8 && digitos.length <= 15) return `${bruto.trim().startsWith("+") ? "+" : ""}${digitos}`;
  }
  return null;
}

/** Palavras do nome com 3+ letras, sem acento — para conferir que o resultado da busca é a empresa pedida. */
function palavras(texto: string): Set<string> {
  return new Set(
    texto
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((p) => p.length >= 3 && !["ltda", "eireli", "epp", "comercio", "servicos", "the"].includes(p)),
  );
}

/** O nome achado divide ao menos uma palavra com o pedido? Sem isso, homônimo de outra cidade entraria. */
export function nomeCasa(pedido: string, achado: string): boolean {
  const a = palavras(pedido);
  if (a.size === 0) return false;
  for (const p of palavras(achado)) if (a.has(p)) return true;
  return false;
}

export interface StatusDoEnriquecimento {
  pode_buscar: boolean;
  motivo_sem_busca: MotivoSemBusca | null;
  tem_chave_provedor: boolean;
  parcial: boolean;
  proxima_busca_em: string | null;
  limite_org_atingido: boolean;
  pode_atualizar: boolean;
}

/**
 * Quando o contato pode ser buscado de novo; `null` = já pode. Conta a partir da MAIS RECENTE
 * entre a coleta e a última tentativa paga (`tentativa_em`), com ou sem resultado.
 */
export function proximaBuscaEm(
  coletadoEm: string | null | undefined,
  agora: Date,
  tentativaEm?: string | null,
): string | null {
  const carimbos = [coletadoEm, tentativaEm]
    .map((c) => (c ? Date.parse(c) : Number.NaN))
    .filter((t) => Number.isFinite(t));
  if (carimbos.length === 0) return null;
  const t = Math.max(...carimbos);
  const proxima = t + DIAS_ENTRE_BUSCAS_DO_CONTATO * 86_400_000;
  return proxima > agora.getTime() ? new Date(proxima).toISOString() : null;
}

/** O estado que a tela lê para escolher o que mostrar (contrato do plano, 04/12). */
export function statusDoEnriquecimento(entrada: {
  caminhos: CaminhosDaBusca;
  temChaveDoProvedor: boolean;
  /** Quando o dado VIGENTE foi colhido; `null` quando não há dado (nem que haja tentativa). */
  coletadoEm: string | null;
  /** Última tentativa paga, com ou sem resultado: também arma o intervalo do contato. */
  tentativaEm?: string | null;
  parcial: boolean;
  limiteOrgAtingido: boolean;
  gerenteOuAcima: boolean;
  agora: Date;
}): StatusDoEnriquecimento {
  const temCaminho = entrada.caminhos.motivo === null;
  const proxima = proximaBuscaEm(entrada.coletadoEm, entrada.agora, entrada.tentativaEm);
  const livre = temCaminho && !entrada.limiteOrgAtingido;
  return {
    pode_buscar: livre && proxima === null,
    motivo_sem_busca: entrada.caminhos.motivo,
    tem_chave_provedor: entrada.temChaveDoProvedor,
    parcial: entrada.parcial,
    proxima_busca_em: proxima,
    limite_org_atingido: entrada.limiteOrgAtingido,
    pode_atualizar: livre && entrada.coletadoEm !== null && (proxima === null || entrada.gerenteOuAcima),
  };
}
