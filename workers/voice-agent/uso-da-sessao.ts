/**
 * O USO DE UMA LIGAÇÃO NA OPENAI REALTIME — medido, somado e virado UMA linha
 * de `llm_calls` no fim da chamada. Puro: sem rede, sem banco, sem relógio.
 *
 * ═══ POR QUE ═══
 *
 * A sessão de voz é o gasto mais caro por minuto do produto e não deixava linha
 * nenhuma: a tela de Uso de IA mostrava zero para quem atende por telefone.
 *
 * ═══ O QUE É MEDIDO DE VERDADE ═══
 *
 * Cada `response.done` da Realtime API traz `response.usage` com os tokens
 * daquela resposta (entrada e saída, cada um com o detalhe texto/áudio/cache).
 * Esta soma é o uso REAL da sessão, vindo do provedor — nada estimado. A
 * duração da ligação vai em `latency_ms`, que é o "quanto tempo durou" desta
 * chamada (não é latência de resposta).
 *
 * ═══ O PREÇO (auditoria de 09/12/2026, P1) ═══
 *
 * Token de ÁUDIO tem tarifa própria, muito acima da de texto, e por isso o custo da sessão sai de
 * `TARIFAS_REALTIME` abaixo — a tabela Standard oficial da OpenAI ("Realtime & Audio" em
 * developers.openai.com/api/docs/pricing, conferida em 09/12/2026), nunca da tabela de texto.
 * Antes a linha saía com `cost_cents` nulo, e na chave da instalação a carteira debitava só os
 * tokens ponderados: a ligação, o gasto mais caro por minuto, ficava fora da regra "3 milhões de
 * tokens nunca custam mais que US$ 3" (`lib/billing/tokens/franquia.ts`).
 *
 * Cache: a OpenAI diz quanto da entrada veio do cache por modalidade
 * (`input_token_details.cached_tokens_details`); só essa parte ganha a tarifa de cache. Sem o
 * detalhe, a entrada inteira vai pelo preço cheio (erra para cima, nunca para baixo). Entrada que
 * não é áudio nem texto (imagem) vai pela tarifa de imagem; saída sem modalidade, pela de áudio.
 *
 * Modelo fora da tabela: `cost_cents` continua NULO (preço desconhecido não vira número com cara
 * de medido) e o custo pela tarifa MAIS CARA da tabela vai para `custo_estimado_cents`, que só a
 * carteira lê, e só quando o real falta — a mesma régua de `custo-conservador.ts` no texto.
 */
import type { ChamadaDeIa } from "@/lib/ai/usage/registrar-chamada";

/**
 * O `purpose` da sessão de voz em `llm_calls`.
 *
 * ⚠️ PENDENTE: ainda não é ponto de `lib/ai/pontos/registro.ts` — a tela de
 * Execuções o mostra cru até o ponto existir lá (com `registraEm: "llm_calls"`).
 */
//
// Hiperbold: o MESMO valor de `PURPOSE_VOZ` (`lib/ai/voz/limites-da-voz.ts`),
// que é por onde a carteira e o orçamento da voz leem `llm_calls` (D-117) e o
// que as linhas já gravadas em produção levam. Literal, e não import, para este
// módulo continuar puro; `./uso-da-sessao.test.ts` cobra o par.
export const PURPOSE_DA_VOZ = "voz_em_tempo_real";

export interface UsoDaSessao {
  /** Quantos `response.done` trouxeram uso. */
  respostas: number;
  entrada: number;
  saida: number;
  entradaAudio: number;
  entradaTexto: number;
  entradaCache: number;
  /** Da entrada em cache, quanto era áudio (`cached_tokens_details.audio_tokens`). */
  entradaCacheAudio: number;
  /** Da entrada em cache, quanto era texto (`cached_tokens_details.text_tokens`). */
  entradaCacheTexto: number;
  saidaAudio: number;
  saidaTexto: number;
}

