/**
 * O BLOCO "ORIGEM" DO NEGÓCIO — de onde veio ESTA oportunidade.
 *
 * Função pura: recebe o que a rota leu e devolve o que a tela mostra. Nada aqui
 * consulta banco, e por isso a regra inteira é testável sem Supabase.
 *
 * ─── Por negócio primeiro, do contato depois ────────────────────────────────
 *
 * O contato guarda o PRIMEIRO anúncio que trouxe a pessoa e nunca o reescreve
 * (`estamparAtribuicaoDoContato`). Quem voltou meses depois por outro anúncio
 * abre um negócio NOVO, e o anúncio desse negócio é o da mensagem que o abriu —
 * não o do primeiro toque. Por isso a ordem é:
 *
 *   1. o anúncio da MENSAGEM que abriu o negócio (`messages.metadata.anuncio`);
 *   2. o que o próprio negócio recebeu na entrada por formulário/webhook
 *      (`crm_leads.source_metadata` com `webhook_source_id`);
 *   3. os campos de rastreamento do negócio (`custom_fields` `utm_*`, `fbclid`,
 *      `gclid`), que automações externas também preenchem;
 *   4. só na falta de tudo isso, o que o CONTATO tem — e a tela diz "do contato".
 *
 * ⚠️ `crm_leads.source_metadata` SEM `webhook_source_id` não conta como "do
 * negócio": no nascimento pela conversa ele é uma CÓPIA do `source_metadata` do
 * contato (primeiro toque), e no negócio de campanha de disparo os
 * `campaign_*` são da campanha interna, não de anúncio. Ler essa cópia como dado
 * do negócio mostraria, no segundo negócio, o anúncio do primeiro.
 *
 * A procedência é por GRUPO (anúncio; rastreamento), não do bloco inteiro: um
 * negócio antigo pode ter as UTMs que a automação gravou nele e o anúncio só no
 * contato. Os dois aparecem, cada um com a sua procedência.
 *
 * Campo vazio não sai. Sem nada em nenhum grupo, `vazio: true` e a tela diz
 * "Origem não registrada" — nunca um dado inventado.
 *
 * ─── Último toque e primeiro toque (decisão de 18/12/2026) ───────────────────
 *
 * Quem se cadastra de novo grava o ÚLTIMO toque em `source_metadata.ultimo_toque`
 * (`lib/leads/ultimo-toque.ts`), no negócio e no contato. O rastreamento mostra
 * o último em destaque (`rastreio`) e o primeiro embaixo (`primeiro_rastreio`),
 * este só quando os dois diferem. O último toque do negócio é lido ANTES do corte
 * de `metadataEhDoNegocio`: o negócio que nasceu pela conversa e depois recebeu
 * um recadastro por formulário tem último toque próprio, mesmo sem
 * `webhook_source_id` no topo. O do contato só entra quando o negócio não tem
 * rastreamento próprio nenhum, como o primeiro toque do contato.
 */
import { lerUltimoToque } from "./ultimo-toque";
import {
  lerAnuncioDoContato,
  miniaturaPermitida,
  redeLegivel,
  tipoDeMidiaLegivel,
  urlSegura,
  type AnuncioDaMensagem,
  type MidiaDoAnuncio,
  type RedeDoAnuncio,
} from "./atribuicao-de-anuncio";

export type ProcedenciaDaOrigem = "negocio" | "contato";

export interface AnuncioDaOrigem {
  de: ProcedenciaDaOrigem;
  titulo: string | null;
  texto: string | null;
  url: string | null;
  /** Só de `*.fbcdn.net` / `*.cdninstagram.com` (`miniaturaPermitida`). */
  miniatura: string | null;
  ad_id: string | null;
  ad_nome: string | null;
  conjunto_id: string | null;
  conjunto_nome: string | null;
  campanha_id: string | null;
  campanha_nome: string | null;
  rede: RedeDoAnuncio | null;
  midia: MidiaDoAnuncio | null;
  ctwa_clid: string | null;
}

export interface RastreioDaOrigem {
  de: ProcedenciaDaOrigem;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  fbclid: string | null;
  gclid: string | null;
  /** Página ou link de captura, só `https:`. */
  pagina: string | null;
}

export interface OrigemDoNegocio {
  anuncio: AnuncioDaOrigem | null;
  /** O rastreamento MAIS RECENTE (o último toque, quando há; senão o único que existe). */
  rastreio: RastreioDaOrigem | null;
  /** O PRIMEIRO toque, só quando há último toque e ele difere do primeiro. */
  primeiro_rastreio?: RastreioDaOrigem;
  vazio: boolean;
}

/** A mensagem que abriu o negócio: o anúncio dela e o clique (`ctwa_clid`). */
export interface MensagemDeAbertura {
  anuncio: AnuncioDaMensagem | null;
  ctwa_clid: string | null;
}

