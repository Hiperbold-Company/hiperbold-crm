"use client";
/**
 * A CAIXA DE PUBLICAR MOSTRA O QUE MUDA entre a versão que atende e o rascunho,
 * ajuste por ajuste, com o rótulo do formulário e o nome dos itens.
 *
 * O que ela compara sai de `lib/ai/agents/campos-da-versao.ts`, a mesma lista da
 * impressão que o servidor confere: o que a pessoa vê é o que vai ao ar, ou a
 * publicação é recusada (`rascunhoMudou`).
 */
import * as React from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useT } from "@/hooks/i18n/useT";
import type { AgentVersionRow } from "@/hooks/ai/useAgentVersions";
import {
  conteudoDaPrimeira,
  ehLista,
  mudancasEntre,
  rotuloDoAjuste,
  type Ajuste,
  type HorarioComparado,
  type Mudanca,
} from "@/lib/ai/agents/comparar-versoes";
import { nomeDoItem, type ItensNomeados } from "@/lib/ai/agents/nomes-da-versao";
import { modeloComFaixa } from "@/lib/ai/faixa-de-custo";
import { PROVEDORES } from "@/lib/ai/pontos/provedores";
import { useMarcaDoAgente } from "@/lib/redesign/agente";

import { DiffDoTexto } from "./DiffDoTexto";
import { SeloDeCusto } from "./SeloDeCusto";
import { horariosDaGrade } from "./TriggerEditor";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: AgentVersionRow;
  published: AgentVersionRow | null;
  /** Agente pausado: nada no ar, mas houve uma versão antes. A comparação é com ela. */
  ultimaNoAr?: AgentVersionRow | null;
  onConfirm: () => void;
  isPending: boolean;
  /** Nome de cada item citado, por id. Sem ele, aparece o id. */
  itens?: ItensNomeados;
  /** O rascunho ou a versão no ar mudou com a caixa aberta (recusa do servidor ou tela atualizada). */
  rascunhoMudou?: boolean;
  /** O conteúdo novo ainda está chegando: confirmar espera por ele. */
  rascunhoChegando?: boolean;
}

type Traduz = (texto: string) => string;

const QUANDO_FALA: Record<string, string> = {
  espelhar: "Só quando o cliente mandar áudio",
  sempre: "Sempre",
  nunca: "Nunca (desligado, sem apagar a configuração)",
};
const CONCORRENCIA: Record<string, string> = {
  one_per_conversation: "Um de cada vez por conversa",
  one_per_contact: "Um de cada vez por cliente",
};
const COM_HORARIO_MARCADO: Record<string, string> = {
  adiar: "Adiar e enviar depois do horário",
  enviar: "Enviar mesmo assim",
  nao_enviar: "Não enviar",
};
/** O que o vazio quer dizer em cada ajuste; nos demais, "não definido". */
const QUANDO_VAZIO: Partial<Record<Ajuste, string>> = {
  credential_id: "Chave da instalação",
  operator_model: "A mesma que conversa",
  inbound_debounce_ms: "padrão da instalação",
  reply_min_interval_ms: "sem pausa",
  "gatilho.business_hours": "a qualquer hora",
  "gatilho.keyword_regex": "qualquer assunto",
  "followup.send_window": "a qualquer hora",
};

/**
 * `openai` → "OpenAI (GPT)", o mesmo rótulo da tela de Credenciais. Quem não
 * estiver na lista cai no próprio id, que é melhor do que sumir.
 */
function rotuloDoProvedor(id: string): string {
  return PROVEDORES.find((p) => p.id === id)?.rotulo ?? id;
}

