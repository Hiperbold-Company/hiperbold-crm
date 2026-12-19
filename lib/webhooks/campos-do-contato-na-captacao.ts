/**
 * CAMPO DO CONTATO NA CAPTAÇÃO — o valor vai para a PESSOA, não para o negócio.
 *
 * O funil declara cada campo com um escopo (#2791; desde a 1015, a `entidade` da definição da
 * organização): `negocio` (o padrão) ou `contato`. A ficha do contato e o card do negócio já liam o
 * campo de contato em `contacts.custom_fields`, mas a captação (`POST /api/v1/webhooks/in/[token]`)
 * gravava TUDO o que encaixava em `crm_leads.custom_fields`. Caso real (CBEXS, 18/12/2026): o "Cargo"
 * do formulário do site e do Meta Ads ficava no negócio, e a exportação de CONTATOS saía com o cargo
 * vazio. Decisão do dono do produto: cargo é dado da pessoa; dois campos é erro.
 *
 * Duas funções puras e uma escrita:
 *   - `separarCamposPorEscopo` parte o resultado do encaixe: chave declarada com `escopo: "contato"`
 *     vai para o contato; todo o resto (inclusive chave sem campo declarado) fica no negócio;
 *   - `camposDoContatoParaGravar` decide o que entra:
 *       * valor vazio nunca entra (não apaga o que a ficha tem);
 *       * chave vazia na ficha é PREENCHIDA; valor diferente só SOBRESCREVE com `podeSobrescrever`;
 *   - quem pode escrever: o contato que NASCEU neste envio, ou qualquer contato quando a fonte tem
 *     origem provada (HMAC). Contato que já existia + fonte sem assinatura: a ficha não é tocada, nem
 *     para preencher vazio — quem conhece a URL pública da fonte e o telefone de alguém escreveria na
 *     ficha dessa pessoa (a régua do consentimento, do CPF e do recadastro);
 *   - o que não chega à ficha (sem permissão, contato pessoal/anonimizado/fundido, sobrescrita
 *     recusada, erro) FICA NO NEGÓCIO, como antes (`camposQueFicamNoNegocio`): nunca se perde;
 *   - `gravarCamposDoContatoDaCaptacao` lê a ficha (filtrada pela organização da FONTE), recusa
 *     contato pessoal, anonimizado ou fundido, e grava pelo merge atômico `fn_contato_anotar_campos`
 *     (migration 1024): a conta `custom_fields || novos` acontece dentro do banco, então uma edição
 *     humana simultânea de OUTRA chave não some.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

/** O mínimo que a separação precisa de um campo do funil. */
export interface CampoComEscopo {
  key: string;
  escopo?: "negocio" | "contato" | null;
}

export interface CamposSeparados {
  doNegocio: Record<string, unknown>;
  doContato: Record<string, unknown>;
}

/** Chave declarada como campo do CONTATO vai para o contato; o resto fica no negócio. Não muta a entrada. */
export function separarCamposPorEscopo(
  campos: Record<string, unknown>,
  funil: readonly CampoComEscopo[],
): CamposSeparados {
  const chavesDoContato = new Set(funil.filter((c) => c.escopo === "contato").map((c) => c.key));
  const doNegocio: Record<string, unknown> = {};
  const doContato: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(campos)) {
    if (chavesDoContato.has(chave)) doContato[chave] = valor;
    else doNegocio[chave] = valor;
  }
  return { doNegocio, doContato };
}

function vazio(valor: unknown): boolean {
  if (valor === null || valor === undefined) return true;
  if (typeof valor === "string") return valor.trim() === "";
  if (Array.isArray(valor)) return valor.length === 0;
  return false;
}

function iguais(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** O que do envio entra na ficha do contato (ver a régua no cabeçalho). */
export function camposDoContatoParaGravar(
  atuais: Record<string, unknown> | null | undefined,
  recebidos: Record<string, unknown>,
  opcoes: { podeSobrescrever: boolean },
): Record<string, unknown> {
  const saida: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(recebidos)) {
    if (vazio(valor)) continue;
    const atual = atuais?.[chave];
    if (!vazio(atual) && (iguais(atual, valor) || !opcoes.podeSobrescrever)) continue;
    saida[chave] = valor;
  }
  return saida;
}

