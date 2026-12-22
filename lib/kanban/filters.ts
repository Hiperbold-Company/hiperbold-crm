import type { Lead } from "@/lib/types/leads";
import type { CustomFieldDef } from "@/lib/schemas/settings";
import { escopoDoCampo } from "@/lib/leads/campos-do-funil";
import {
  dentroDoFiltroDeData,
  filtroDeDataFromParams,
  filtroDeDataToParams,
  ultimaMovimentacao,
  type FiltroDeData,
} from "@/lib/kanban/datas-do-lead";
import { diaDeHojeLocal } from "@/lib/ai/pacing-knobs";
import { cardTemMarcador, cardTemTodasNaMesmaCaixa } from "@/lib/kanban/marcadores-do-card";
import {
  type ModoDeEtiqueta,
  marcadoresEscolhidos,
  modoDeEtiqueta,
} from "@/lib/inbox/marcador-da-conversa";

/**
 * Prefixo que marca um dono AGENTE no filtro (0070). O param de URL continua
 * sendo `owner=` — humano é o uuid puro, agente é `agent:<uuid>`, e o board
 * não precisa de dois seletores para a mesma pergunta ("de quem é isto?").
 */
export const AGENT_OWNER_PREFIX = "agent:";

export function agentOwnerFilter(agentId: string): string {
  return `${AGENT_OWNER_PREFIX}${agentId}`;
}

export function parseAgentOwnerFilter(value: string | undefined): string | null {
  if (!value?.startsWith(AGENT_OWNER_PREFIX)) return null;
  return value.slice(AGENT_OWNER_PREFIX.length) || null;
}

/**
 * O filtro "Eventos manuais": quantos eventos o negócio tem registrados À MÃO
 * ("Registrar evento" da ficha — `crm_lead_activities` com `type = 'note'` e
 * `source_module = 'manual'`, ver `lib/leads/evento-manual.ts`). A contagem vem
 * do banco (`GET /api/v1/pipelines/[id]/eventos-manuais`, migration 0979); aqui
 * só se compara.
 */
export type OperadorDeEventosManuais = "lt" | "eq" | "gt";
export const OPERADORES_DE_EVENTOS_MANUAIS: readonly OperadorDeEventosManuais[] = [
  "lt",
  "eq",
  "gt",
];
export interface FiltroDeEventosManuais {
  op: OperadorDeEventosManuais;
  /** Inteiro ≥ 0. */
  n: number;
}

/** O negócio com `total` eventos manuais passa no filtro? */
export function atendeEventosManuais(total: number, filtro: FiltroDeEventosManuais): boolean {
  if (filtro.op === "lt") return total < filtro.n;
  if (filtro.op === "eq") return total === filtro.n;
  return total > filtro.n;
}

/** `eventos=gt:5` na URL. Valor malformado é filtro AUSENTE, nunca um número inventado. */
export function filtroDeEventosManuaisFromParam(
  valor: string | null | undefined,
): FiltroDeEventosManuais | undefined {
  const m = /^(lt|eq|gt):(\d{1,6})$/.exec(valor ?? "");
  if (!m) return undefined;
  return { op: m[1] as OperadorDeEventosManuais, n: Number(m[2]) };
}

export function filtroDeEventosManuaisToParam(filtro: FiltroDeEventosManuais): string {
  return `${filtro.op}:${filtro.n}`;
}