/** Um valor como o formulário o mostra. */
function valorLegivel(ajuste: Ajuste, valor: unknown, itens: ItensNomeados | undefined, t: Traduz): string {
  if (valor === null || valor === undefined || valor === "") return t(QUANDO_VAZIO[ajuste] ?? "não definido");
  if (typeof valor === "boolean") return valor ? t("Ligado") : t("Desligado");
  const texto = String(valor);
  switch (ajuste) {
    case "provider":
      return rotuloDoProvedor(texto);
    case "model":
    case "operator_model":
      return modeloComFaixa(texto)?.nome ?? texto;
    case "voz_quando":
      return t(QUANDO_FALA[texto] ?? texto);
    case "gatilho.concurrency":
      return t(CONCORRENCIA[texto] ?? texto);
    case "followup.quando_ha_compromisso":
      return t(COM_HORARIO_MARCADO[texto] ?? texto);
    case "inbound_debounce_ms":
    case "reply_min_interval_ms":
      return String(Number(valor) / 1000);
    case "gatilho.business_hours": {
      const { grade, timezone } = valor as HorarioComparado;
      return `${horariosDaGrade(grade, t) ?? "—"} (${timezone})`;
    }
    case "followup.send_window": {
      const { start, end, weekdays } = valor as { start: string; end: string; weekdays: number[] };
      return horariosDaGrade(Object.fromEntries(weekdays.map((d) => [String(d), { start, end }])), t) ?? "—";
    }
    default:
      return nomeDoItem(ajuste, texto, itens, t);
  }
}

