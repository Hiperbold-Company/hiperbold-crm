"use client";
/**
 * Passo 5, Revisar: uma linha por item, cada uma com "Alterar" voltando ao
 * passo dela.
 */
import { channelLabel } from "@/hooks/channels/useChannelSessions";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDaCampanha } from "@/lib/redesign/campanha";

import { dataCurtaNoFuso, horaNoFuso, instanteDoAgendamento, type PassoDoAssistente } from "../assistenteDaCampanha";
import type { CamposDaCampanha } from "../camposDaCampanha";
import type { CenarioDaCampanha } from "../useCenarioDaCampanha";
import type { ModoDoPublico } from "./publicoDoAssistente";
import { escolhidosDaLista } from "./publicoDoAssistente";

export function ResumoDoAssistente({
  campos,
  cenario,
  modo,
  pessoas,
  contagemFalhou = false,
  urlDaImagem,
  fuso,
  agora,
  podeAlterar = () => true,
  onAlterar,
}: {
  campos: CamposDaCampanha;
  cenario: CenarioDaCampanha;
  modo: ModoDoPublico;
  pessoas: number | null;
  /** A contagem falhou: não fica "Contando…" para sempre. */
  contagemFalhou?: boolean;
  urlDaImagem: string | null;
  fuso: string;
  agora: Date;
  /** O passo ainda aceita mudança? (preparada: só o Quando) */
  podeAlterar?: (passo: PassoDoAssistente) => boolean;
  onAlterar: (passo: PassoDoAssistente) => void;
}) {
  const t = useT();
  const tag = useTagDeIdioma();
  const rd = useMarcaDaCampanha();
  const { ehOficial, todosOsCanais, podeTerImagem } = cenario;
  const numero = todosOsCanais.find((c) => c.id === campos.canal);

  const publico =
    modo === "lista"
      ? escolhidosDaLista(campos).length === 1
        ? t("1 contato escolhido")
        : t("{n} contatos escolhidos").replace("{n}", escolhidosDaLista(campos).length.toLocaleString(tag))
      : modo === "etapa"
        ? t("Por etapa do funil")
        : t("Por etiquetas");
  const quantas =
    pessoas === null
      ? contagemFalhou
        ? t("não foi possível contar agora")
        : t("Contando…")
      : pessoas === 1
        ? t("Cerca de 1 pessoa")
        : t("Cerca de {n} pessoas").replace("{n}", pessoas.toLocaleString(tag));

  let quando = t("Agora, logo depois de preparar");
  if (campos.quando.modo === "agendado") {
    const instante = instanteDoAgendamento(campos.quando.data, campos.quando.hora, fuso);
    const hora = instante ? horaNoFuso(instante, fuso) : null;
    if (instante && hora) {
      quando = t("Agendada para {data} às {hora}")
        .replace("{data}", dataCurtaNoFuso(instante, fuso, tag, agora))
        .replace("{hora}", hora);
    }
  }

  const { intervalo_segundos: intervalo, intervalo_variacao_segundos: variacao } = campos.intervalo.valores;
  const ritmo = ehOficial
    ? campos.velocidade === "rapida"
      ? t("Envio rápido, em lote")
      : t("Envio gradual")
    : intervalo === null
      ? t("No ritmo do número")
      : t("Uma mensagem a cada {de} a {ate} min")
          .replace("{de}", minutos(intervalo, tag))
          .replace("{ate}", minutos(intervalo + variacao, tag));

  const linhas: { passo: PassoDoAssistente; rotulo: string; valor: React.ReactNode }[] = [
    { passo: 1, rotulo: t("Tipo"), valor: ehOficial ? t("API Oficial") : t("API não oficial") },
    { passo: 1, rotulo: t("Nome"), valor: campos.nome },
    { passo: 1, rotulo: t("Número que envia"), valor: numero ? channelLabel(numero, t) : "" },
    { passo: 2, rotulo: t("Público"), valor: `${publico} · ${quantas}` },
    {
      passo: 2,
      rotulo: t("Base legal"),
      valor:
        campos.baseLegal === "consent"
          ? t("Consentimento")
          : `${t("Interesse legítimo")} (${campos.liaRef.trim()})`,
    },
    {
      passo: 3,
      rotulo: t("Mensagem"),
      valor: (
        <span className="flex items-start gap-2">
          {podeTerImagem && urlDaImagem && (
            // eslint-disable-next-line @next/next/no-img-element -- miniatura local (blob) ou assinada
            <img src={urlDaImagem} alt="" className="size-10 shrink-0 rounded-md object-cover" />
          )}
          <span className="line-clamp-2 whitespace-pre-wrap">
            {ehOficial ? (campos.modelo?.name ?? "") : campos.texto.trim()}
          </span>
        </span>
      ),
    },
    { passo: 4, rotulo: t("Quando"), valor: quando },
    { passo: 4, rotulo: t("Ritmo"), valor: ritmo },
    {
      passo: 2,
      rotulo: t("Depois que responderem"),
      valor: campos.funil || campos.agente ? t("Funil ou agente escolhidos nesta campanha") : t("Padrão: funil do número, agente publicado"),
    },
  ];

  return (
    <dl data-rd-campanha={rd("resumo")} className="divide-y divide-border rounded-xl border border-border">
      {linhas.map((l) => (
        <div
          key={l.rotulo}
          data-rd-campanha={rd("resumo-linha")}
          className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-start sm:gap-3"
        >
          <dt className="text-sm text-muted-foreground sm:w-[150px] sm:shrink-0">{l.rotulo}</dt>
          <dd className="flex min-w-0 flex-1 items-start justify-between gap-3">
            <span className="min-w-0 text-sm font-semibold">{l.valor}</span>
            <button
              type="button"
              className="shrink-0 text-sm text-accent-600 underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:text-muted-foreground disabled:no-underline"
              aria-label={t("Alterar {item}").replace("{item}", l.rotulo)}
              disabled={!podeAlterar(l.passo)}
              onClick={() => onAlterar(l.passo)}
            >
              {t("Alterar")}
            </button>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function minutos(segundos: number, tag: string): string {
  return (Math.round((segundos / 60) * 100) / 100).toLocaleString(tag);
}
