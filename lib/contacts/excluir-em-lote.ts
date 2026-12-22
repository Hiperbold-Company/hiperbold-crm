/**
 * Exclusão de contatos em lote — A MESMA exclusão da lixeira de uma linha
 * (`deleteContactHandler`, `app/api/v1/contacts/_handler.ts`), em blocos.
 *
 * Semântica da lixeira, de propósito (não existe "outra forma de apagar"):
 *  1. contato com vínculo RESTRICT que a exclusão não apaga (`VINCULOS_RESTRICT_NAO_APAGADOS`,
 *     a agenda e o negócio em aberto) NÃO é apagado e volta como "bloqueado", com o histórico
 *     intacto;
 *  2. apaga as mensagens, as conversas e a ficha. Os negócios ENCERRADOS (ganho/perdido,
 *     `crm_leads.contact_id`) ficam, sem contato (`ON DELETE SET NULL`); negócio em aberto barra (item 1);
 *  3. emite `contact.deleted` por contato apagado (quem assina webhook de saída recebe o mesmo
 *     evento da lixeira).
 * É apagamento DEFINITIVO (não anonimiza, não tem lixeira): quem quer preservar histórico
 * anonimiza pela ficha (LGPD).
 *
 * O que o lote tem a mais que a lixeira, e por quê:
 *  - TUDO-OU-NADA POR BLOCO. As três exclusões de um bloco rodam numa função do banco
 *    (`fn_excluir_contatos_em_lote`, migration 0971), numa única transação: se qualquer passo é
 *    recusado, o bloco volta inteiro e nenhum contato fica com o histórico apagado e a ficha de
 *    pé. A lixeira de uma linha faz três comandos soltos; num lote isso deixaria contato meio
 *    apagado.
 *  - Blocos de 20: travas curtas e cada chamada bem abaixo do `statement_timeout` (apagar
 *    mensagens é o passo caro). Falha num bloco PARA o lote: os anteriores ficam apagados (cada
 *    um completo), o do erro e os seguintes não foram tocados.
 *  - Só contato VIVO: anonimizado e lápide de fusão ficam de fora e voltam em `ignorados`.
 *
 * Todo acesso filtra `organization_id`. O cliente é o da sessão: desde a migration 1269 a função
 * é SECURITY DEFINER (a sessão perdeu DELETE em `messages`) e confere por dentro organização da
 * sessão, piso `manager`, MFA, suporte e conversas visíveis.
 *
 * Reenvio é seguro: o que já foi apagado não existe mais e é contado em `inexistentes`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { VINCULOS_RESTRICT_NAO_APAGADOS } from "@/lib/contacts/vinculos-restrict";

/** Contatos por bloco: o teto da função do banco é 100, e 20 mantém cada transação curta. */
export const TAMANHO_DO_BLOCO_DE_EXCLUSAO = 20;
/** Quantos `emit_event` em voo ao mesmo tempo. */
const EVENTOS_EM_PARALELO = 10;

export interface ResultadoDaExclusaoEmLote {
  /** Ids realmente apagados. */
  excluidos: string[];
  /** Contatos que NÃO foram apagados por terem registro vinculado (ex.: compromisso na agenda). */
  bloqueados: string[];
  /** Anonimizados e lápides de fusão: o lote só opera contato vivo. */
  ignorados: number;
  /** Pedidos que já não existiam. */
  inexistentes: number;
  /** O banco recusou um bloco: o que vem depois dele NÃO foi tentado. */
  interrompido: boolean;
  /** Ids do bloco recusado. A função é tudo-ou-nada: NADA deste bloco foi apagado. */
  falhou: string[];
}

export interface OpcoesDaExclusaoEmLote {
  organizationId: string;
  requestId: string;
  /** Metadados do ator que vão no `emit_event` (mesmo formato da lixeira de uma linha). */
  metadataDoAtor: Record<string, unknown>;
}

function blocos<T>(lista: T[], tamanho: number): T[][] {
  const saida: T[][] = [];
  for (let i = 0; i < lista.length; i += tamanho) saida.push(lista.slice(i, i + tamanho));
  return saida;
}

