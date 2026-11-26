"use client";

/**
 * O EDITOR DO FUNIL NO REDESIGN (onda 7): o cartão «Vocabulário» do protótipo
 * v49 e, recolhido, «Mais opções do funil» com o resto do editor de sempre.
 *
 * O estado e o salvar são os do `PipelineEditor` (`_client.tsx`): aqui só há
 * desenho. Um estado, um salvar — o botão do cartão e o do fim de «Mais opções»
 * gravam o mesmo patch (vocabulário, campos, motivos de ganho, entrada do Inbox…).
 *
 * «Mais opções do funil» MONTA NA PRIMEIRA ABERTURA e depois só se esconde: é
 * lá que moram as listas longas dos campos (#3176), e desmontar apagaria o que
 * foi editado e não salvo.
 */
import { useId, useState, type ReactNode } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LinkDeAjudaDaTela } from "@/components/ajuda/LinkDeAjudaDaTela";
import { useT } from "@/hooks/i18n/useT";
import { CAMINHO_CAMPOS_PERSONALIZADOS } from "@/lib/ajuda/artigos";
import { CaretDown } from "@/lib/ui/icons";

/** O que a prévia mostra quando o campo está vazio — o mesmo padrão do vocabulário. */
const PADRAO = { deal: "Negócio", won: "Ganho", lost: "Perdido" } as const;

export function EditorDoRedesign({
  pipelineId,
  lead,
  deal,
  won,
  lost,
  setLead,
  setDeal,
  setWon,
  setLost,
  botaoSalvar,
  restoDoEditor,
}: {
  pipelineId: string;
  lead: string;
  deal: string;
  won: string;
  lost: string;
  setLead: (v: string) => void;
  setDeal: (v: string) => void;
  setWon: (v: string) => void;
  setLost: (v: string) => void;
  botaoSalvar: ReactNode;
  restoDoEditor: () => ReactNode;
}) {
  const t = useT();
  const base = useId();
  const [maisAberto, setMaisAberto] = useState(false);
  const [maisMontado, setMaisMontado] = useState(false);
  const idVocabulario = `${base}-vocabulario`;
  const idMais = `${base}-mais`;

  const campo = (rotulo: string, valor: string, mudar: (v: string) => void, exemplo: string, id: string) => (
    <div className="flex min-w-[160px] flex-1 flex-col gap-1.5">
      <Label htmlFor={id} className="text-[13px] font-semibold">
        {rotulo}
      </Label>
      <Input id={id} value={valor} placeholder={exemplo} onChange={(e) => mudar(e.target.value)} />
    </div>
  );

  return (
    <>
      <section
        aria-labelledby={idVocabulario}
        data-rd-etapas="cartao"
        data-testid={`vocabulario-${pipelineId}`}
        className="flex flex-col gap-3.5 rounded-xl border border-border bg-surface p-5"
      >
        <div className="flex flex-col gap-1">
          <h2 id={idVocabulario} className="m-0 text-base font-bold">
            {t("Vocabulário")}
          </h2>
          <p className="m-0 text-[13px] leading-normal text-text-muted">
            {t("Como o seu negócio chama as coisas. Isso muda os nomes dos botões e das telas deste funil.")}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          {campo(t("Negócio"), deal, setDeal, t("Ex.: Pedido"), `${base}-negocio`)}
          {campo(t("Ganho"), won, setWon, t("Ex.: Pago"), `${base}-ganho`)}
          {campo(t("Perdido"), lost, setLost, t("Ex.: Cancelado"), `${base}-perdido`)}
        </div>
        <div
          role="status"
          data-testid={`previa-do-vocabulario-${pipelineId}`}
          className="flex flex-wrap items-center gap-2.5 rounded-[10px] bg-surface-elevated px-3.5 py-3"
        >
          <span className="text-[13px] text-text-muted">{t("Seu funil vai mostrar:")}</span>
          <span className="inline-flex h-[26px] items-center rounded-full border border-border-strong bg-surface px-3 text-[13px] font-semibold">
            {t("Novo")} {deal.trim() || t(PADRAO.deal)}
          </span>
          <span className="inline-flex h-[26px] items-center rounded-full bg-success-bg px-3 text-[13px] font-semibold text-success-fg">
            {t("Marcar como")} {won.trim() || t(PADRAO.won)}
          </span>
          <span className="inline-flex h-[26px] items-center rounded-full bg-error-bg px-3 text-[13px] font-semibold text-error">
            {t("Marcar como")} {lost.trim() || t(PADRAO.lost)}
          </span>
        </div>
        {botaoSalvar}
      </section>

      <section
        data-rd-etapas="cartao"
        data-testid={`editor-${pipelineId}`}
        className="flex flex-col gap-3.5 rounded-xl border border-border bg-surface p-5"
      >
        <button
          type="button"
          aria-expanded={maisAberto}
          aria-controls={idMais}
          data-testid={`abrir-editor-${pipelineId}`}
          onClick={() => {
            setMaisMontado(true);
            setMaisAberto((aberto) => !aberto);
          }}
          className="flex w-full items-start gap-2 rounded-md text-left focus-visible:outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          <CaretDown
            size={16}
            aria-hidden
            className={`mt-0.5 shrink-0 text-text-muted transition-transform ${maisAberto ? "" : "-rotate-90"}`}
          />
          <span className="flex flex-col gap-1">
            <span className="text-base font-bold">{t("Mais opções do funil")}</span>
            <span className="text-[13px] font-normal leading-normal text-text-muted">
              {t("Como chamar o contato, campos do negócio, motivos de ganho, entrada das conversas e atalhos do card.")}
            </span>
          </span>
        </button>
        {maisMontado && (
          <div id={idMais} hidden={!maisAberto} className="flex flex-col gap-4">
            <div className="flex max-w-xs flex-col gap-1.5">
              <Label htmlFor={`${base}-contato`} className="text-[13px] font-semibold">
                {t("Contato")}
              </Label>
              <Input id={`${base}-contato`} value={lead} onChange={(e) => setLead(e.target.value)} />
            </div>
            <LinkDeAjudaDaTela caminho={CAMINHO_CAMPOS_PERSONALIZADOS} rotulo={t("Como criar campos personalizados")} />
            {restoDoEditor()}
            {botaoSalvar}
          </div>
        )}
      </section>
    </>
  );
}
