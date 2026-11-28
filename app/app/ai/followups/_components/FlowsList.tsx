"use client";

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";

import { useT } from "@/hooks/i18n/useT";
import { useMarcaDasAutomacoes } from "@/lib/redesign/automacoes";
import { useRedesign } from "@/lib/redesign/contexto";
import { useState } from "react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FlowArrow, Info, Plus, Sparkle, UploadSimple } from "@/lib/ui/icons";
import { useFollowupFlows, type FollowupFlowPointerRow } from "@/hooks/followup/useFollowupFlows";
import type { FollowupFlowSurface } from "@/lib/followup/api-schemas";
import type { ResumoDaRegua } from "@/lib/followup/resumo-das-reguas";
import { DeleteFollowupFlowButton } from "./DeleteFollowupFlowButton";
import { DuplicateFollowupFlowButton } from "./DuplicateFollowupFlowButton";
import { ExportFollowupFlowButton } from "./ExportFollowupFlowButton";
import { FlowStatusBadge } from "./FlowStatusBadge";
import { FlowSwitchRd } from "./FlowSwitchRd";
import { ImportFlowDialog } from "./ImportFlowDialog";
import { ModelosDialog } from "./ModelosDialog";
import { NewFlowDialog } from "./NewFlowDialog";
import { RenameFollowupFlowButton } from "./RenameFollowupFlowButton";

interface Props {
  initialData: FollowupFlowPointerRow[];
  canWrite: boolean;
  /** Recorte por superfície. Ausente = todos (comportamento atual). */
  surface?: FollowupFlowSurface;
  /** Só o redesign: o que o cartão mostra além do nome, por id da régua. Ausente = nada a mais. */
  resumos?: Record<string, ResumoDaRegua>;
}

