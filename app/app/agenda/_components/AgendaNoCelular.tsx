"use client";

import { addDays, differenceInMinutes, format, startOfWeek } from "date-fns";

import type { Agendamento, Pessoa } from "@/components/agenda/tipos";
import { PontoDoTipo } from "@/components/agenda/PontoDoTipo";
import { corDaTrilha } from "@/components/agenda/paleta";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { diaLocalISO, partesNoFuso } from "@/lib/agenda/fuso";
import { CaretLeft, CaretRight, Plus } from "@/lib/ui/icons";
import { iniciaisDoNome } from "@/lib/ui/iniciais";

function horaNoFuso(d: Date, fuso: string): string {
  const p = partesNoFuso(d, fuso);
  return `${String(p.hora).padStart(2, "0")}:${String(p.minuto).padStart(2, "0")}`;
}

/**
 * A Agenda no CELULAR com o redesign ligado (protótipo `AgendaCelular` v49):
 * faixa de dias da semana, a lista do dia escolhido em cartões e o "+" flutuante.
 *
 * Só monta com a chave ligada, e só aparece abaixo de `md` (`md:hidden`). Os
 * dados são os mesmos da grade (`agendamentos` da semana carregada). Escolher um
 * dia move a âncora da tela; ‹ › andam uma semana; "Lista" leva ao histórico com
 * as abas, que é onde Próximos/Aguardando/Passados/Cancelados moram.
 */
