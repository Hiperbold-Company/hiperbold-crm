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
 *   - `camposDoContatoParaGravar` decide o que entra, com a régua de contato que já existia na rota:
 *       * valor vazio nunca entra (não apaga o que a ficha tem);
 *       * chave vazia na ficha é PREENCHIDA (como `completarDoEnvio` faz com telefone e e-mail);
 *       * valor diferente do que a ficha já tem só SOBRESCREVE quando `podeSobrescrever` — contato
 *         que nasceu neste envio, ou fonte com origem provada (HMAC). Sem assinatura, quem conhece a
 *         URL pública da fonte e o telefone de alguém trocaria um dado da ficha dessa pessoa: a mesma
 *         razão que já protege consentimento, CPF e os campos do recadastro;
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
 * Grava no contato os campos de escopo contato que este envio trouxe. Devolve as chaves gravadas.
 * Falha ABERTA: erro de leitura ou de escrita vai para o log e a captação segue.
 */
export async function gravarCamposDoContatoDaCaptacao(
  admin: SupabaseClient,
  alvo: {
    organizationId: string;
    contactId: string;
    campos: Record<string, unknown>;
    podeSobrescrever: boolean;
    webhookSourceId: string;
  },
): Promise<string[]> {
  if (Object.keys(alvo.campos).length === 0) return [];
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
    return [];
  }
  const ficha = contato as {
    custom_fields?: Record<string, unknown> | null;
    is_personal?: boolean | null;
    is_anonymized?: boolean | null;
    is_merged_into?: string | null;
  };
  // Pessoal está fora da operação; anonimizado é titular de LGPD; fundido não é mais a ficha viva.
  if (ficha.is_personal === true || ficha.is_anonymized === true || ficha.is_merged_into) return [];

  const novos = camposDoContatoParaGravar(ficha.custom_fields, alvo.campos, {
    podeSobrescrever: alvo.podeSobrescrever,
  });
  const chaves = Object.keys(novos);
  if (chaves.length === 0) return [];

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
    return [];
  }
  return chaves;
}
