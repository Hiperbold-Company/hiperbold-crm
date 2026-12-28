/**
 * O NOME DO QUE AS VERSÕES DA TELA CITAM, inclusive o que saiu das listas vivas.
 *
 * A página lê funis, acervo, números e chaves VIVOS. O arquivado que uma versão
 * cita volta por aqui, por dois motivos:
 *  - o EDITOR precisa da caixinha do arquivado MARCADO na versão aberta (`base`),
 *    senão salvar recusa e não há onde desmarcar;
 *  - a CAIXA DE PUBLICAR nomeia o que entrou e o que saiu, e desmarcar o
 *    arquivado é justamente o que o editor pede.
 *
 * Toda leitura filtra a empresa: o id dentro da versão é só texto, e o nome de um
 * item de outra empresa nunca pode aparecer aqui. Nada disto pode derrubar a
 * página: leitura que falha vira `leituraFalhou`, e a caixa mostra o id.
 *
 * Só vai ao banco quando FALTA algum id.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { nomeDoCanal } from "@/lib/channels/estado";
import { logger } from "@/lib/logger";
import type { ConteudoDaVersao } from "@/lib/ai/agents/campos-da-versao";
import type { ItensNomeados } from "@/lib/ai/agents/nomes-da-versao";
import type { FunilDaResposta } from "@/hooks/pipelines/usePipelines";

import type { MaterialDoAcervo } from "./_components/BasesDoAgente";

interface Vivos {
  funis: ReadonlyArray<{ id: string; name: string }>;
  materiais: ReadonlyArray<{ id: string; name: string }>;
  canais: ReadonlyArray<{ id: string; display_name: string }>;
  credenciais: ReadonlyArray<{ id: string; label: string }>;
}

export interface ItensCitados {
  /** Fora da lista viva e marcados na versão que o editor abre. */
  funisArquivadosMarcados: FunilDaResposta[];
  materiaisArquivadosMarcados: MaterialDoAcervo[];
  itens: ItensNomeados;
}

type Lista = (versao: ConteudoDaVersao) => unknown[];

const ids = (valor: unknown): unknown[] => (Array.isArray(valor) ? valor : []);
const filtros = (v: ConteudoDaVersao) =>
  ((v.trigger_config as { filters?: Record<string, unknown> } | null)?.filters ?? {}) as Record<string, unknown>;

const DOS_FUNIS: Lista = (v) => [
  ...ids(v.pipeline_ids),
  ...ids(filtros(v).include_pipeline_ids),
  ...ids(filtros(v).exclude_pipeline_ids),
];
const DOS_MATERIAIS: Lista = (v) => ids(v.knowledge_source_ids);
const DOS_FLUXOS: Lista = (v) => ids((v.followup as { flow_pointer_ids?: unknown } | null)?.flow_pointer_ids);
const DO_CANAL: Lista = (v) => [v.channel_session_id];

export async function itensCitadosPelasVersoes(
  supabase: SupabaseClient,
  organizationId: string,
  /** A versão que o editor abre. */
  base: ConteudoDaVersao | null,
  /** As versões que a caixa de publicar compara. */
  comparadas: ReadonlyArray<ConteudoDaVersao | null>,
  vivos: Vivos,
): Promise<ItensCitados> {
  const versoes = [base, ...comparadas].filter((v): v is ConteudoDaVersao => v !== null);
  const falhas: string[] = [];

  async function buscar<T>(
    tabela: string,
    colunas: string,
    lista: Lista,
    jaTem: ReadonlyArray<{ id: string }>,
  ): Promise<T[]> {
    const conhecidos = new Set(jaTem.map((i) => i.id));
    const faltam = [...new Set(versoes.flatMap(lista))].filter(
      (id): id is string => typeof id === "string" && !conhecidos.has(id),
    );
    if (faltam.length === 0) return [];
    try {
      const { data, error } = await supabase
        .from(tabela)
        .select(colunas)
        .eq("organization_id", organizationId)
        .in("id", faltam);
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as T[];
    } catch (err) {
      falhas.push(`${tabela}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  const [funis, materiais, fluxos, canais] = await Promise.all([
    buscar<FunilDaResposta>(
      "crm_pipelines",
      "id, name, slug, description, position, is_default",
      DOS_FUNIS,
      vivos.funis,
    ),
    buscar<MaterialDoAcervo>(
      "ai_knowledge_sources",
      "id, name, source_type, chunks_count, last_index_status, is_active",
      DOS_MATERIAIS,
      vivos.materiais,
    ),
    buscar<{ id: string; name: string }>("followup_flow_pointers", "id, name", DOS_FLUXOS, []),
    buscar<{ id: string; display_name: string | null; phone_number: string | null }>(
      "channel_sessions",
      "id, display_name, phone_number",
      DO_CANAL,
      vivos.canais,
    ),
  ]);

  if (falhas.length > 0) {
    logger.warn("[ai/agents] não li o nome de itens citados pelas versões; a caixa de publicar mostra o id", {
      organization_id: organizationId,
      falhas,
    });
  }

  const nomes: ItensNomeados["nomes"] = {};
  const nomear = (id: string, nome: string, arquivado = false) => {
    nomes[id] = arquivado ? { nome, arquivado } : { nome };
  };
  for (const f of vivos.funis) nomear(f.id, f.name);
  for (const m of vivos.materiais) nomear(m.id, m.name);
  for (const c of vivos.canais) nomear(c.id, c.display_name);
  for (const c of vivos.credenciais) nomear(c.id, c.label);
  for (const f of funis) nomear(f.id, f.name, true);
  for (const m of materiais) nomear(m.id, m.name, true);
  for (const f of fluxos) nomear(f.id, f.name);
  for (const c of canais) nomear(c.id, nomeDoCanal(c), true);

  const marcados = new Set(base ? [...ids(base.pipeline_ids), ...ids(base.knowledge_source_ids)] : []);
  return {
    funisArquivadosMarcados: funis.filter((f) => marcados.has(f.id)),
    materiaisArquivadosMarcados: materiais.filter((m) => marcados.has(m.id)),
    itens: { nomes, leituraFalhou: falhas.length > 0 },
  };
}
