"use client";
/**
 * O botão de calendário do compositor e o selo "Agendada para…" (migration 1017).
 *
 * O botão abre data e hora NO FUSO DA ORGANIZAÇÃO (não no do navegador): é a
 * hora que a equipe combina com o cliente. Escolher não envia nada — o selo
 * aparece no campo, e o Enviar passa a agendar. O X do selo volta ao envio
 * imediato.
 */
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import type { RepeticaoEscolhida } from "@/hooks/inbox/useMensagensAgendadas";
import { instanteDaParede, paredeDoInstante, rotuloDoHorario } from "@/lib/mensagens-agendadas/horario";
import { INTERVALO_MAXIMO_DIAS, type RecorrenciaDaAgendada } from "@/lib/mensagens-agendadas/recorrencia";
import { horarioValido, PRAZO_MAXIMO_DIAS } from "@/lib/mensagens-agendadas/regras";
import { CalendarBlank, X } from "@/lib/ui/icons";
import { AZULEJO } from "@/components/inbox/composer/azulejo";
import { cn } from "@/lib/utils";

/**
 * O nome de cada repetição (migration 1056), sempre com `t()` literal: chave
 * montada em runtime é o que o gate de idiomas recusa.
 */
export function useRotuloDaRepeticao(): (r: Pick<RepeticaoEscolhida, "recorrencia" | "intervalo_dias">) => string {
  const t = useT();
  return (r) => {
    switch (r.recorrencia) {
      case "diaria":
        return t("Todo dia");
      case "semanal":
        return t("Toda semana");
      case "quinzenal":
        return t("A cada 15 dias");
      case "mensal":
        return t("Todo mês");
      case "trimestral":
        return t("A cada 3 meses");
      case "semestral":
        return t("A cada 6 meses");
      case "anual":
        return t("Todo ano");
      case "a_cada_n_dias":
        return t("A cada {n} dias").replace("{n}", String(r.intervalo_dias ?? 1));
      case "nenhuma":
        return t("Não repete");
    }
  };
}

const CAMPO =
  "h-11 rounded-md border border-input bg-background px-2 text-base md:text-sm lg:h-9 focus:outline-hidden focus:ring-1 focus:ring-ring";

