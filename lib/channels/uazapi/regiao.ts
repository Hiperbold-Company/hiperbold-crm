/**
 * A REGIÃO de onde a sessão do WhatsApp sai para a internet, informada no
 * `/instance/connect` (do número novo e da reconexão).
 *
 * Sem região informada o servidor usa um endereço do Brasil, em cidade aleatória.
 * Para um número de outro país isso deixa o aparelho num país e a sessão noutro.
 * Aqui a região segue o número e, sem número conhecido, o país da empresa.
 *
 * ─── Endpoints (docs.uazapi.com) ────────────────────────────────────────────
 *
 *   GET /proxy-managed/cities?country=us&state=fl   público, SEM token
 *   GET /instance/proxy   header `token`  -> mode, proxy_managed_country (medido: "internal" e "br"
 *                         no padrão, com estado e cidade vazios)
 *
 * País fora do catálogo responde 200 com a lista vazia, então `/proxy-managed/countries`
 * não precisa ser consultado.
 *
 * ─── Regras ─────────────────────────────────────────────────────────────────
 *
 * - A região NUNCA impede a conexão: qualquer falha aqui devolve `null` ("não
 *   informar região") dentro de `PRAZO_DA_REGIAO_MS`, e nada lança.
 * - Brasil não é informado: já é o padrão do servidor. A exceção é a instância que está
 *   em outro país e deveria estar no Brasil: ali o padrão não a traz de volta.
 * - Escolha manual fica: mesmo país mantém a cidade, e `custom`/`none` não se mexe.
 * - Log leva o id da conexão e um motivo FIXO; nunca o número, o token ou o texto do erro.
 */
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchParaDestinoDaOrganizacao } from "@/lib/automation/destinos-internos-autorizados";
import { logger } from "@/lib/logger";

/** Teto da decisão INTEIRA (empresa, configuração atual e catálogo somados). */
export const PRAZO_DA_REGIAO_MS = 5_000;

const PAIS_PADRAO_DO_SERVIDOR = "br";

/** Teto de cidades consideradas (o maior país do catálogo tem perto de 7 mil). */
const LIMITE_DE_CIDADES = 5_000;
const CIDADE = /^[a-z0-9_-]{1,60}$/;
const ESTADO = /^[a-z0-9_-]{1,10}$/;

/** Falha com motivo conhecido: só este texto pode ir para o log. */
class SemRegiao extends Error {
  constructor(
    readonly motivo: "prazo_esgotado" | "resposta_recusada" | "catalogo_ilegivel" | "empresa_ilegivel",
  ) {
    super(motivo);
  }
}

export interface Regiao {
  /** ISO alpha-2 minúsculo. */
  pais: string;
  /** Só quando a cidade do catálogo tem `state`. */
  estado: string | null;
  cidade: string;
}

/** Os campos do corpo de `/instance/connect`; nada sem região. */
export function camposDaRegiao(regiao: Regiao | null): Record<string, string> {
  if (!regiao) return {};
  return {
    proxy_managed_country: regiao.pais,
    ...(regiao.estado ? { proxy_managed_state: regiao.estado } : {}),
    proxy_managed_city: regiao.cidade,
  };
}

// ---------------------------------------------------------------------------
// De onde é o número
// ---------------------------------------------------------------------------