export async function excluirContatosEmLote(
  supabase: SupabaseClient,
  idsPedidos: string[],
  { organizationId, requestId, metadataDoAtor }: OpcoesDaExclusaoEmLote,
): Promise<ResultadoDaExclusaoEmLote> {
  const ids = [...new Set(idsPedidos)];
  const resultado: ResultadoDaExclusaoEmLote = {
    excluidos: [],
    bloqueados: [],
    ignorados: 0,
    inexistentes: 0,
    interrompido: false,
    falhou: [],
  };

  for (const bloco of blocos(ids, TAMANHO_DO_BLOCO_DE_EXCLUSAO)) {
    const { data: existentes, error: erroExistentes } = await supabase
      .from("contacts")
      .select("id, is_anonymized, is_merged_into")
      .eq("organization_id", organizationId)
      .in("id", bloco);
    if (erroExistentes) {
      resultado.interrompido = true;
      resultado.falhou.push(...bloco);
      return resultado;
    }
    const linhas = (existentes ?? []) as Array<{
      id: string;
      is_anonymized: boolean | null;
      is_merged_into: string | null;
    }>;
    resultado.inexistentes += bloco.length - linhas.length;
    const vivos = linhas.filter((c) => !c.is_anonymized && !c.is_merged_into).map((c) => c.id);
    resultado.ignorados += linhas.length - vivos.length;
    if (vivos.length === 0) continue;

    // Vínculos que barram o DELETE da ficha: conferidos ANTES de qualquer exclusão, para
    // CLASSIFICAR o que volta como bloqueado. A função do banco confere os dois de novo por dentro
    // (agenda, negócio em aberto e fichas unidas, migrations 0971, 1019 e 1310) e pula, sem abortar, o contato barrado;
    // o gatilho `trg_contato_com_negocio_aberto_nao_sai` (1019) recusa a ficha em qualquer outro
    // caminho. Falha da checagem não autoriza seguir.
    //
    // Sem teto de linhas: a resposta do PostgREST pode vir cortada pelo `max_rows` (um contato
    // com muitos compromissos ocupa muitas linhas). Por isso a consulta se repete só com os
    // contatos ainda não achados: cada rodada com linha acha pelo menos um contato novo, e só a
    // resposta VAZIA prova que os restantes não têm vínculo. Nenhum tamanho de página entra na
    // conta, então um `max_rows` menor não esconde bloqueio.
    const barrados = new Set<string>();
    for (const vinculo of VINCULOS_RESTRICT_NAO_APAGADOS) {
      const coluna = vinculo.coluna ?? "contact_id";
      let restantes = vivos.filter((id) => !barrados.has(id));
      while (restantes.length > 0) {
        let consulta = supabase
          .from(vinculo.tabela)
          .select(coluna)
          .eq("organization_id", organizationId)
          .in(coluna, restantes);
        if (vinculo.filtro) consulta = consulta.eq(vinculo.filtro.coluna, vinculo.filtro.valor);
        const { data, error } = await consulta;
        if (error) {
          resultado.interrompido = true;
          resultado.falhou.push(...vivos);
          return resultado;
        }
        const achados = new Set(
          ((data ?? []) as unknown as Array<Record<string, string>>)
            .map((linha) => linha[coluna] ?? "")
            .filter((id) => restantes.includes(id)),
        );
        if (achados.size === 0) break;
        for (const id of achados) barrados.add(id);
        restantes = restantes.filter((id) => !achados.has(id));
      }
    }
    const apagaveis = vivos.filter((id) => !barrados.has(id));
    resultado.bloqueados.push(...vivos.filter((id) => barrados.has(id)));
    if (apagaveis.length === 0) continue;

    const { data: apagados, error: erroDoBloco } = await supabase.rpc("fn_excluir_contatos_em_lote", {
      p_organization_id: organizationId,
      p_contact_ids: apagaveis,
    });
    if (erroDoBloco) {
      resultado.interrompido = true;
      resultado.falhou.push(...apagaveis);
      return resultado;
    }

    const idsApagados = (Array.isArray(apagados) ? apagados : []) as string[];
    resultado.excluidos.push(...idsApagados);
    // Sumiu entre a conferência e a função (outra pessoa apagou), ou passou a ter compromisso ou
    // negócio em aberto.
    resultado.inexistentes += apagaveis.length - idsApagados.length;

    for (const lote of blocos(idsApagados, EVENTOS_EM_PARALELO)) {
      await Promise.all(
        lote.map((id) =>
          supabase
            .rpc("emit_event", {
              p_event_type: "contact.deleted",
              p_entity_kind: "contact",
              p_entity_id: id,
              p_payload: {},
              p_metadata: { request_id: requestId, ...metadataDoAtor },
              p_organization_id: organizationId,
            })
            .then(({ error }) => {
              if (error) logger.error("contacts.bulk_delete.emit_event_failed", { mensagem: error.message });
            }),
        ),
      );
    }
  }
  return resultado;
}
