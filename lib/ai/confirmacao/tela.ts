/**
 * As linhas de FERRAMENTA da tela IA › Ações (/app/ai/skills, Leva 4): as ferramentas de escrita
 * que podem pedir confirmação e que algum agente publicado usa — mais as já marcadas e as
 * desligadas (1050), mesmo que nenhum agente as use hoje (senão a marca ficaria invisível e
 * impossível de desfazer). Cada linha traz a chave Ligar/Desligar e os usos no mês.
 *
 * Um só montador para a página (SSR) e para o GET da rota: o primeiro paint e o refetch mostram
 * o mesmo estado. Leitura das marcadas que falha (ou tabela ausente, clone sem a 1049) vira
 * `pede_confirmacao: null` — a tela mostra "—" e a chave fica travada.
 */
import type { createAdminClient } from "@/lib/supabase/admin";
import { catalogEntry } from "@/lib/mcp/tools/catalog";
import { logger } from "@/lib/logger";

import { lerUsosDeFerramentasNoMes } from "@/lib/ai/ferramentas/uso";

import { podePedirConfirmacao } from "./ferramentas";
import { ehTabelaAusente } from "./pendentes";

type ClienteAdmin = ReturnType<typeof createAdminClient>;

export interface FerramentaDaTela {
  name: string;
  rotulo: string;
  explicacao: string;
  /** Agentes publicados que têm a ferramenta (Conversador ou Operador); `null` = não lido. */
  agentes: Array<{ id: string; name: string }> | null;
  /** `null` = não foi possível ler (a chave fica travada). */
  pede_confirmacao: boolean | null;
  /**
   * Chave Ligar/Desligar da organização (migration 1050). Desligada, nenhum agente a usa no turno
   * (e `agentes` vem vazio). `null` = não foi possível ler (a chave fica travada).
   */
  ligada: boolean | null;
  /** Chamadas dos agentes no mês corrente, fuso da organização (`null` = não contado). */
  usos_no_mes: number | null;
}

export async function lerFerramentasDaTela(
  admin: ClienteAdmin,
  orgId: string,
  fuso?: string | null,
  agora: Date = new Date(),
): Promise<FerramentaDaTela[]> {
  const [agentesR, marcadasR, desligadasR, usosR] = await Promise.allSettled([
    (async () => {
      const { data: agentes, error } = await admin
        .from("ai_agents")
        .select("id, name, published_version_id")
        .eq("organization_id", orgId)
        .not("published_version_id", "is", null)
        .is("archived_at", null)
        .order("name", { ascending: true });
      if (error) throw new Error(error.message);
      const lista = (agentes ?? []) as Array<{ id: string; name: string; published_version_id: string }>;
      if (lista.length === 0) return new Map<string, Array<{ id: string; name: string }>>();
      const { data: versoes, error: vErr } = await admin
        .from("ai_agent_versions")
        .select("id, tool_ids, operator_tool_ids")
        .eq("organization_id", orgId)
        .in("id", lista.map((a) => a.published_version_id));
      if (vErr) throw new Error(vErr.message);
      const porVersao = new Map(
        ((versoes ?? []) as Array<{ id: string; tool_ids: string[] | null; operator_tool_ids: string[] | null }>).map(
          (v) => [v.id, new Set([...(v.tool_ids ?? []), ...(v.operator_tool_ids ?? [])])],
        ),
      );
      const porFerramenta = new Map<string, Array<{ id: string; name: string }>>();
      for (const a of lista) {
        for (const nome of porVersao.get(a.published_version_id) ?? []) {
          const atual = porFerramenta.get(nome) ?? [];
          atual.push({ id: a.id, name: a.name });
          porFerramenta.set(nome, atual);
        }
      }
      return porFerramenta;
    })(),
    (async () => {
      const { data, error } = await admin.from("ai_tools_confirmacao").select("tool_name").eq("organization_id", orgId);
      if (error) {
        if (ehTabelaAusente(error)) return null;
        throw new Error(error.message);
      }
      return new Set(((data ?? []) as Array<{ tool_name: string }>).map((l) => l.tool_name));
    })(),
    // Desligadas (1050). Clone sem a tabela = nenhuma desligada (é o que o turno também conclui).
    (async () => {
      const { data, error } = await admin.from("ai_tools_desligadas").select("tool_name").eq("organization_id", orgId);
      if (error) {
        if (ehTabelaAusente(error)) return new Set<string>();
        throw new Error(error.message);
      }
      return new Set(((data ?? []) as Array<{ tool_name: string }>).map((l) => l.tool_name));
    })(),
    lerUsosDeFerramentasNoMes(admin, orgId, fuso, agora),
  ]);

  const usoPorFerramenta = agentesR.status === "fulfilled" ? agentesR.value : null;
  if (agentesR.status === "rejected") {
    logger.warn("[ai/skills] não consegui ler as ferramentas dos agentes", { orgId, erro: String(agentesR.reason) });
  }
  const marcadas = marcadasR.status === "fulfilled" ? marcadasR.value : null;
  if (marcadasR.status === "rejected") {
    logger.warn("[ai/skills] não consegui ler as ferramentas com confirmação", { orgId, erro: String(marcadasR.reason) });
  }

  const desligadas = desligadasR.status === "fulfilled" ? desligadasR.value : null;
  if (desligadasR.status === "rejected") {
    logger.warn("[ai/skills] não consegui ler as ferramentas desligadas", { orgId, erro: String(desligadasR.reason) });
  }
  const usos = usosR.status === "fulfilled" ? usosR.value : null;

  // As desligadas entram mesmo sem agente que as use: senão a chave sumiria e não daria para religar.
  const nomes = new Set<string>([...(usoPorFerramenta?.keys() ?? []), ...(marcadas ?? []), ...(desligadas ?? [])]);
  return [...nomes]
    .filter((nome) => podePedirConfirmacao(nome))
    .map((nome) => {
      const entrada = catalogEntry(nome);
      const ligada = desligadas === null ? null : !desligadas.has(nome);
      return {
        name: nome,
        rotulo: entrada?.rotulo ?? nome,
        explicacao: entrada?.explicacao ?? "",
        // Desligada: nenhum agente a usa, mesmo com ela marcada na versão.
        agentes: ligada === false ? [] : usoPorFerramenta === null ? null : (usoPorFerramenta.get(nome) ?? []),
        pede_confirmacao: marcadas === null ? null : marcadas.has(nome),
        ligada,
        usos_no_mes: usos === null ? null : (usos.get(nome) ?? 0),
      };
    })
    .sort((a, b) => a.rotulo.localeCompare(b.rotulo, "pt-BR"));
}