export function PublishConfirmDialog({
  open,
  onOpenChange,
  draft,
  published,
  ultimaNoAr = null,
  onConfirm,
  isPending,
  itens,
  rascunhoMudou = false,
  rascunhoChegando = false,
}: Props) {
  const t = useT();
  const rda = useMarcaDoAgente();
  const anterior = published ?? ultimaNoAr;
  const mudancas = React.useMemo(
    () => (anterior ? mudancasEntre(anterior, draft) : conteudoDaPrimeira(draft)),
    [anterior, draft],
  );
  const doTexto = mudancas.find((m) => m.ajuste === "system_prompt");
  const caracteres = draft.system_prompt.length - (anterior?.system_prompt.length ?? 0);

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-2xl grid-cols-[minmax(0,1fr)]">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("Publicar v")}
            {draft.version_number}?
          </AlertDialogTitle>
          <AlertDialogDescription className="text-base">
            {published ? (
              <>
                {t("Esta versão se tornará a ativa no atendimento. A versão atual (")}
                {`v${published.version_number}`}
                {t(") continua guardada no histórico, mas deixa de atender.")}
              </>
            ) : ultimaNoAr ? (
              `${t("Esta versão se tornará a ativa no atendimento. Nenhuma versão está no ar agora; a comparação é com a última que atendeu:")} v${ultimaNoAr.version_number}.`
            ) : (
              `${t("Esta versão se tornará a ativa no atendimento. É a primeira publicação deste agente.")} ${t("Não há versão anterior para comparar.")}`
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {rascunhoMudou ? (
          <p
            role="alert"
            data-testid="rascunho-mudou"
            data-rd-agente={rda("publicar-aviso")}
            className="rounded-md border border-warning/30 bg-warning-bg p-3 text-base text-warning-fg"
          >
            {rascunhoChegando
              ? t("O rascunho ou a versão no ar mudou depois que você abriu esta caixa, e nada foi publicado. Buscando o conteúdo novo…")
              : t(
                  "O rascunho ou a versão no ar mudou depois que você abriu esta caixa, e nada foi publicado. O que aparece abaixo já é o conteúdo novo: confira e publique de novo.",
                )}
          </p>
        ) : null}

        <div
          data-testid="o-que-muda"
          data-rd-agente={rda("publicar")}
          aria-busy={rascunhoChegando}
          tabIndex={0}
          role="group"
          aria-label={t("O que muda")}
          className="max-h-[50dvh] min-w-0 space-y-3 overflow-y-auto rounded-md border border-border/60 p-3 text-base [overflow-wrap:anywhere]"
        >
          {mudancas.length === 0 ? (
            <p>{t("Nada mudou: este rascunho é igual à versão comparada, e publicar não muda o atendimento.")}</p>
          ) : (
            <>
              {mudancas
                .filter((m) => m !== doTexto)
                .map((m) => (
                  <LinhaDaMudanca key={m.ajuste} mudanca={m} primeira={!anterior} itens={itens} t={t} />
                ))}
              {doTexto ? (
                <div data-ajuste="system_prompt" className="min-w-0 space-y-1">
                  <p>
                    <strong>{t("Instruções")}:</strong>
                    {anterior && caracteres !== 0
                      ? ` ${Math.abs(caracteres)} ${caracteres > 0 ? t("caracteres a mais") : t("caracteres a menos")}`
                      : null}
                  </p>
                  <DiffDoTexto antes={anterior ? String(doTexto.antes ?? "") : ""} depois={String(doTexto.depois ?? "")} />
                </div>
              ) : (
                <p data-ajuste="system_prompt">{t("As instruções não mudaram.")}</p>
              )}
            </>
          )}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>{t("Cancelar")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(evento) => {
              // A caixa fica aberta até o servidor responder: se o rascunho mudou,
              // é nela que o conteúdo novo aparece. Quem fecha é o formulário.
              evento.preventDefault();
              onConfirm();
            }}
            disabled={isPending || rascunhoChegando}
          >
            {isPending ? t("Publicando…") : `${t("Publicar v")}${draft.version_number}`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function LinhaDaMudanca({
  mudanca: { ajuste, antes, depois },
  primeira,
  itens,
  t,
}: {
  mudanca: Mudanca;
  primeira: boolean;
  itens: ItensNomeados | undefined;
  t: Traduz;
}) {
  const rotulo = <strong>{t(rotuloDoAjuste(ajuste))}:</strong>;

  if (ehLista(ajuste)) {
    const a = antes as string[];
    const d = depois as string[];
    const nome = (id: string) => nomeDoItem(ajuste, id, itens, t);
    const linhas = [
      ...d.filter((id) => !a.includes(id)).map((id) => ({ id, entrou: true })),
      ...a.filter((id) => !d.includes(id)).map((id) => ({ id, entrou: false })),
    ];
    return (
      <div data-ajuste={ajuste}>
        {rotulo}
        <ul>
          {linhas.map(({ id, entrou }) => (
            <li key={id} className={entrou ? "text-success-fg" : "text-destructive"}>
              {entrou ? `+ ${t("entra")}: ` : `− ${t("sai")}: `}
              {nome(id)}
            </li>
          ))}
          {linhas.length === 0 ? <li>{t("nenhum item")}</li> : null}
        </ul>
      </div>
    );
  }

  // O valor é dinheiro do custo da IA: diz a direção, nunca a quantia.
  if (ajuste === "cost_budget_cents") {
    const subiu = Number(depois) > Number(antes);
    const direcao = primeira
      ? subiu
        ? t("acima do padrão")
        : t("abaixo do padrão")
      : subiu
        ? t("aumentou")
        : t("diminuiu");
    return (
      <p data-ajuste={ajuste}>
        {rotulo} {direcao}
      </p>
    );
  }

  if (ajuste === "gatilho.outros" || ajuste === "followup.outros") {
    return (
      <p data-ajuste={ajuste}>
        {rotulo} {t("alterado")}
      </p>
    );
  }

  const valor = (v: unknown) => (
    <>
      {valorLegivel(ajuste, v, itens, t)}
      {(ajuste === "model" || ajuste === "operator_model") && typeof v === "string" ? (
        <>
          {" "}
          <SeloDeCusto modelId={v} className="text-base" />
        </>
      ) : null}
    </>
  );
  return (
    <p data-ajuste={ajuste}>
      {rotulo}{" "}
      {primeira ? null : (
        <>
          {valor(antes)}
          {" → "}
        </>
      )}
      {valor(depois)}
    </p>
  );
}