export interface EntradaDaOrigem {
  mensagem: MensagemDeAbertura | null;
  /** `crm_leads.source_metadata` — só conta se for do negócio (ver o cabeçalho). */
  metadataDoNegocio: unknown;
  /** `crm_leads.custom_fields`, JÁ recortado para o papel de quem lê. */
  camposDoNegocio: unknown;
  /** `contacts.source_metadata`; `null` quando o contato é anonimizado ou não existe. */
  metadataDoContato: unknown;
}

/** Nomes e ids de anúncio, conjunto e campanha resolvidos na plataforma. */
export interface HierarquiaDaOrigem {
  adName: string | null;
  adsetId: string | null;
  adsetName: string | null;
  campaignId: string | null;
  campaignName: string | null;
}

type Bruto = Record<string, unknown>;

function objeto(v: unknown): Bruto {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Bruto) : {};
}

/** Texto aparado e não vazio; número vira texto (id numérico de anúncio). */
function texto(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s === "" ? null : s;
}

/** A primeira chave com valor. Chave procurada também sem caixa (`UTM_Source`). */
function primeiro(m: Bruto, chaves: readonly string[]): string | null {
  for (const chave of chaves) {
    const direto = texto(m[chave]);
    if (direto) return direto;
  }
  const minusculas = new Map(Object.keys(m).map((k) => [k.toLowerCase(), k]));
  for (const chave of chaves) {
    const real = minusculas.get(chave.toLowerCase());
    const valor = real ? texto(m[real]) : null;
    if (valor) return valor;
  }
  return null;
}

/**
 * O `source_metadata` do negócio é dado DO NEGÓCIO? Só quando a entrada foi por
 * formulário/webhook, que grava `webhook_source_id` junto do que o envio trouxe.
 */
export function metadataEhDoNegocio(metadata: unknown): boolean {
  return texto(objeto(metadata).webhook_source_id) !== null;
}

const CHAVES_DA_PAGINA = ["page_url", "landing_page"] as const;

function rastreioDe(fontes: Bruto[], de: ProcedenciaDaOrigem): RastreioDaOrigem | null {
  const ler = (chaves: readonly string[]) => {
    for (const f of fontes) {
      const v = primeiro(f, chaves);
      if (v) return v;
    }
    return null;
  };
  const r: RastreioDaOrigem = {
    de,
    utm_source: ler(["utm_source"]),
    utm_medium: ler(["utm_medium"]),
    utm_campaign: ler(["utm_campaign"]),
    utm_content: ler(["utm_content"]),
    utm_term: ler(["utm_term"]),
    fbclid: ler(["fbclid"]),
    gclid: ler(["gclid"]),
    pagina: urlSegura(ler(CHAVES_DA_PAGINA)),
  };
  const { de: _de, ...valores } = r;
  return Object.values(valores).some((v) => v !== null) ? r : null;
}

function anuncioTemAlgo(a: AnuncioDaOrigem): boolean {
  const { de: _de, ...valores } = a;
  return Object.values(valores).some((v) => v !== null);
}

/** O anúncio do NEGÓCIO: a mensagem de abertura, completada pelo envio do formulário. */
function anuncioDoNegocio(mensagem: MensagemDeAbertura | null, meta: Bruto): AnuncioDaOrigem | null {
  const m = mensagem?.anuncio ?? null;
  const url = m?.url ?? null;
  const a: AnuncioDaOrigem = {
    de: "negocio",
    titulo: m?.titulo ?? null,
    texto: m?.texto ?? null,
    url,
    miniatura: miniaturaPermitida(m?.miniatura),
    ad_id: m?.ad_id ?? primeiro(meta, ["ad_id"]),
    ad_nome: primeiro(meta, ["ad_name"]),
    conjunto_id: primeiro(meta, ["adset_id"]),
    conjunto_nome: primeiro(meta, ["adset_name"]),
    campanha_id: primeiro(meta, ["campaign_id"]),
    campanha_nome: primeiro(meta, ["campaign_name"]),
    rede: m?.rede ?? null,
    midia: m?.midia ?? null,
    ctwa_clid: texto(mensagem?.ctwa_clid),
  };
  return anuncioTemAlgo(a) ? a : null;
}

/** O anúncio do CONTATO (primeiro toque), no formato da tela. */
function anuncioDoContato(meta: Bruto): AnuncioDaOrigem | null {
  const plataforma = texto(meta.ad_platform);
  // Origem de site (`ad_platform: "site"`) não é anúncio: ela entra no rastreamento.
  if (!plataforma || plataforma === "site") return null;
  const lido = lerAnuncioDoContato(meta);
  const cru = objeto(meta.ad_raw);
  const url = lido?.url ?? null;
  // O clique só é `ctwa_clid` no clique-para-WhatsApp da Meta: o capturado na
  // página (`ad_click_source: "site"`) é `fbclid`/`gclid` e aparece como tal.
  const ctwa =
    plataforma === "meta_ads" && texto(meta.ad_click_source) !== "site" ? texto(meta.ad_source_id) : null;
  const a: AnuncioDaOrigem = {
    de: "contato",
    titulo: lido?.titulo ?? null,
    texto: lido?.texto ?? null,
    url,
    miniatura: miniaturaPermitida(lido?.miniatura),
    ad_id: lido?.ad_id ?? null,
    ad_nome: primeiro(meta, ["ad_name"]),
    conjunto_id: primeiro(meta, ["adset_id"]),
    conjunto_nome: primeiro(meta, ["adset_name"]),
    campanha_id: primeiro(meta, ["campaign_id"]),
    campanha_nome: primeiro(meta, ["campaign_name"]),
    // Só quando o payload DIZ o app: o host do link diz onde o post mora, não
    // onde o anúncio rodou (o post do Facebook pode ter rodado no Instagram).
    rede: redeLegivel(cru.sourceApp ?? cru.source_app ?? cru.entryPointConversionApp),
    midia:
      tipoDeMidiaLegivel(meta.ad_media_type) ??
      tipoDeMidiaLegivel(meta.midia_anuncio) ??
      tipoDeMidiaLegivel(cru.media_type) ??
      tipoDeMidiaLegivel(cru.mediaType),
    ctwa_clid: ctwa,
  };
  return anuncioTemAlgo(a) ? a : null;
}