/**
 * O que do envio NÃO chega à ficha e por isso FICA NO NEGÓCIO, como era antes desta regra: valor
 * não vazio que não foi gravado e que a ficha não tem igual (sobrescrita recusada). Vazio não entra —
 * não há dado a perder.
 */
export function camposQueFicamNoNegocio(
  atuais: Record<string, unknown> | null | undefined,
  recebidos: Record<string, unknown>,
  gravados: Record<string, unknown>,
): Record<string, unknown> {
  const saida: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(recebidos)) {
    if (vazio(valor) || chave in gravados || iguais(atuais?.[chave], valor)) continue;
    saida[chave] = valor;
  }
  return saida;
}

function naoVazios(campos: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(campos).filter(([, v]) => !vazio(v)));
}

export interface ResultadoDaGravacaoNoContato {
  /** Chaves gravadas na ficha do contato. */
  gravadas: string[];
  /** O que não chegou à ficha e o negócio guarda (ver `camposQueFicamNoNegocio`). */
  ficamNoNegocio: Record<string, unknown>;
}

/**
 * Grava no contato os campos de escopo contato que este envio trouxe.
 *
 * `permitido = false` (contato que JÁ EXISTIA e fonte sem assinatura): não toca na ficha — nem para
 * preencher vazio. Quem conhece a URL pública da fonte e o telefone de alguém escreveria na ficha
 * dessa pessoa; é a régua do consentimento, do CPF e do recadastro. Tudo fica no negócio.
 *
 * Falha ABERTA: contato pessoal, anonimizado, fundido ou não achado, erro de leitura ou de escrita —
 * nada é gravado, vai para o log quando é erro, e o valor fica no negócio. A captação segue.
 */
export async function gravarCamposDoContatoDaCaptacao(
  admin: SupabaseClient,
  alvo: {
    organizationId: string;
    contactId: string;
    campos: Record<string, unknown>;
    permitido: boolean;
    podeSobrescrever: boolean;
    webhookSourceId: string;
  },
): Promise<ResultadoDaGravacaoNoContato> {
  const nada: ResultadoDaGravacaoNoContato = { gravadas: [], ficamNoNegocio: naoVazios(alvo.campos) };
  if (Object.keys(alvo.campos).length === 0 || !alvo.permitido) return nada;
  const { data: contato, error: erroDeLeitura } = await admin
    .from("contacts")
    .select("id, custom_fields, is_personal, is_anonymized, is_merged_into")
    .eq("organization_id", alvo.organizationId)
    .eq("id", alvo.contactId)
    .maybeSingle();
  if (erroDeLeitura || !contato) {
    if (erroDeLeitura) {
      logger.error("[webhooks.inbound] não li o contato para gravar os campos de contato", {
        webhookSourceId: alvo.webhookSourceId,
        organizationId: alvo.organizationId,
        contactId: alvo.contactId,
        errorCode: erroDeLeitura.code,
      });
    }
    return nada;
  }
  const ficha = contato as {
    custom_fields?: Record<string, unknown> | null;
    is_personal?: boolean | null;
    is_anonymized?: boolean | null;
    is_merged_into?: string | null;
  };
  // Pessoal está fora da operação; anonimizado é titular de LGPD; fundido não é mais a ficha viva.
  if (ficha.is_personal === true || ficha.is_anonymized === true || ficha.is_merged_into) return nada;

  const novos = camposDoContatoParaGravar(ficha.custom_fields, alvo.campos, {
    podeSobrescrever: alvo.podeSobrescrever,
  });
  const chaves = Object.keys(novos);
  if (chaves.length === 0) {
    return { gravadas: [], ficamNoNegocio: camposQueFicamNoNegocio(ficha.custom_fields, alvo.campos, {}) };
  }

  const { error: erroDeEscrita } = await admin.rpc("fn_contato_anotar_campos", {
    p_org: alvo.organizationId,
    p_contato: alvo.contactId,
    p_campos: novos,
  });
  if (erroDeEscrita) {
    logger.error("[webhooks.inbound] campos de contato do envio não foram gravados", {
      webhookSourceId: alvo.webhookSourceId,
      organizationId: alvo.organizationId,
      contactId: alvo.contactId,
      errorMessage: erroDeEscrita.message,
    });
    return nada;
  }
  return { gravadas: chaves, ficamNoNegocio: camposQueFicamNoNegocio(ficha.custom_fields, alvo.campos, novos) };
}