/** Códigos de área por estado dos EUA. Fonte: relatório público da NANPA (npa_report.csv), 12/2026. */
const AREAS_DOS_EUA: Record<string, string> = {
  ak: "907",
  al: "205 251 256 334 483 659 938",
  ar: "327 479 501 870",
  az: "480 520 602 623 928",
  ca: "209 213 279 310 323 341 350 357 369 408 415 424 442 510 530 559 562 619 626 628 650 657 661 669 707 714 738 747 760 805 818 820 831 837 840 858 909 916 925 949 951",
  co: "303 719 720 748 970 983",
  ct: "203 475 860 959",
  dc: "202 771",
  de: "302",
  fl: "239 305 321 324 352 386 407 448 561 645 656 689 727 728 754 772 786 813 850 863 904 941 954",
  ga: "229 404 470 478 565 678 706 762 770 912 943",
  hi: "808",
  ia: "319 515 563 641 712",
  id: "208 986",
  il: "217 224 309 312 331 447 464 618 630 708 730 773 779 815 847 861 872",
  in: "219 260 317 463 574 765 812 930",
  ks: "316 620 785 913",
  ky: "270 364 502 606 761 859",
  la: "225 318 337 457 504 985",
  ma: "339 351 413 508 617 774 781 857 978",
  md: "227 240 301 410 443 667",
  me: "207",
  mi: "231 248 269 313 517 586 616 679 734 810 906 947 989",
  mn: "218 320 507 612 651 763 924 952",
  mo: "235 314 417 557 573 636 660 816 975",
  ms: "228 471 601 662 769",
  mt: "406",
  nc: "252 336 451 472 704 743 828 910 919 980 984",
  nd: "701",
  ne: "308 402 531",
  nh: "603",
  nj: "201 551 609 640 732 848 856 862 908 973",
  nm: "505 575",
  nv: "702 725 775",
  ny: "212 315 329 332 347 363 465 516 518 585 607 624 631 646 680 716 718 838 845 914 917 929 934",
  oh: "216 220 234 283 326 330 380 419 436 440 513 567 614 740 937",
  ok: "405 539 572 580 918",
  or: "458 503 541 971",
  pa: "215 223 267 272 412 445 484 570 582 610 717 724 814 835 878",
  ri: "401",
  sc: "803 821 839 843 854 864",
  sd: "605",
  tn: "423 615 629 729 731 865 901 931",
  tx: "210 214 254 281 325 346 361 409 430 432 469 512 621 682 713 726 737 806 817 830 832 903 915 936 940 945 956 972 979",
  ut: "385 435 801",
  va: "276 434 540 571 686 703 757 804 826 948",
  vt: "802",
  wa: "206 253 360 425 509 564",
  wi: "262 274 353 414 534 608 715 920",
  wv: "304 681",
  wy: "307",
};

/** Os outros países e territórios que dividem o +1 (mesma fonte). Nenhum deles é "us". */
const AREAS_DO_MAIS_1_FORA_DOS_EUA: Record<string, string> = {
  ag: "268",
  ai: "264",
  as: "684",
  bb: "246",
  bm: "441",
  bs: "242",
  ca: "204 226 236 249 250 257 263 273 289 306 343 354 365 367 368 382 403 416 418 428 431 437 438 450 468 474 506 514 519 548 568 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 851 867 873 879 902 905 942",
  dm: "767",
  do: "809 829 849",
  gd: "473",
  gu: "671",
  jm: "658 876",
  kn: "869",
  ky: "345",
  lc: "758",
  mp: "670",
  ms: "664",
  pr: "787 939",
  sx: "721",
  tc: "649",
  tt: "868",
  vc: "784",
  vg: "284",
  vi: "340",
};

