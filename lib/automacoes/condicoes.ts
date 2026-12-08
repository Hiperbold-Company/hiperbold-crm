/**
 * As regras novas do bloco Condição nas automações (campo padrão ou
 * personalizado, tag, etapa, negócio aberto no funil, negócio existe, situação
 * do negócio). Puro: recebe os fatos carregados pelo motor.
 *
 * Mesma regra das legadas (`evaluateCheck`, node-handlers): **o desconhecido
 * nunca satisfaz uma negação.** Campo sem valor não é "diferente de X", e
 * contato sem negócio não está "fora da etapa Y" — está fora do alcance da
 * pergunta, e a regra responde `false`.
 */
import { janelaDaEspera, primeiroInstanteNoHorario, type HorarioDaEspera } from "@/lib/followup/espera-no-horario";
import type { NovaConditionCheck } from "@/lib/followup/graph-schema";
import { normalizarTag } from "@/lib/contacts/tag-normalizada";
import { etiquetasEfetivas } from "@/lib/contacts/etiquetas-efetivas";
import { chaveDoMotivoDePerda, motivoDoNegocioPerdido } from "@/lib/leads/motivo-da-perda";

import { chaveDoAnuncioNoCaminho } from "./anuncio-do-contato";
import type { FatosDaAutomacao } from "./fatos";
import type { FieldRef } from "./schemas";

function lerCaminho(raiz: unknown, caminho: string): unknown {
  let atual: unknown = raiz;
  for (const parte of caminho.split(/\.|\[(\d+)\]/).filter((p) => p !== undefined && p !== "")) {
    if (atual === null || atual === undefined) return undefined;
    if (typeof atual !== "object") return undefined;
    atual = (atual as Record<string, unknown>)[parte];
  }
  return atual;
}

/** O valor atual do campo que `ref` aponta, ou `undefined` quando não há de onde ler. */
export function lerCampo(ref: FieldRef, fatos: FatosDaAutomacao): unknown {
  switch (ref.scope) {
    case "contact":
      return fatos.contato ? fatos.contato[ref.key] : undefined;
    case "contact_custom":
      return fatos.contato?.custom_fields[ref.key];
    case "lead":
      return fatos.negocio ? fatos.negocio[ref.key] : undefined;
    case "lead_custom":
      return fatos.negocio?.custom_fields[ref.key];
    case "var": {
      // `contact.anuncio.*`: o anúncio do contato, não uma variável da execução.
      const doAnuncio = chaveDoAnuncioNoCaminho(ref.path);
      if (doAnuncio) return fatos.contato?.anuncio?.[doAnuncio] ?? "";
      return lerCaminho(fatos.vars, ref.path);
    }
  }
}

function vazio(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === "string") return v.trim().length === 0;
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