function formatUpdatedAt(iso: string, idioma: string): string {
  return new Date(iso).toLocaleDateString(idioma, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

/**
 * A política de handoff em palavra de gente, para o cartão da lista (#3104).
 *
 * A coluna mostrava o valor CRU do banco (`pause`, `cancel`, `allow`) ao lado
 * de «Handoff» — com o perfil em espanhol, «Transferencia: pause». O `value`
 * gravado continua o mesmo; o seletor da barra de publicação mantém as frases
 * longas dele («Pausar durante handoff»), porque ali há espaço para explicar.
 */
const HANDOFF_EM_PALAVRA: Record<string, string> = {
  pause: "Pausar",
  cancel: "Cancelar",
  allow: "Permitir",
};

export function FlowsList({ initialData, canWrite, surface, resumos }: Props) {
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  const rd = useMarcaDasAutomacoes();
  const redesign = useRedesign();
  const { data } = useFollowupFlows({ initialData, ...(surface ? { surface } : {}) });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [modelosOpen, setModelosOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const deAtendimento = surface === "atendimento";

  const flows = data ?? [];
  // Cada superfície tem a SUA rota de editor: abrir um fluxo de atendimento não
  // pode jogar o usuário na lista de Follow-ups.
  const baseHref = deAtendimento ? "/app/ai/atendimento" : "/app/ai/followups";

  // ⚠️ "Começar de um modelo" vem ANTES de "Novo fluxo", e na tela vazia é o
  // botão cheio. Quem chega aqui numa instalação nova não sabe o que é nó, ramo
  // ou prazo de graça — mandá-lo para uma tela em branco é o caminho mais curto
  // para a clínica nunca ter follow-up nenhum. Desenhar do zero continua a um
  // clique, para quem já sabe o que quer.
  const modelosButton = (
    <Button onClick={() => setModelosOpen(true)} className="w-full sm:w-auto">
      <Sparkle size={14} aria-hidden className="mr-2" /> {t("Começar de um modelo")}
    </Button>
  );

  const newFlowButton = (
    <Button
      onClick={() => setDialogOpen(true)}
      variant={deAtendimento ? "default" : "outline"}
      className="w-full sm:w-auto"
    >
      <Plus size={14} aria-hidden className="mr-2" />
      {deAtendimento ? t("Novo fluxo de atendimento") : t("Novo fluxo")}
    </Button>
  );

  // Importar fica ao lado de "Novo fluxo", sempre como botão secundário: é o
  // caminho de quem JÁ tem um fluxo pronto (exportado aqui ou em outra conta).
  const importButton = (
    <Button
      onClick={() => setImportOpen(true)}
      variant="outline"
      className="w-full sm:w-auto"
      data-testid="import-followup-flow"
    >
      <UploadSimple size={14} aria-hidden className="mr-2" /> {t("Importar fluxo")}
    </Button>
  );

  const dialogos = canWrite && (
    <>
      <NewFlowDialog open={dialogOpen} onOpenChange={setDialogOpen} surface={surface} />
      <ImportFlowDialog open={importOpen} onOpenChange={setImportOpen} baseHref={baseHref} />
      {!deAtendimento && (
        <ModelosDialog
          open={modelosOpen}
          onOpenChange={setModelosOpen}
          nomesExistentes={flows.map((f) => f.name)}
        />
      )}
    </>
  );

  if (flows.length === 0) {
    return (
      <>
        <Card className="flex flex-col items-center gap-3 p-10 text-center" data-rd-automacoes={rd("vazio")}>
          <FlowArrow size={36} aria-hidden className="text-text-muted" />
          <h2 className="font-medium">
            {deAtendimento ? t("Nenhum fluxo de atendimento ainda") : t("Nenhum fluxo de follow-up ainda")}
          </h2>
          <p className="max-w-sm text-sm text-text-muted">
            {deAtendimento
              ? t(
                  "Os fluxos de atendimento cadastram as perguntas que a IA faz durante a conversa e o que acontece ao concluir — os dados ficam guardados por cliente.",
                )
              : t(
                  "Follow-ups reengajam contatos após silêncio, mudança de etapa, uma regra em Webhooks ou a resposta do contato — sem depender de alguém lembrar de mandar mensagem.",
                )}
          </p>
          {canWrite && (
            <div className="mt-1 flex flex-col items-center gap-2 sm:flex-row">
              {!deAtendimento && modelosButton}
              {newFlowButton}
              {importButton}
            </div>
          )}
        </Card>
        {dialogos}
      </>
    );
  }

  // Os diálogos ficam no MESMO lugar da árvore nos dois ramos — segundo filho do fragmento.
  // Dentro da <div> deste ramo, a primeira importação (a lista vai de 0 para 1) remontava o diálogo e o
  // resultado sumia: o que resolver antes de publicar e o link « Abrir o fluxo » nunca apareciam.
  return (
    <>
    <div className="flex flex-col gap-4">
      {canWrite && (
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end" data-rd-automacoes={rd("barra")}>
          {!deAtendimento && modelosButton}
          {redesign && !deAtendimento ? null : newFlowButton}
          {importButton}
        </div>
      )}
      {redesign && !deAtendimento ? (
        <p data-rd-ia="faixa-info" role="note">
          <Info size={18} aria-hidden />
          <span>
            {t(
              "Uma régua é uma sequência de mensagens que o agente manda quando o cliente para de responder. Quem pediu para sair da lista (STOP) nunca recebe nenhuma.",
            )}
          </span>
        </p>
      ) : null}

      <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" data-rd-automacoes={rd("grade")}>
        {flows.map((flow) => (
          <li key={flow.id}>
            {redesign && !deAtendimento ? (
              <Card className="flex h-full flex-col gap-3 p-4" data-rd-ia="regua-cartao" data-rd-automacoes={rd("cartao")}>
                <div className="flex items-start gap-2.5">
                  <Link href={`${baseHref}/${flow.id}`} className="flex min-w-0 flex-1 flex-col items-start gap-1" data-rd-ia="regua-titulo">
                    <h3 className="min-w-0 max-w-full truncate font-medium" title={flow.name}>
                      {flow.name}
                    </h3>
                    <FlowStatusBadge status={flow.status} />
                  </Link>
                  <FlowSwitchRd flowId={flow.id} flowName={flow.name} status={flow.status} canWrite={canWrite} />
                </div>
                <Link href={`${baseHref}/${flow.id}`} className="flex flex-1 flex-col gap-1 text-sm" data-rd-ia="regua-corpo">
                  <span>
                    <span className="text-muted-foreground">{t("Versão")}:</span>{" "}
                    {flow.active_version_id ? t("publicada") : "—"}
                  </span>
                  <span>
                    <span className="text-muted-foreground">{t("Handoff")}:</span>{" "}
                    {t(HANDOFF_EM_PALAVRA[flow.handoff_policy] ?? flow.handoff_policy)}
                  </span>
                  {resumos?.[flow.id] ? <ResumoDoCartao resumo={resumos[flow.id]!} t={t} /> : null}
                  <span className="mt-auto pt-2 text-xs text-muted-foreground">
                    {t("Atualizado em")} {formatUpdatedAt(flow.updated_at, tagDoIdioma)}
                  </span>
                </Link>
                {canWrite && (
                  <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-2" data-rd-automacoes={rd("cartao-rodape")}>
                    <RenameFollowupFlowButton flowId={flow.id} flowName={flow.name} />
                    <DuplicateFollowupFlowButton flowId={flow.id} />
                    <ExportFollowupFlowButton flowId={flow.id} />
                    <DeleteFollowupFlowButton flowId={flow.id} flowName={flow.name} listHref={baseHref} />
                  </div>
                )}
              </Card>
            ) : (
            <Card className="flex h-full flex-col gap-3 p-4 transition-colors hover:border-accent-400" data-rd-automacoes={rd("cartao")}>
              <Link href={`${baseHref}/${flow.id}`} className="flex flex-1 flex-col gap-3" data-rd-automacoes={rd("cartao-corpo")}>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="min-w-0 flex-1 truncate font-medium" title={flow.name} data-rd-automacoes={rd("cartao-nome")}>
                    {flow.name}
                  </h3>
                  <FlowStatusBadge status={flow.status} />
                </div>
                <dl className="grid grid-cols-2 gap-2 pt-1 text-xs">
                  <div>
                    <dt className="text-text-muted">{t("Versão")}</dt>
                    <dd className="font-mono">{flow.active_version_id ? t("publicada") : "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-text-muted">{t("Handoff")}</dt>
                    <dd className="font-mono">
                      {t(HANDOFF_EM_PALAVRA[flow.handoff_policy] ?? flow.handoff_policy)}
                    </dd>
                  </div>
                </dl>
                <p className="mt-auto pt-2 text-xs text-text-muted">
                  {t("Atualizado em")} {formatUpdatedAt(flow.updated_at, tagDoIdioma)}
                </p>
              </Link>
              {canWrite && (
                <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-2" data-rd-automacoes={rd("cartao-rodape")}>
                  <RenameFollowupFlowButton flowId={flow.id} flowName={flow.name} />
                  <DuplicateFollowupFlowButton flowId={flow.id} />
                  <ExportFollowupFlowButton flowId={flow.id} />
                  <DeleteFollowupFlowButton flowId={flow.id} flowName={flow.name} listHref={baseHref} />
                </div>
              )}
            </Card>
            )}
          </li>
        ))}
      </ul>
    </div>
    {dialogos}
    </>
  );
}

/**
 * Linhas extras do cartão no redesign. Item sem dado verdadeiro não aparece:
 * sem agente vinculado, sem versão ativa ou com gatilho que não sabemos
 * descrever, a linha some — nunca vira "—" fingindo ser um valor.
 */
function ResumoDoCartao({ resumo, t }: { resumo: ResumoDaRegua; t: (texto: string) => string }) {
  return (
    <>
      {resumo.agentes.length > 0 ? (
        <span data-rd-ia="regua-agente">
          <span className="text-muted-foreground">{t("Agente")}:</span> {resumo.agentes.join(", ")}
        </span>
      ) : null}
      {resumo.gatilho ? (
        <span data-rd-ia="regua-gatilho">
          <span className="text-muted-foreground">{t("Começa quando")}:</span> {resumo.gatilho}
        </span>
      ) : null}
      {resumo.tentativas !== null ? (
        <span data-rd-ia="regua-tentativas">
          <span className="text-muted-foreground">{t("Tentativas")}:</span> {resumo.tentativas}
        </span>
      ) : null}
      <div data-rd-ia="regua-numeros" className="mt-2 grid grid-cols-3 gap-2 text-xs">
        <div>
          <span className="block text-base font-semibold" data-testid="regua-retomadas">{resumo.retomadas}</span>
          <span className="text-muted-foreground">{t("Retomadas")}</span>
        </div>
        <div>
          <span className="block text-base font-semibold" data-testid="regua-responderam">{resumo.responderam}</span>
          <span className="text-muted-foreground">{t("Responderam")}</span>
        </div>
        <div>
          <span className="block text-base font-semibold" data-testid="regua-pararam">{resumo.pararam}</span>
          <span className="text-muted-foreground">{t("Pararam no STOP")}</span>
        </div>
      </div>
    </>
  );
}