export function usoVazio(): UsoDaSessao {
  return {
    respostas: 0,
    entrada: 0,
    saida: 0,
    entradaAudio: 0,
    entradaTexto: 0,
    entradaCache: 0,
    entradaCacheAudio: 0,
    entradaCacheTexto: 0,
    saidaAudio: 0,
    saidaTexto: 0,
  };
}

/** USD por MILHÃO de tokens, por modalidade. */
interface TarifaRealtime {
  audio: { entrada: number; cache: number; saida: number };
  texto: { entrada: number; cache: number; saida: number };
  imagem: { entrada: number };
}

/**
 * Tabela Standard "Realtime & Audio" de developers.openai.com/api/docs/pricing, conferida em
 * 09/12/2026. Id EXATO (o sufixo de data do snapshot é tolerado), como em `pricing.ts`.
 */
export const TARIFAS_REALTIME: Readonly<Record<string, TarifaRealtime>> = {
  "gpt-realtime": { audio: { entrada: 32, cache: 0.4, saida: 64 }, texto: { entrada: 4, cache: 0.4, saida: 16 }, imagem: { entrada: 5 } },
  "gpt-realtime-1.5": { audio: { entrada: 32, cache: 0.4, saida: 64 }, texto: { entrada: 4, cache: 0.4, saida: 16 }, imagem: { entrada: 5 } },
  "gpt-realtime-2": { audio: { entrada: 32, cache: 0.4, saida: 64 }, texto: { entrada: 4, cache: 0.4, saida: 24 }, imagem: { entrada: 5 } },
  "gpt-realtime-2.1": { audio: { entrada: 32, cache: 0.4, saida: 64 }, texto: { entrada: 4, cache: 0.4, saida: 24 }, imagem: { entrada: 5 } },
  "gpt-realtime-mini": { audio: { entrada: 10, cache: 0.3, saida: 20 }, texto: { entrada: 0.6, cache: 0.06, saida: 2.4 }, imagem: { entrada: 0.8 } },
  "gpt-realtime-2.1-mini": { audio: { entrada: 10, cache: 0.3, saida: 20 }, texto: { entrada: 0.6, cache: 0.06, saida: 2.4 }, imagem: { entrada: 0.8 } },
};

/** A tarifa mais cara da tabela, componente a componente: o preço de um modelo realtime desconhecido. */
function tarifaMaisCara(): TarifaRealtime {
  const ts = Object.values(TARIFAS_REALTIME);
  const max = (f: (t: TarifaRealtime) => number) => Math.max(...ts.map(f));
  return {
    audio: { entrada: max((t) => t.audio.entrada), cache: max((t) => t.audio.cache), saida: max((t) => t.audio.saida) },
    texto: { entrada: max((t) => t.texto.entrada), cache: max((t) => t.texto.cache), saida: max((t) => t.texto.saida) },
    imagem: { entrada: max((t) => t.imagem.entrada) },
  };
}

function tarifaDoModelo(modelo: string): TarifaRealtime | undefined {
  const id = modelo.trim().toLowerCase();
  return TARIFAS_REALTIME[id] ?? TARIFAS_REALTIME[id.replace(/-\d{4}-\d{2}-\d{2}$/, "")];
}

function centavosPela(t: TarifaRealtime, uso: UsoDaSessao): number {
  const cacheAudio = Math.min(uso.entradaCacheAudio, uso.entradaAudio);
  const cacheTexto = Math.min(uso.entradaCacheTexto, uso.entradaTexto);
  const outrasEntradas = Math.max(0, uso.entrada - uso.entradaAudio - uso.entradaTexto);
  const outrasSaidas = Math.max(0, uso.saida - uso.saidaAudio - uso.saidaTexto);
  const usd =
    ((uso.entradaAudio - cacheAudio) * t.audio.entrada +
      cacheAudio * t.audio.cache +
      (uso.entradaTexto - cacheTexto) * t.texto.entrada +
      cacheTexto * t.texto.cache +
      outrasEntradas * t.imagem.entrada +
      uso.saidaAudio * t.audio.saida +
      uso.saidaTexto * t.texto.saida +
      outrasSaidas * t.audio.saida) /
    1_000_000;
  return usd * 100;
}