export interface LeadFilters {
  /** userId | `agent:<uuid>` | "any" | "unassigned" */
  owner?: string | "any" | "unassigned";
  status?: "all" | "open" | "won" | "lost";
  /**
   * A etiqueta escolhida, ou VÁRIAS (#1274).
   *
   * `string` continua aceito porque é o que o `filtersFromParams` entrega num
   * link salvo e o que qualquer chamada antiga manda. As DUAS formas passam pelo
   * MESMO normalizador (`marcadoresDoFiltro`), então "uma" nunca tem dois
   * sentidos — nem entre uma versão antiga do link e a de hoje.
   */
  tag?: string | readonly string[];
  /** E ou OU entre as etiquetas escolhidas (#1274). `e` é o padrão. */
  tagMode?: ModoDeEtiqueta;
  search?: string;
  /**
   * Limite de valor mínimo/máximo, em centavos (#1531).
   *
   * ⚠️ NÃO É COMPARÁVEL SOZINHO: ver `valueCurrency`. Guardar centavos sem
   * dizer a moeda é guardar metade da pergunta.
   */
  valueCentsMin?: number | null;
  valueCentsMax?: number | null;
  /**
   * A MOEDA EM QUE OS LIMITES DE VALOR FORAM ESCRITOS (#1531).
   *
   * Quem monta o filtro coloca aqui a da organização — é o padrão do issue.
   * Só dentro dela os centavos se comparam: `valueCentsMin` de 1.000,00 em real
   * não é pergunta nenhuma para um negócio de 5.000,00 € — responder exigiria
   * converter, e converter é o que a issue proíbe (o valor real só se conhece
   * no pagamento).
   *
   * Lead SEM moeda declarada (`currency` nulo, dado anterior à coluna) nasceu
   * na moeda da organização — e é nela que o limite nasce por padrão —, então
   * ele é comparável. Sem `valueCurrency`, nenhum lead é: o limite não responde
   * "fora do intervalo", ele não sabe nem qual é a pergunta.
   */
  valueCurrency?: string | null;
  overdueOnly?: boolean;
  /** O `lost_reason` exato do card — filtro de perda (issue #1537). */
  lostReason?: string;
  /** A categoria do motivo de perda (issue #1537), resolvida no funil. */
  lostCategory?: string;
  /** "Criado em" (`crm_leads.created_at`): atalho ou período, no fuso da organização. */
  createdAt?: FiltroDeData;
  /** "Última movimentação" (`stage_changed_at`, ou `created_at` se nulo). */
  movedAt?: FiltroDeData;
  /** "Eventos manuais": operador + número (ver `FiltroDeEventosManuais`). */
  manualEvents?: FiltroDeEventosManuais;
}

/**
 * A lista de marcadores do filtro, sem vazio e sem repetido.
 *
 * Mora AQUI e não no `FilterBar` por uma razão que já custou defeito duas vezes
 * neste arquivo: quem MONTA o filtro e quem o APLICA precisam responder a mesma
 * pergunta. Com a regra escrita duas vezes, o seletor oferece uma combinação que
 * a lista nunca casa — sem erro, sem sintoma, só um filtro que devolve vazio.
 */
export function marcadoresDoFiltro(tag: LeadFilters["tag"]): string[] {
  if (tag == null) return [];
  const crus = typeof tag === "string" ? [tag] : tag;
  return marcadoresEscolhidos(crus);
}

/** A cor/ponto que o gatilho mostra: a primeira escolhida, ou nada. */
export function primeiroMarcador(tag: LeadFilters["tag"]): string | undefined {
  return marcadoresDoFiltro(tag)[0];
}

/**
 * Serializa/deserializa os filtros do board em query params (deep-linkável).
 * Só os controles expostos na FilterBar: owner, status, tag, busca, atrasados.
 *
 * ⚠️ `getAll` no `tag` (#1274): a repetição na URL (`?tag=vip&tag=orçamento`) é o
 * que faz o link do funil com duas etiquetas sobreviver a um F5 e a um link
 * colado no chat. Um `get` leria a primeira e o deep-link mentiria sem aviso.
 * O `modo` só sai quando é `ou` — `e` é o padrão, e um `?tag=vip` de hoje não
 * ganha um `&modo=e` colado nele.
 */
