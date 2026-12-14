"use client";

import { Check } from "@/lib/ui/icons";

import { FAIXAS, faixaDoModelo } from "@/lib/ai/faixa-de-custo";
import { useMarcaDoAgente } from "@/lib/redesign/agente";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/i18n/useT";

/**
 * O selo de custo dos modelos da chave da instalação: pílula com ponto colorido ("Custo baixo"
 * verde, "Custo médio" azul, "Custo alto" laranja, "Custo muito alto" vermelho). A faixa vem de
 * `lib/ai/faixa-de-custo.ts`; modelo fora do mapa não mostra nada.
 *
 * Os dois visuais: as classes abaixo são o antigo; com o redesign ligado o selo ganha
 * `data-rd-agente="selo"` (e `data-faixa`), e o bloco do agente em `app/globals.css` o desenha.
 */
const CORES = {
  success: { pilula: "bg-success-bg text-success-fg", ponto: "bg-success" },
  info: { pilula: "bg-info-bg text-info-fg", ponto: "bg-info" },
  warning: { pilula: "bg-warning-bg text-warning-fg", ponto: "bg-warning" },
  destructive: { pilula: "bg-destructive/10 text-destructive", ponto: "bg-destructive" },
} as const;

const PILULA = "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap";

export function SeloDeCusto({ modelId, className }: { modelId: string; className?: string }) {
  const t = useT();
  const rda = useMarcaDoAgente();
  const faixa = faixaDoModelo(modelId);
  if (!faixa) return null;
  const dados = FAIXAS[faixa];
  const cor = CORES[dados.tom];
  return (
    <span
      data-testid="selo-de-custo"
      data-faixa={faixa}
      data-rd-agente={rda("selo")}
      className={cn(PILULA, cor.pilula, className)}
    >
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", cor.ponto)} />
      {t(dados.rotulo)}
    </span>
  );
}

export function SeloRecomendado({ className }: { className?: string }) {
  const t = useT();
  const rda = useMarcaDoAgente();
  return (
    <span
      data-testid="selo-recomendado"
      data-rd-agente={rda("selo-recomendado")}
      className={cn(PILULA, CORES.success.pilula, className)}
    >
      <Check className="size-3" aria-hidden="true" />
      {t("Recomendado")}
    </span>
  );
}