/** `país:DDI`, do metadata da libphonenumber; em DDI dividido vale o país principal. */
const PAIS_POR_DDI =
  "eg:20 ss:211 ma:212 dz:213 tn:216 ly:218 gm:220 sn:221 mr:222 ml:223 gn:224 ci:225 bf:226 " +
  "ne:227 tg:228 bj:229 mu:230 lr:231 sl:232 gh:233 ng:234 td:235 cf:236 cm:237 cv:238 st:239 " +
  "gq:240 ga:241 cg:242 cd:243 ao:244 gw:245 io:246 ac:247 sc:248 sd:249 rw:250 et:251 so:252 " +
  "dj:253 ke:254 tz:255 ug:256 bi:257 mz:258 zm:260 mg:261 re:262 zw:263 na:264 mw:265 ls:266 " +
  "bw:267 sz:268 km:269 za:27 sh:290 er:291 aw:297 fo:298 gl:299 gr:30 nl:31 be:32 fr:33 " +
  "es:34 gi:350 pt:351 lu:352 ie:353 is:354 al:355 mt:356 cy:357 fi:358 bg:359 hu:36 lt:370 " +
  "lv:371 ee:372 md:373 am:374 by:375 ad:376 mc:377 sm:378 ua:380 rs:381 me:382 xk:383 hr:385 " +
  "si:386 ba:387 mk:389 it:39 ro:40 ch:41 cz:420 sk:421 li:423 at:43 gb:44 dk:45 se:46 no:47 " +
  "pl:48 de:49 fk:500 bz:501 gt:502 sv:503 hn:504 ni:505 cr:506 pa:507 pm:508 ht:509 pe:51 " +
  "mx:52 cu:53 ar:54 br:55 cl:56 co:57 ve:58 gp:590 bo:591 gy:592 ec:593 gf:594 py:595 mq:596 " +
  "sr:597 uy:598 cw:599 my:60 au:61 id:62 ph:63 nz:64 sg:65 th:66 tl:670 nf:672 bn:673 nr:674 " +
  "pg:675 to:676 sb:677 vu:678 fj:679 pw:680 wf:681 ck:682 nu:683 ws:685 ki:686 nc:687 tv:688 " +
  "pf:689 tk:690 fm:691 mh:692 ru:7 jp:81 kr:82 vn:84 kp:850 hk:852 mo:853 kh:855 la:856 " +
  "cn:86 bd:880 tw:886 tr:90 in:91 pk:92 af:93 lk:94 mm:95 mv:960 lb:961 jo:962 sy:963 iq:964 " +
  "kw:965 sa:966 ye:967 om:968 ps:970 ae:971 il:972 bh:973 qa:974 bt:975 mn:976 np:977 ir:98 " +
  "tj:992 tm:993 az:994 ge:995 kg:996 uz:998 kz:76 kz:77 ";

interface Lugar {
  pais: string;
  estado: string | null;
}

const LUGAR_POR_AREA = new Map<string, Lugar>([
  ...Object.entries(AREAS_DOS_EUA).flatMap(([estado, areas]) =>
    areas.split(" ").map((area): [string, Lugar] => [area, { pais: "us", estado }]),
  ),
  ...Object.entries(AREAS_DO_MAIS_1_FORA_DOS_EUA).flatMap(([pais, areas]) =>
    areas.split(" ").map((area): [string, Lugar] => [area, { pais, estado: null }]),
  ),
]);
const LUGAR_POR_DDI = new Map<string, Lugar>(
  PAIS_POR_DDI.trim()
    .split(/\s+/)
    .map((par): [string, Lugar] => {
      const [pais, ddi] = par.split(":") as [string, string];
      return [ddi, { pais, estado: null }];
    }),
);

/**
 * País (e estado, nos EUA) de um número. `null` quando o número não diz: vale outra fonte.
 *
 * Sem o `+`, 10 ou 11 dígitos podem ser um número nacional digitado sem DDI ("31988887777" é de Minas,
 * não da Holanda). Aí só vale o que é inequívoco: 11 dígitos começando em 1 com área conhecida.
 * Também não dizem: +1 sem área geográfica (800, 888...) e código que ninguém usa.
 */
export function lugarDoTelefone(telefone: string | null | undefined): Lugar | null {
  const internacional = (telefone ?? "").trim().startsWith("+");
  const digitos = (telefone ?? "").replace(/\D/g, "");
  if (digitos.startsWith("1")) {
    return digitos.length === 11 ? (LUGAR_POR_AREA.get(digitos.slice(1, 4)) ?? null) : null;
  }
  if (!internacional && digitos.length < 12) return null;
  for (const tamanho of [3, 2, 1]) {
    const lugar = LUGAR_POR_DDI.get(digitos.slice(0, tamanho));
    if (lugar) return lugar;
  }
  return null;
}