export function AgendaNoCelular({
  titulo,
  ancora,
  hoje,
  fuso,
  agendamentos,
  pessoas,
  emLista,
  isolada,
  onIsolar,
  onHoje,
  onEscolherDia,
  onSemana,
  onLista,
  onAbrir,
  onNovo,
}: {
  /** O mesmo título do desktop (o título livre da organização vence). */
  titulo: string;
  ancora: Date;
  /** `yyyy-MM-dd` de hoje no fuso da organização. */
  hoje: string;
  fuso: string;
  agendamentos: Agendamento[];
  pessoas: Pessoa[];
  emLista: boolean;
  /** `null` = toda a equipe. */
  isolada: string | null;
  onIsolar: (id: string | null) => void;
  onHoje: () => void;
  onEscolherDia: (dia: Date) => void;
  onSemana: (passo: -1 | 1) => void;
  onLista: () => void;
  onAbrir: (id: string) => void;
  /** Ausente = quem lê não marca (ou não há tipo): sem "+". */
  onNovo?: () => void;
}) {
  const t = useT();
  const localeDaData = useLocaleDeData();
  const inicio = startOfWeek(ancora, { weekStartsOn: 0 });
  const dias = Array.from({ length: 7 }, (_, i) => addDays(inicio, i));
  const escolhido = format(ancora, "yyyy-MM-dd");
  const porDia = new Map<string, Agendamento[]>();
  for (const a of agendamentos) {
    const chave = diaLocalISO(new Date(a.comeca), fuso);
    porDia.set(chave, [...(porDia.get(chave) ?? []), a]);
  }
  const doDia = [...(porDia.get(escolhido) ?? [])].sort((a, b) => a.comeca.localeCompare(b.comeca));
  const resumo =
    doDia.length === 0
      ? t("Sem compromissos")
      : doDia.length === 1
        ? t("1 compromisso")
        : t("{n} compromissos").replace("{n}", String(doDia.length));
  const diaLongo = format(ancora, t("EEEE, d 'de' MMMM"), { locale: localeDaData });

  return (
    <section data-rd-agenda="celular" data-testid="agenda-no-celular" className="md:hidden">
      <div data-rd-agenda="celular-topo">
        <h1>{titulo}</h1>
        <span data-rd-agenda="celular-mes" className="first-letter:uppercase">
          {format(ancora, t("MMMM 'de' yyyy"), { locale: localeDaData })}
        </span>
        <button
          type="button"
          data-rd-agenda="botao-icone"
          aria-label={t("Semana anterior")}
          onClick={() => onSemana(-1)}
        >
          <CaretLeft size={16} weight="bold" aria-hidden />
        </button>
        <button
          type="button"
          data-rd-agenda="botao-icone"
          aria-label={t("Próxima semana")}
          onClick={() => onSemana(1)}
        >
          <CaretRight size={16} weight="bold" aria-hidden />
        </button>
        <button type="button" data-rd-agenda="botao" data-testid="celular-hoje" onClick={onHoje}>
          {t("Hoje")}
        </button>
        <button
          type="button"
          data-rd-agenda="botao"
          data-testid="celular-lista"
          aria-pressed={emLista}
          onClick={onLista}
        >
          {t("Lista")}
        </button>
      </div>

      {pessoas.length >= 2 && (
        <div data-rd-agenda="celular-filtro">
          <select
            data-rd-agenda="campo"
            data-testid="celular-filtro-de-pessoas"
            aria-label={t("Filtrar por pessoa")}
            value={isolada ?? ""}
            onChange={(e) => onIsolar(e.target.value === "" ? null : e.target.value)}
          >
            <option value="">{t("Toda a equipe")}</option>
            {pessoas.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nome}
              </option>
            ))}
          </select>
        </div>
      )}

      {!emLista && (
        <>
          <div role="tablist" aria-label={t("Dias")} data-rd-agenda="celular-dias">
            {dias.map((d) => {
              const chave = format(d, "yyyy-MM-dd");
              const ehHoje = chave === hoje;
              const sel = chave === escolhido;
              const tem = (porDia.get(chave) ?? []).length > 0;
              return (
                <button
                  key={chave}
                  type="button"
                  role="tab"
                  data-testid={`celular-dia-${chave}`}
                  aria-selected={sel}
                  data-hoje={ehHoje || undefined}
                  aria-label={`${format(d, t("EEEE, d 'de' MMMM"), { locale: localeDaData })}${ehHoje ? `, ${t("hoje")}` : ""}`}
                  onClick={() => onEscolherDia(d)}
                >
                  <span data-rd-agenda="celular-dow">
                    {ehHoje ? t("Hoje") : format(d, "EEE", { locale: localeDaData }).replace(".", "")}
                  </span>
                  <span data-rd-agenda="celular-num">{format(d, "d")}</span>
                  <span data-rd-agenda="celular-ponto" data-tem={tem || undefined} />
                </button>
              );
            })}
          </div>

          <div data-rd-agenda="celular-resumo">
            <span className="first-letter:uppercase">
              {diaLongo}
              {escolhido === hoje ? ` · ${t("hoje")}` : ""}
            </span>
            <span data-testid="celular-resumo">{resumo}</span>
          </div>

          <div data-rd-agenda="celular-lista">
            {doDia.length === 0 && (
              <div data-rd-agenda="celular-vazio">
                <span>{t("Dia livre")}</span>
                {onNovo && <span>{t("Toque em + para marcar algo neste dia.")}</span>}
              </div>
            )}
            {doDia.map((a) => {
              const pessoa = pessoas.find((p) => p.id === a.responsavelId);
              const cor = corDaTrilha(pessoa?.trilha ?? 1);
              const doGoogle = a.origem === "google_sync";
              const comeca = new Date(a.comeca);
              const minutos = Math.max(differenceInMinutes(new Date(a.termina), comeca), 0);
              return (
                <button
                  key={a.id}
                  type="button"
                  data-rd-agenda="celular-cartao"
                  data-testid={`celular-cartao-${a.id}`}
                  disabled={doGoogle}
                  onClick={doGoogle ? undefined : () => onAbrir(a.id)}
                >
                  <span data-rd-agenda="celular-hora">
                    <strong>{horaNoFuso(comeca, fuso)}</strong>
                    <span>{t("{n} min").replace("{n}", String(minutos))}</span>
                  </span>
                  <span
                    aria-hidden
                    data-rd-agenda="celular-barra"
                    style={{ backgroundColor: doGoogle ? "var(--color-border-strong)" : cor }}
                  />
                  <span data-rd-agenda="celular-corpo">
                    <PontoDoTipo agendamento={a} />
                    {a.quemSeraAtendido && (
                      <span data-rd-agenda="celular-tipo" style={doGoogle ? undefined : { color: cor }}>
                        {a.tipo ?? a.titulo}
                      </span>
                    )}
                    <span data-rd-agenda="celular-contato">{a.quemSeraAtendido ?? a.titulo}</span>
                    {pessoa && !doGoogle && (
                      <span data-rd-agenda="celular-quem">
                        <span aria-hidden data-rd-agenda="compromisso-avatar" style={{ backgroundColor: cor }}>
                          {iniciaisDoNome(pessoa.nome)}
                        </span>
                        {pessoa.nome}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          {onNovo && (
            <button
              type="button"
              data-rd-agenda="celular-novo"
              data-testid="celular-novo"
              aria-label={t("Novo agendamento")}
              onClick={onNovo}
            >
              <Plus size={26} weight="bold" aria-hidden />
            </button>
          )}
        </>
      )}
    </section>
  );
}