export function filtersFromParams(
  sp: { get(key: string): string | null; getAll?: (key: string) => string[] },
): LeadFilters {
  const owner = sp.get("owner");
  const status = sp.get("status");
  // `getAll` não existe no tipo mínimo desta assinatura (o chamador real passa um
  // `URLSearchParams`), e o fallback de uma lista mantém o deep-link legível
  // quando um objeto de busca minimalista é passado em teste.
  const tags = typeof sp.getAll === "function" ? sp.getAll("tag") : [];
  const tag = tags.length > 0 ? tags : sp.get("tag") ?? undefined;
  const search = sp.get("q");
  const modo = sp.get("modo") ?? undefined;
  return {
    owner: owner ?? undefined,
    status:
      status === "open" || status === "won" || status === "lost" || status === "all"
        ? status
        : "all",
    tag: tag ?? undefined,
    // Um `modo` fora dos dois vira `e`, e não erro: a URL é deep-link e não
    // resposta de API. O `z.enum` do servidor recusa (422) porque ali o
    // integrador precisa corrigir; aqui a tela não pode quebrar por um parâmetro
    // colado à mão.
    ...(modoDeEtiqueta(modo) ? { tagMode: modoDeEtiqueta(modo) } : {}),
    search: search ?? undefined,
    overdueOnly: sp.get("overdue") === "1" || undefined,
    lostReason: sp.get("motivo") ?? undefined,
    lostCategory: sp.get("categoria") ?? undefined,
    createdAt: filtroDeDataFromParams(sp, "criado"),
    movedAt: filtroDeDataFromParams(sp, "mov"),
    manualEvents: filtroDeEventosManuaisFromParam(sp.get("eventos")),
  };
}

export function filtersToParams(f: LeadFilters): string {
  const p = new URLSearchParams();
  if (f.owner && f.owner !== "any") p.set("owner", f.owner);
  if (f.status && f.status !== "all") p.set("status", f.status);
  // `append`, e não `set`: o último venceria, e o filtro de duas etiquetas
  // viraria uma só — a tela mostraria duas escolhidas filtrando por uma.
  for (const marcador of marcadoresDoFiltro(f.tag)) p.append("tag", marcador);
  if (f.tagMode === "ou") p.set("modo", "ou");
  if (f.search?.trim()) p.set("q", f.search.trim());
  if (f.overdueOnly) p.set("overdue", "1");
  if (f.lostReason) p.set("motivo", f.lostReason);
  if (f.lostCategory) p.set("categoria", f.lostCategory);
  filtroDeDataToParams(p, "criado", f.createdAt);
  filtroDeDataToParams(p, "mov", f.movedAt);
  if (f.manualEvents) p.set("eventos", filtroDeEventosManuaisToParam(f.manualEvents));
  return p.toString();
}

/**
 * `contexto` é o que a tela sabe e o lead não: a categoria NÃO é coluna, ela
 * sai do `settings.lost_reasons` do funil (`lib/leads/motivos-de-perda-do-funil.ts`).
 * Sem contexto, filtrar por categoria não acha nada — que é o comportamento
 * honesto: sem configuração não há o que agrupar.
 */
export interface ContextoDosFiltros {
  categoriaDo?: (motivo: string) => string | undefined;
  /** Campos do funil (`settings.fields`): a busca inclui os de texto do negócio. */
  camposDoFunil?: readonly CustomFieldDef[];
  /** Fuso IANA DA ORGANIZAÇÃO: é nele que "hoje" e "este mês" são contados. */
  timezone?: string | null;
  /** "Agora" injetável, para o teste não depender do relógio. */
  agora?: Date;
  /**
   * Eventos manuais por negócio, como o servidor contou (negócio ausente = 0).
   * `undefined` = a contagem ainda não chegou: o filtro de eventos NÃO se aplica,
   * em vez de tratar todo mundo como zero e esvaziar o quadro por um instante.
   */
  eventosManuais?: ReadonlyMap<string, number>;
}

/**
 * O que a busca lê dos campos do funil, um texto por valor: `text`/`textarea`
 * pelo valor e `select`/`multiselect` pelo RÓTULO da opção (é o que a tela
 * mostra). Número, data, arquivo e campo do contato ficam fora.
 */