export function AgendarMensagemButton({
  disabled,
  fuso,
  onEscolher,
  emGrade,
}: {
  disabled?: boolean;
  /** Celular: ícone com o nome embaixo, na área do "+". */
  emGrade?: boolean;
  fuso: string;
  onEscolher: (quando: Date, repeticao: RepeticaoEscolhida | null) => void;
}) {
  const t = useT();
  const [aberto, setAberto] = useState(false);
  const [data, setData] = useState("");
  const [hora, setHora] = useState("");
  // A REPETIÇÃO (migration 1056): começa no horário acima; término opcional.
  const [recorrencia, setRecorrencia] = useState<RecorrenciaDaAgendada>("nenhuma");
  const [intervalo, setIntervalo] = useState("2");
  const [termino, setTermino] = useState("");
  // Data pela metade (ou 31/02) chega como valor VAZIO, igual a "sem término":
  // só o navegador sabe a diferença, em `validity.badInput` (oficial #6867).
  const campoDoTermino = useRef<HTMLInputElement>(null);
  const [terminoIncompleto, setTerminoIncompleto] = useState(false);

  const quando = instanteDaParede(data, hora, fuso);
  const intervaloDias = Number(intervalo);
  const intervaloValido =
    recorrencia !== "a_cada_n_dias" ||
    (Number.isInteger(intervaloDias) && intervaloDias >= 1 && intervaloDias <= INTERVALO_MAXIMO_DIAS);
  // O término é o último DIA da série; antes do primeiro envio não faz sentido.
  const terminoValido = recorrencia === "nenhuma" || !termino || termino >= data;
  // A conta da tela é a mesma do servidor (`horarioValido`): recusar depois do clique seria pior.
  const valido = quando !== null && horarioValido(quando, new Date()) && intervaloValido && terminoValido;

  function abrir(proximo: boolean) {
    if (proximo) {
      // Sugere daqui a uma hora, já no fuso da organização. Lido ao abrir, e não
      // no `useState`, para o servidor e o navegador desenharem a mesma coisa.
      const sugestao = paredeDoInstante(new Date(Date.now() + 60 * 60 * 1000), fuso);
      setData(sugestao.data);
      setHora(sugestao.hora);
      setRecorrencia("nenhuma");
      setIntervalo("2");
      setTermino("");
      setTerminoIncompleto(false);
    }
    setAberto(proximo);
  }

  return (
    <Popover open={aberto} onOpenChange={abrir}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className={cn("shrink-0", emGrade && AZULEJO)}
          aria-label={t("Agendar mensagem")}
          title={t("Agendar mensagem")}
          disabled={disabled}
        >
          <CalendarBlank size={18} weight="regular" aria-hidden />
          {emGrade && t("Agendar")}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" collisionPadding={emGrade ? 8 : undefined} className={cn("w-72 space-y-3", emGrade && "w-[min(20rem,calc(100vw-1rem))] [&_input]:min-w-0")}>
        <p className="text-sm font-medium">{t("Agendar mensagem")}</p>
        <div className="flex gap-2">
          <label className={cn("flex flex-1 flex-col gap-1 text-xs text-muted-foreground", emGrade && "min-w-0")}>
            {t("Data")}
            <input type="date" value={data} onChange={(e) => setData(e.target.value)} className={CAMPO} />
          </label>
          <label className="flex w-28 flex-col gap-1 text-xs text-muted-foreground">
            {t("Hora")}
            <input type="time" value={hora} onChange={(e) => setHora(e.target.value)} className={CAMPO} />
          </label>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("No fuso da empresa ({fuso}). Até {dias} dias.")
            .replace("{fuso}", fuso)
            .replace("{dias}", String(PRAZO_MAXIMO_DIAS))}
        </p>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          {t("Repetir")}
          <select
            value={recorrencia}
            onChange={(e) => {
              setRecorrencia(e.target.value as RecorrenciaDaAgendada);
              setTerminoIncompleto(false);
            }}
            className={CAMPO}
            data-testid="agendar-repeticao"
          >
            <option value="nenhuma">{t("Não repete")}</option>
            <option value="diaria">{t("Todo dia")}</option>
            <option value="semanal">{t("Toda semana")}</option>
            <option value="quinzenal">{t("A cada 15 dias")}</option>
            <option value="mensal">{t("Todo mês")}</option>
            <option value="trimestral">{t("A cada 3 meses")}</option>
            <option value="semestral">{t("A cada 6 meses")}</option>
            <option value="anual">{t("Todo ano")}</option>
            <option value="a_cada_n_dias">{t("A cada N dias")}</option>
          </select>
        </label>
        {recorrencia === "a_cada_n_dias" && (
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t("Quantos dias entre um envio e outro")}
            <input
              type="number"
              min={1}
              max={INTERVALO_MAXIMO_DIAS}
              value={intervalo}
              onChange={(e) => setIntervalo(e.target.value)}
              className={CAMPO}
            />
          </label>
        )}
        {recorrencia !== "nenhuma" && (
          <>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              {t("Termina em (opcional)")}
              <input
                ref={campoDoTermino}
                type="date"
                value={termino}
                onChange={(e) => {
                  setTermino(e.target.value);
                  setTerminoIncompleto(false);
                }}
                className={CAMPO}
              />
            </label>
            {terminoIncompleto && (
              <p role="alert" className="text-xs text-destructive">
                {t("Data de término incompleta ou inválida.")}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {t(
                "Cada envio passa pelas mesmas regras do envio na hora: horário do canal, opt-out e janela de 24 horas. Fora da janela, sem modelo aprovado, aquele envio é pulado e a repetição segue.",
              )}
            </p>
          </>
        )}
        <Button
          type="button"
          size="sm"
          className="w-full"
          disabled={!valido}
          onClick={() => {
            if (!quando || !valido) return;
            if (campoDoTermino.current?.validity.badInput) {
              setTerminoIncompleto(true);
              return;
            }
            onEscolher(
              quando,
              recorrencia === "nenhuma"
                ? null
                : {
                    recorrencia,
                    intervalo_dias: recorrencia === "a_cada_n_dias" ? intervaloDias : null,
                    termino: termino || null,
                  },
            );
            setAberto(false);
          }}
        >
          {t("Escolher horário")}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

export function SeloDeAgendamento({
  quando,
  fuso,
  repeticao,
  onTirar,
  className,
}: {
  quando: Date;
  fuso: string;
  repeticao?: RepeticaoEscolhida | null;
  onTirar: () => void;
  className?: string;
}) {
  const t = useT();
  const rotuloDaRepeticao = useRotuloDaRepeticao();
  const tag = useTagDeIdioma();
  const rotulo = rotuloDoHorario(quando, fuso, tag);
  return (
    <span
      data-testid="selo-de-agendamento"
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 py-0.5 pl-2.5 pr-1 text-xs font-medium text-primary",
        className,
      )}
    >
      <CalendarBlank size={14} weight="regular" aria-hidden />
      {t("Agendada para {data} às {hora}").replace("{data}", rotulo.data).replace("{hora}", rotulo.hora)}
      {repeticao && repeticao.recorrencia !== "nenhuma" ? ` · ${rotuloDaRepeticao(repeticao)}` : null}
      <button
        type="button"
        onClick={onTirar}
        aria-label={t("Tirar o agendamento")}
        className="inline-flex size-6 items-center justify-center rounded-full hover:bg-primary/20"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </span>
  );
}