function comoNumero(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.trim().replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function normal(v: unknown): string {
  return String(v).trim().toLocaleLowerCase("pt-BR");
}

/** Compara um valor (escalar ou lista) com o operador. Texto sem distinguir maiúsculas. */
export function comparaCampo(
  atual: unknown,
  op: Extract<NovaConditionCheck, { kind: "field" }>["op"],
  esperado: string | number | undefined,
): boolean {
  if (op === "has_value") return !vazio(atual);
  if (op === "empty") return vazio(atual);
  if (vazio(atual) || esperado === undefined) return false; // desconhecido nunca satisfaz

  if (Array.isArray(atual)) {
    const lista = atual.map(normal);
    const alvo = normal(esperado);
    if (op === "eq" || op === "contains") return lista.includes(alvo);
    if (op === "neq" || op === "not_contains") return !lista.includes(alvo);
    if (op === "starts_with") return lista.some((v) => v.startsWith(alvo));
    return false;
  }

  if (op === "gt" || op === "gte" || op === "lt" || op === "lte") {
    const a = comoNumero(atual);
    const b = comoNumero(esperado);
    if (a !== null && b !== null) {
      return op === "gt" ? a > b : op === "gte" ? a >= b : op === "lt" ? a < b : a <= b;
    }
    // Data ISO (AAAA-MM-DD…) compara como texto na mesma ordem do tempo.
    const sa = String(atual);
    const sb = String(esperado);
    if (/^\d{4}-\d{2}-\d{2}/.test(sa) && /^\d{4}-\d{2}-\d{2}/.test(sb)) {
      return op === "gt" ? sa > sb : op === "gte" ? sa >= sb : op === "lt" ? sa < sb : sa <= sb;
    }
    return false;
  }

  const a = normal(atual);
  const b = normal(esperado);
  switch (op) {
    case "eq":
      return a === b;
    case "neq":
      return a !== b;
    case "contains":
      return a.includes(b);
    case "not_contains":
      return !a.includes(b);
    case "starts_with":
      return a.startsWith(b);
  }
}

/**
 * "Está no horário?" (lote 6): `agora` está dentro dos dias e horas, no fuso da
 * organização? A conta é a do horário da espera (`janelaDaEspera`, que delega a
 * `lerJanelaDeAtendimento` + `msAteAJanelaAbrir`): três leitores de "aberto
 * agora?" concordam por construção.
 *
 * Horário torto (fim antes do início, nenhum dia) responde `false`: o publish o
 * recusa, e aqui não há "aberto" a afirmar. Diferente da espera, que falha
 * ABERTA (termina na duração), a condição não tem lado neutro — e "Não" é o
 * ramo que não presume que alguém está atendendo.
 */
export function estaNoHorario(
  horario: HorarioDaEspera,
  agora: Date,
  fuso: string | null | undefined,
): boolean {
  const janela = janelaDaEspera(horario, fuso);
  if (janela === null) return false;
  return primeiroInstanteNoHorario(agora, janela).getTime() === agora.getTime();
}

/** O relógio que as regras de tempo leem: agora e o fuso da organização. */
export interface RelogioDaRegra {
  agora: Date;
  fuso: string | null | undefined;
}

/** Avalia UMA regra nova contra os fatos. Sem fatos (motor de follow-up), nenhuma regra nova passa. */
export function avaliarRegraNova(
  check: NovaConditionCheck,
  fatos: FatosDaAutomacao | undefined,
  relogio?: RelogioDaRegra,
): boolean {
  if (check.kind === "business_hours") {
    if (!relogio) return false;
    return estaNoHorario(check, relogio.agora, relogio.fuso);
  }
  if (!fatos) return false;
  switch (check.kind) {
    case "field":
      return comparaCampo(lerCampo(check.field, fatos), check.op, check.value);
    case "tag": {
      const dono = check.target === "lead" ? fatos.negocio : fatos.contato;
      if (!dono) return false;
      // No negócio, as etiquetas EFETIVAS: as do contato somadas às do negócio
      // (migration 1180, parte 1 da unificação no contato). Só aqui, na leitura:
      // `fatos.negocio.tags` segue a coluna crua, porque o bloco de etiqueta
      // (`efeitos`) grava a partir dela.
      const etiquetas =
        check.target === "lead" ? etiquetasEfetivas(fatos.contato?.tags ?? null, dono.tags) : dono.tags;
      // A régua da etiqueta (`normalizarTag`: aparar, minúsculas, cortar em 40)
      // nos DOIS lados: a lista efetiva do negócio já vem cortada em 40, e uma
      // etiqueta configurada mais longa tem de casar com ela.
      const tem = new Set(etiquetas.map((t) => normalizarTag(String(t))));
      const pedidas = check.tags.map((t) => normalizarTag(String(t)));
      if (check.op === "has_any") return pedidas.some((t) => tem.has(t));
      if (check.op === "has_all") return pedidas.every((t) => tem.has(t));
      return pedidas.every((t) => !tem.has(t));
    }
    case "stage": {
      if (!fatos.negocio) return false;
      const dentro = check.stage_ids.includes(fatos.negocio.stage_id);
      return check.op === "in" ? dentro : !dentro;
    }
    case "open_deal_in_pipeline":
      return fatos.negocios.some((n) => n.pipeline_id === check.pipeline_id && n.status === "open");
    case "deal_exists":
      return fatos.negocios.length > 0;
    case "deal_status":
      return fatos.negocio?.status === check.status;
    case "lost_reason": {
      // O negócio DA EXECUÇÃO (ou o aberto mais recente): só o perdido tem motivo, e o desconhecido
      // nunca satisfaz — nem «é», nem «não é».
      const motivo = chaveDoMotivoDePerda(motivoDoNegocioPerdido(fatos.negocio));
      const alvo = chaveDoMotivoDePerda(check.value);
      if (motivo === null || alvo === null) return false;
      return check.op === "eq" ? motivo === alvo : motivo !== alvo;
    }
    case "window_open":
      // Sem a leitura da janela (montador de fatos que não a carrega), "não":
      // dizer "aberta" mandaria texto livre para uma janela que ninguém mediu.
      return fatos.janela === "aberta";
    case "carteira": {
      // O desconhecido nunca satisfaz: sem contato, ou com a carteira não lida
      // (montador de fatos que não a carrega), nem "tem" nem "sem".
      const dono = fatos.contato?.carteira_user_id;
      if (dono === undefined) return false;
      return check.op === "tem" ? dono !== null && dono !== "" : dono === null || dono === "";
    }
  }
}