/** Número que veio do servidor ou do banco: é sempre completo, com ou sem o `+` escrito. */
function lugarDoNumeroGravado(numero: string | null | undefined): Lugar | null {
  const digitos = (numero ?? "").replace(/\D/g, "");
  return digitos ? lugarDoTelefone(`+${digitos}`) : null;
}

// ---------------------------------------------------------------------------
// Leituras
// ---------------------------------------------------------------------------

async function lerJson(url: string, cabecalhos: Record<string, string>, sinal: AbortSignal): Promise<unknown> {
  const res = await fetchParaDestinoDaOrganizacao()(url, {
    method: "GET",
    headers: { accept: "application/json", ...cabecalhos },
    signal: sinal,
  });
  if (!res.ok) throw new SemRegiao("resposta_recusada");
  return res.json();
}

async function cidadesDoCatalogo(
  baseUrl: string,
  lugar: Lugar,
  sinal: AbortSignal,
): Promise<Regiao[]> {
  const filtro = new URLSearchParams({ country: lugar.pais, ...(lugar.estado ? { state: lugar.estado } : {}) });
  // Público: o token da instância não acompanha.
  const json = (await lerJson(`${baseUrl}/proxy-managed/cities?${filtro}`, {}, sinal)) as {
    cities?: unknown;
  } | null;
  if (!Array.isArray(json?.cities)) throw new SemRegiao("catalogo_ilegivel");
  return (json.cities as Array<{ value?: unknown; state?: unknown } | null>)
    .slice(0, LIMITE_DE_CIDADES)
    .flatMap((c) => {
      const cidade = c?.value;
      const estado = c?.state || null;
      if (typeof cidade !== "string" || !CIDADE.test(cidade)) return [];
      if (estado !== null && (typeof estado !== "string" || !ESTADO.test(estado))) return [];
      return [{ pais: lugar.pais, estado, cidade }];
    });
}

/**
 * A cidade desta conexão. Vence a de maior hash com a semente: a mesma conexão cai
 * sempre na mesma cidade (mesmo que o catálogo mude de ordem ou ganhe cidades) e
 * conexões diferentes se espalham.
 */
async function escolherCidade(
  baseUrl: string,
  lugar: Lugar,
  semente: string,
  sinal: AbortSignal,
): Promise<Regiao | null> {
  let cidades = await cidadesDoCatalogo(baseUrl, lugar, sinal);
  if (cidades.length === 0 && lugar.estado) {
    cidades = await cidadesDoCatalogo(baseUrl, { pais: lugar.pais, estado: null }, sinal);
  }
  let escolhida: Regiao | null = null;
  let maior = "";
  for (const c of cidades) {
    const peso = createHash("sha256").update(`${semente}|${c.estado ?? ""}|${c.cidade}`).digest("hex");
    if (peso > maior) {
      maior = peso;
      escolhida = c;
    }
  }
  return escolhida;
}

/** O país cadastrado na empresa; vazio é Brasil, como no resto do produto. */
async function paisDaEmpresa(admin: SupabaseClient, organizationId: string): Promise<string> {
  const { data, error } = await admin
    .from("organizations")
    .select("country")
    .eq("id", organizationId)
    .maybeSingle();
  if (error || !data) throw new SemRegiao("empresa_ilegivel");
  const pais = ((data as { country?: string | null }).country ?? "").trim().toLowerCase();
  return /^[a-z]{2}$/.test(pais) ? pais : PAIS_PADRAO_DO_SERVIDOR;
}

/**
 * O país configurado hoje na instância, ou `null` quando não se deve mexer: proxy
 * próprio, conexão direta ou resposta que não dá para ler.
 */