export function montarOrigemDoNegocio(entrada: EntradaDaOrigem): OrigemDoNegocio {
  const metaDoNegocio = metadataEhDoNegocio(entrada.metadataDoNegocio) ? objeto(entrada.metadataDoNegocio) : {};
  const campos = objeto(entrada.camposDoNegocio);
  const metaDoContato = objeto(entrada.metadataDoContato);

  const doNegocio = anuncioDoNegocio(entrada.mensagem, metaDoNegocio);
  const doContato = anuncioDoContato(metaDoContato);
  // MESMO anúncio no negócio e no contato: a mensagem antiga não guardava mídia
  // nem rede, e o contato guarda (payload cru). Só esses dois vêm emprestados —
  // o clique (`ctwa_clid`) é de uma pessoa numa hora e nunca se empresta.
  const anuncio =
    doNegocio && doContato && doNegocio.ad_id && doNegocio.ad_id === doContato.ad_id
      ? { ...doNegocio, midia: doNegocio.midia ?? doContato.midia, rede: doNegocio.rede ?? doContato.rede }
      : (doNegocio ?? doContato);
  // PRIMEIRO TOQUE: os campos do negócio vêm antes do `source_metadata`, porque são o que a
  // equipe vê e edita no bloco "Rastreamento" (e o recadastro nunca os reescreve).
  const primeiroToque =
    rastreioDe([campos, metaDoNegocio], "negocio") ?? rastreioDe([metaDoContato], "contato");
  // O último toque: o do negócio sempre que houver; o do contato só quando o negócio não tem
  // rastreamento próprio (o mesmo degrau em que o primeiro toque do contato entra).
  const ultimoDoNegocio = rastreioDe([lerUltimoToque(entrada.metadataDoNegocio) ?? {}], "negocio");
  const ultimoDoContato =
    primeiroToque?.de === "negocio" ? null : rastreioDe([lerUltimoToque(entrada.metadataDoContato) ?? {}], "contato");
  const ultimoToque = ultimoDoNegocio ?? ultimoDoContato;

  const rastreio = ultimoToque ?? primeiroToque;
  const mostrarPrimeiro = ultimoToque !== null && primeiroToque !== null && !mesmosValores(ultimoToque, primeiroToque);

  return {
    anuncio,
    rastreio,
    ...(mostrarPrimeiro ? { primeiro_rastreio: primeiroToque } : {}),
    vazio: anuncio === null && rastreio === null,
  };
}

/** Os dois rastreamentos dizem a mesma coisa? A procedência (`de`) não conta. */
function mesmosValores(a: RastreioDaOrigem, b: RastreioDaOrigem): boolean {
  const { de: _a, ...va } = a;
  const { de: _b, ...vb } = b;
  return (Object.keys(va) as Array<keyof typeof va>).every((k) => va[k] === vb[k]);
}

/**
 * Completa nomes e ids com o que a plataforma respondeu, SEM sobrescrever o que
 * já veio gravado. Só faz sentido quando o anúncio tem `ad_id`.
 */
export function comHierarquia(origem: OrigemDoNegocio, h: HierarquiaDaOrigem | null): OrigemDoNegocio {
  if (!h || !origem.anuncio) return origem;
  const a = origem.anuncio;
  return {
    ...origem,
    anuncio: {
      ...a,
      ad_nome: a.ad_nome ?? texto(h.adName),
      conjunto_id: a.conjunto_id ?? texto(h.adsetId),
      conjunto_nome: a.conjunto_nome ?? texto(h.adsetName),
      campanha_id: a.campanha_id ?? texto(h.campaignId),
      campanha_nome: a.campanha_nome ?? texto(h.campaignName),
    },
  };
}

/** Falta algum nome que a plataforma poderia dar? Decide se a rota pergunta. */
export function faltaNomeDoAnuncio(origem: OrigemDoNegocio): boolean {
  const a = origem.anuncio;
  return !!a?.ad_id && (!a.ad_nome || !a.conjunto_nome || !a.campanha_nome);
}