/**
 * O custo da sessão, em centavos de dólar. `real` quando o modelo está na tabela; senão `real`
 * nulo e `estimado` pela tarifa mais cara da tabela.
 */
export function custoDaSessao(modelo: string, uso: UsoDaSessao): { real: number | null; estimado: number | null } {
  const t = tarifaDoModelo(modelo);
  if (t !== undefined) return { real: centavosPela(t, uso), estimado: null };
  return { real: null, estimado: centavosPela(tarifaMaisCara(), uso) };
}

/** Número finito e não negativo, ou 0 — o evento vem de fora e não é validado. */
function n(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * Soma o `response.usage` de um `response.done` ao acumulado. Evento sem uso
 * (resposta cancelada antes de gerar, ou formato que mudou) não conta como
 * resposta medida — devolve o acumulado como estava.
 */
export function somarUsoDaResposta(acumulado: UsoDaSessao, usage: unknown): UsoDaSessao {
  if (usage === null || typeof usage !== "object") return acumulado;
  const u = usage as {
    input_tokens?: unknown;
    output_tokens?: unknown;
    input_token_details?: {
      audio_tokens?: unknown;
      text_tokens?: unknown;
      cached_tokens?: unknown;
      cached_tokens_details?: { audio_tokens?: unknown; text_tokens?: unknown };
    };
    output_token_details?: { audio_tokens?: unknown; text_tokens?: unknown };
  };
  return {
    respostas: acumulado.respostas + 1,
    entrada: acumulado.entrada + n(u.input_tokens),
    saida: acumulado.saida + n(u.output_tokens),
    entradaAudio: acumulado.entradaAudio + n(u.input_token_details?.audio_tokens),
    entradaTexto: acumulado.entradaTexto + n(u.input_token_details?.text_tokens),
    entradaCache: acumulado.entradaCache + n(u.input_token_details?.cached_tokens),
    entradaCacheAudio: acumulado.entradaCacheAudio + n(u.input_token_details?.cached_tokens_details?.audio_tokens),
    entradaCacheTexto: acumulado.entradaCacheTexto + n(u.input_token_details?.cached_tokens_details?.text_tokens),
    saidaAudio: acumulado.saidaAudio + n(u.output_token_details?.audio_tokens),
    saidaTexto: acumulado.saidaTexto + n(u.output_token_details?.text_tokens),
  };
}

/**
 * A linha da ligação. `erro` só quando a sessão nem abriu (handshake recusado
 * pela OpenAI — chave errada, sem saldo, modelo inexistente): é a falha que a
 * tela de Execuções precisa mostrar. Ligação que abriu e terminou é `ok`, com o
 * uso que houve.
 */
export function linhaDaLigacao(entrada: {
  organizationId: string;
  agentId: string | null;
  contactId: string | null;
  modelo: string;
  uso: UsoDaSessao;
  duracaoMs: number;
  erro: { message: string; status?: number } | null;
  /** 0906/D-117: de quem é a chave que pagou a ligação. Ausente = coluna fica nula. */
  origemDaChave?: "chave_da_instalacao" | "credencial_da_organizacao";
}): ChamadaDeIa {
  const custo = custoDaSessao(entrada.modelo, entrada.uso);
  return {
    organization_id: entrada.organizationId,
    agent_id: entrada.agentId,
    contact_id: entrada.contactId,
    purpose: PURPOSE_DA_VOZ,
    provider: "openai",
    model: entrada.modelo,
    input_tokens: entrada.uso.entrada,
    output_tokens: entrada.uso.saida,
    // Ver o cabeçalho: tarifa oficial de realtime; modelo fora da tabela → nulo + estimado.
    cost_cents: custo.real,
    ...(custo.estimado !== null ? { custo_estimado_cents: custo.estimado } : {}),
    latency_ms: entrada.duracaoMs,
    erro: entrada.erro,
    ...(entrada.origemDaChave !== undefined ? { origem_da_chave: entrada.origemDaChave } : {}),
  };
}