async function paisAtualDaInstancia(baseUrl: string, token: string, sinal: AbortSignal): Promise<string | null> {
  const json = (await lerJson(`${baseUrl}/instance/proxy`, { token }, sinal)) as {
    mode?: unknown;
    proxy_managed_country?: unknown;
  } | null;
  if (json?.mode !== "internal") return null;
  const pais = json.proxy_managed_country;
  return typeof pais === "string" && pais.trim() ? pais.trim().toLowerCase() : PAIS_PADRAO_DO_SERVIDOR;
}

// ---------------------------------------------------------------------------
// Decisão
// ---------------------------------------------------------------------------

export interface PedidoDeRegiao {
  organizationId: string;
  /** O id da conexão: a semente da escolha da cidade. */
  sessaoId: string;
  baseUrl: string;
  /** Como a pessoa digitou, COM o `+` se ela o escreveu. */
  telefoneDigitado: string | null;
}

/** Roda a decisão sob o prazo único; falha ou demora viram `null`, com o motivo no log. */
async function semImpedir(
  sessaoId: string,
  decidir: (sinal: AbortSignal) => Promise<Regiao | null>,
): Promise<Regiao | null> {
  const controle = new AbortController();
  let relogio: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      decidir(controle.signal),
      new Promise<never>((_ok, recusar) => {
        relogio = setTimeout(() => {
          recusar(new SemRegiao("prazo_esgotado"));
          controle.abort();
        }, PRAZO_DA_REGIAO_MS);
      }),
    ]);
  } catch (erro) {
    logger.warn("[regiao-da-conexao] seguiu sem região", {
      sessao: sessaoId,
      detail: erro instanceof SemRegiao ? erro.motivo : "falha_na_leitura",
    });
    return null;
  } finally {
    clearTimeout(relogio);
  }
}

/** A região de uma instância recém-criada (que nasce no Brasil), ou `null` para não informar. */
export async function regiaoParaNumeroNovo(admin: SupabaseClient, pedido: PedidoDeRegiao): Promise<Regiao | null> {
  return semImpedir(pedido.sessaoId, async (sinal) => {
    const lugar = lugarDoTelefone(pedido.telefoneDigitado) ?? {
      pais: await paisDaEmpresa(admin, pedido.organizationId),
      estado: null,
    };
    if (lugar.pais === PAIS_PADRAO_DO_SERVIDOR) return null;
    return escolherCidade(pedido.baseUrl, lugar, pedido.sessaoId, sinal);
  });
}

/**
 * A região a informar numa instância que já existe e NÃO está conectada, ou `null`
 * para deixar como está (já é o país certo, ou a configuração foi escolhida à mão).
 */
export async function regiaoParaReconectar(
  admin: SupabaseClient,
  pedido: PedidoDeRegiao & {
    token: string;
    /** O número da conexão, do banco ou do servidor: sempre completo. */
    numeroGravado: string | null;
    /**
     * Pareamento que ainda não conectou: ninguém escolheu região à mão, então o que está lá veio da
     * tentativa anterior e a empresa do Brasil também o corrige.
     */
    pendente: boolean;
  },
): Promise<Regiao | null> {
  return semImpedir(pedido.sessaoId, async (sinal) => {
    const doNumero = lugarDoTelefone(pedido.telefoneDigitado) ?? lugarDoNumeroGravado(pedido.numeroGravado);
    const lugar = doNumero ?? { pais: await paisDaEmpresa(admin, pedido.organizationId), estado: null };
    // Empresa do Brasil sem número conhecido não prova que a região de uma conexão antiga está errada.
    if (!doNumero && !pedido.pendente && lugar.pais === PAIS_PADRAO_DO_SERVIDOR) return null;
    const atual = await paisAtualDaInstancia(pedido.baseUrl, pedido.token, sinal);
    if (!atual || atual === lugar.pais) return null;
    return escolherCidade(pedido.baseUrl, lugar, pedido.sessaoId, sinal);
  });
}