function textoDosCamposDoFunil(
  customFields: Record<string, unknown> | null | undefined,
  campos: readonly CustomFieldDef[],
): string[] {
  if (!customFields) return [];
  return campos.flatMap((campo) => {
    if (escopoDoCampo(campo) !== "negocio") return [];
    const valor = customFields[campo.key];
    if (campo.type === "text" || campo.type === "textarea") {
      return typeof valor === "string" ? [valor] : [];
    }
    if (campo.type !== "select" && campo.type !== "multiselect") return [];
    const guardados = Array.isArray(valor) ? valor : [valor];
    return guardados.flatMap((g) => campo.options?.find((o) => o.value === g)?.label ?? []);
  });
}

/** Os dígitos de um valor com forma de telefone; "" no resto, para número solto em texto não casar. */
function digitosDeTelefone(valor: string): string {
  const limpo = valor.replace(/[\s()+.-]/g, "");
  return /^\d{8,}$/.test(limpo) ? limpo : "";
}

export function applyFilters(
  leads: Lead[],
  f: LeadFilters,
  contexto?: ContextoDosFiltros,
): Lead[] {
  // O "hoje" de quem olha o funil — NÃO o dia UTC (#2935). `toISOString()`
  // adianta o dia a oeste, e depois das 21h em Brasília "Apenas atrasados"
  // marcava como vencido o negócio que fecha HOJE (`expected_close_date >= today`
  // deixava de excluí-lo). A mesma conta que o resto do produto usa.
  const today = diaDeHojeLocal();
  // Um "agora" por varredura, e não por card.
  const agora = contexto?.agora ?? new Date();
  const search = f.search?.trim().toLowerCase() ?? "";
  // "(11) 99999-8888" tem de achar o "+5511999998888" gravado: busca feita só de
  // dígitos e pontuação de telefone compara por dígitos. Texto com letra não
  // entra aqui, senão "Pedido 2" casaria todo telefone com um 2.
  const buscaDeTelefone = /^[\d\s()+.-]+$/.test(search) ? search.replace(/\D/g, "") : "";
  // Fora do `filter`: a escolha de E/OU é do filtro, não do card, e calculá-la a
  // cada linha pagaria uma normalização por card — a lista do funil é pequena
  // hoje e não precisa de um laço que cresce com ela.
  const marcadores = marcadoresDoFiltro(f.tag);
  // ⚠️ E/OU (#1274). O funil filtra no CLIENTE, então não há `cs`/`ov` para
  // delegar: a semântica é reimplementada aqui, e ela tem de ser a MESMA que a do
  // servidor (`lib/inbox/marcador-da-conversa.ts`).
  //
  // E o detalhe que é fácil errar: no servidor o E é `tags.cs.{a,b}` OU
  // `tags_do_contato.cs.{a,b}` — as DUAS etiquetas NA MESMA CAIXA, e as caixas em
  // disjunção. Portanto o E aqui é `cardTemTodasNaMesmaCaixa`, que pergunta caixa
  // por caixa, e o OU entre caixas é o de fora. Um `every` sobre a união das três
  // caixas (o que `cardTemMarcador` devolve) aceitaria "vip na conversa E
  // orçamento no contato" — que é justamente o caso que a issue registra como
  // decisão de produto pendente, e que o servidor NÃO aceita. Aceitar aqui e não
  // lá faria o mesmo filtro dar resultados diferentes em cada lista.
  const passaMarcador = (lead: Lead): boolean => {
    if (marcadores.length === 0) return true;
    if (f.tagMode === "ou") return marcadores.some((m) => cardTemMarcador(lead, m));
    return cardTemTodasNaMesmaCaixa(lead, marcadores);
  };

  return leads.filter((l) => {
    // "Sem responsável" é sem dono NENHUM — lead de dono agente tem dono.
    if (
      f.owner === "unassigned" &&
      (l.owner_user_id !== null || l.owner_agent_id !== null)
    )
      return false;
    if (f.owner && f.owner !== "any" && f.owner !== "unassigned") {
      const agentId = parseAgentOwnerFilter(f.owner);
      if (agentId) {
        if (l.owner_agent_id !== agentId) return false;
      } else if (l.owner_user_id !== f.owner) {
        return false;
      }
    }
    if (f.status && f.status !== "all" && l.status !== f.status) return false;
    // Motivo/categoria só existem em negócio PERDIDO (issue #1537). Escolher um
    // deles é pedir perdas: sem isso, o filtro combinado com a aba "Ganhos"
    // devolvia lista vazia sem dizer por quê.
    if ((f.lostReason || f.lostCategory) && l.status !== "lost") return false;
    if (f.lostReason && l.lost_reason !== f.lostReason) return false;
    if (f.lostCategory) {
      const motivo = l.lost_reason?.trim() ?? "";
      const categoria = motivo ? contexto?.categoriaDo?.(motivo) : undefined;
      if (categoria !== f.lostCategory) return false;
    }
    // As TRÊS caixas de marcador (negócio, contato e conversa) — ver
    // lib/kanban/marcadores-do-card.ts. Só `l.tags` deixava o marcador escrito
    // no contato ou na conversa sem casar card nenhum. O E/OU mora em
    // `passaMarcador`, lá em cima.
    if (!passaMarcador(l)) return false;
    if (search) {
      const dosCampos = textoDosCamposDoFunil(l.custom_fields, contexto?.camposDoFunil ?? []);
      if (
        !`${l.title} ${l.description ?? ""} ${l.contact_phone ?? ""}`.toLowerCase().includes(search) &&
        !(buscaDeTelefone && (l.contact_phone ?? "").replace(/\D/g, "").includes(buscaDeTelefone)) &&
        !dosCampos.some(
          (valor) =>
            valor.toLowerCase().includes(search) ||
            (buscaDeTelefone && digitosDeTelefone(valor).includes(buscaDeTelefone)),
        )
      )
        return false;
    }
    // O LIMITE DE VALOR SÓ SE COMPARA COM A MOEDA EM QUE FOI ESCRITO (#1531).
    // Um negócio de 5.000,00 € não "passa" nem "reprova" um mínimo de
    // 1.000,00 R$: responder exigiria converter, e converter é o que a issue
    // proíbe. Ele fica FORA do resultado — a lista diz o que é comparável, não
    // um número que não existe em moeda nenhuma. Lead sem moeda declarada é da
    // moeda da organização (regra em `valueCurrency`), e é nela que o limite
    // nasce por padrão.
    if (typeof f.valueCentsMin === "number" || typeof f.valueCentsMax === "number") {
      const moedaDoLimite = f.valueCurrency ?? null;
      const moedaDoLead = l.currency ?? moedaDoLimite;
      if (moedaDoLimite === null || moedaDoLead !== moedaDoLimite) return false;
      const valor = l.value_cents ?? 0;
      if (typeof f.valueCentsMin === "number" && valor < f.valueCentsMin) return false;
      if (typeof f.valueCentsMax === "number" && valor > f.valueCentsMax) return false;
    }
    if (!dentroDoFiltroDeData(l.created_at, f.createdAt, agora, contexto?.timezone)) return false;
    if (!dentroDoFiltroDeData(ultimaMovimentacao(l), f.movedAt, agora, contexto?.timezone)) return false;
    if (f.manualEvents && contexto?.eventosManuais) {
      const total = contexto.eventosManuais.get(l.id) ?? 0;
      if (!atendeEventosManuais(total, f.manualEvents)) return false;
    }
    if (f.overdueOnly) {
      if (l.status !== "open") return false;
      if (!l.expected_close_date || l.expected_close_date >= today) return false;
    }
    return true;
  });
}
