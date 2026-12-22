"use client";

import { Badge } from "@/components/ui/badge";
import { avisosDeConexao } from "@/lib/followup/graph-mappers";
import type { FlowGraph } from "@/lib/followup/graph-schema";
import { Warning } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import { NODE_VISUALS } from "./nodes/nodeVisuals";

/**
 * O aviso do rascunho: passo sem ligação e ligação que não sai de saída nenhuma.
 * Some sozinho quando a pessoa liga o passo ou conserta a ligação.
 */
export function AvisosDeConexao({ graph }: { graph: FlowGraph }) {
  const t = useT();
  const { soltos, invalidas } = avisosDeConexao(graph);
  // O nome padrão do bloco sai no idioma de quem lê, como no cartão.
  const nomes = soltos.map((n) =>
    n.label === NODE_VISUALS[n.type].defaultLabel || n.label === "Início" || n.label === "Fim"
      ? t(n.label)
      : n.label,
  );
  const texto = [
    nomes.length > 0 ? `${t("Passos sem ligação:")} ${nomes.join(", ")}` : null,
    invalidas > 0 ? `${t("Ligações sem saída:")} ${invalidas}` : null,
  ]
    .filter((parte) => parte !== null)
    .join(" · ");
  if (!texto) return null;

  return (
    <Badge variant="warning" className="min-w-0 max-w-xs" data-testid="avisos-de-conexao" title={texto}>
      <Warning size={12} aria-hidden className="shrink-0" />
      <span className="truncate">{texto}</span>
    </Badge>
  );
}
