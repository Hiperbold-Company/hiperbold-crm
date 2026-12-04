"use client";
/**
 * Passo 4, Quando e ritmo: "Agora" ou "Agendar" (data e horário no fuso da
 * empresa), a janela de envio do número, o ritmo e a previsão de término.
 */
import Link from "next/link";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useMarcaDaCampanha } from "@/lib/redesign/campanha";

import { dataNoFuso, horaNoFuso, instanteDoAgendamento, previsaoDoEnvio } from "../assistenteDaCampanha";
import { CampoIntervalo, CamposDeJanela, CamposDeTeto, ErroDoCampo, atributosDeErro, type PropsDosCampos } from "../SecoesDaCampanha";
import type { CenarioDaCampanha } from "../useCenarioDaCampanha";
import { VelocidadeDaCampanha } from "../VelocidadeDaCampanha";
import { Segmentado } from "./Segmentado";

const CAMPO_DATA = "quando-data";
const CAMPO_HORA = "quando-hora";

/** A janela que vale: a desta campanha, se preenchida; senão, a do número. */
export function janelaQueVale(
  campos: PropsDosCampos["campos"],
  doNumero: { inicio: number; fim: number },
): { inicio: number; fim: number } {
  const inicio = campos.janelaInicio !== "" ? Number(campos.janelaInicio) : doNumero.inicio;
  const fim = campos.janelaFim !== "" ? Number(campos.janelaFim) : doNumero.fim;
  return { inicio, fim };
}

export function PassoQuando({
  campos,
  setCampos,
  cenario,
  janelaDoNumero,
  pessoas,
  fuso,
  agora,
  erroData,
  erroHora,
}: PropsDosCampos & {
  cenario: CenarioDaCampanha;
  janelaDoNumero: { inicio: number; fim: number };
  pessoas: number | null;
  fuso: string;
  agora: Date;
  erroData: string | null;
  erroHora: string | null;
}) {
  const t = useT();
  const tag = useTagDeIdioma();
  const rd = useMarcaDaCampanha();
  const { ehOficial } = cenario;
  const { quando } = campos;
  const janela = janelaQueVale(campos, janelaDoNumero);
  const hoje = dataNoFuso(agora, fuso) ?? undefined;

  const mudarQuando = (parte: Partial<typeof quando>) =>
    setCampos((atual) => ({ ...atual, quando: { ...atual.quando, ...parte } }));

  // Aviso (não erro): horário agendado fora da janela começa na abertura seguinte.
  const horaAgendada = /^(\d{2}):\d{2}$/.exec(quando.hora);
  const h = horaAgendada ? Number(horaAgendada[1]) : null;
  const foraDaJanela =
    quando.modo === "agendado" && h !== null && janela.fim > janela.inicio && (h < janela.inicio || h >= janela.fim)
      ? h >= janela.fim
        ? "depois"
        : "antes"
      : null;

  const textoDaJanela = t("Janela de envio: das {inicio}h às {fim}h")
    .replace("{inicio}", String(janela.inicio))
    .replace("{fim}", String(janela.fim));

  return (
    <>
      <Segmentado
        rotulo={t("Quando enviar")}
        marca={rd("quando")}
        valor={quando.modo}
        onChange={(modo) => mudarQuando({ modo })}
        opcoes={[
          { valor: "agora", rotulo: t("Agora") },
          { valor: "agendado", rotulo: t("Agendar") },
        ]}
      />
      {quando.modo === "agendado" && (
        <div className="space-y-2">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="quando-data">{t("Data")}</Label>
              <Input
                id="quando-data"
                type="date"
                min={hoje}
                value={quando.data}
                onChange={(e) => mudarQuando({ data: e.target.value })}
                {...atributosDeErro(CAMPO_DATA, erroData)}
              />
              <ErroDoCampo id={CAMPO_DATA} erro={erroData} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="quando-hora">{t("Horário")}</Label>
              <Input
                id="quando-hora"
                type="time"
                step={900}
                value={quando.hora}
                onChange={(e) => mudarQuando({ hora: e.target.value })}
                {...atributosDeErro(CAMPO_HORA, erroHora)}
              />
              <ErroDoCampo id={CAMPO_HORA} erro={erroHora} />
            </div>
          </div>
          <p className="text-sm text-muted-foreground">{t("No fuso da empresa ({fuso}).").replace("{fuso}", fuso)}</p>
          {foraDaJanela && (
            <p className="text-sm text-warning-fg">
              {(foraDaJanela === "depois"
                ? t("Fora da janela de envio ({inicio}h às {fim}h): a campanha começa às {inicio}h do dia seguinte.")
                : t("Fora da janela de envio ({inicio}h às {fim}h): a campanha começa às {inicio}h.")
              )
                .replaceAll("{inicio}", String(janela.inicio))
                .replace("{fim}", String(janela.fim))}
            </p>
          )}
        </div>
      )}

      <div data-rd-campanha={rd("janela")} className="space-y-2 rounded-lg bg-surface-elevated px-3.5 py-3 text-sm">
        <p className="font-semibold">{textoDaJanela}</p>
        <p className="text-muted-foreground">
          {t("Fora dela, o envio espera a próxima abertura. A janela do número fica em")}{" "}
          <Link href="/app/connections" className="underline">
            {t("Conexões › Proteção de envio")}
          </Link>
          .
        </p>
        <details>
          <summary className="cursor-pointer font-medium">{t("Ajustar só para esta campanha")}</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <CamposDeJanela campos={campos} setCampos={setCampos} />
            <CamposDeTeto campos={campos} setCampos={setCampos} />
          </div>
        </details>
      </div>

      {ehOficial ? (
        <>
          {campos.canal && (
            <VelocidadeDaCampanha
              valor={campos.velocidade}
              onChange={(v) => setCampos((atual) => ({ ...atual, velocidade: v }))}
              ehOficial
            />
          )}
          <div data-rd-campanha={rd("previsao")} className="space-y-1 rounded-lg bg-surface-elevated px-3.5 py-3 text-sm">
            <p className="font-semibold">{t("Envio rápido, em lote")}</p>
            <p className="text-muted-foreground">
              {t("A Meta entrega os modelos aprovados em poucos minutos, dentro do limite diário do número.")}
            </p>
          </div>
        </>
      ) : (
        <>
          <CampoIntervalo campos={campos} setCampos={setCampos} cenario={cenario} />
          <Previsao campos={campos} pessoas={pessoas} janela={janela} fuso={fuso} agora={agora} tag={tag} />
        </>
      )}
    </>
  );
}

function Previsao({
  campos,
  pessoas,
  janela,
  fuso,
  agora,
  tag,
}: {
  campos: PropsDosCampos["campos"];
  pessoas: number | null;
  janela: { inicio: number; fim: number };
  fuso: string;
  agora: Date;
  tag: string;
}) {
  const t = useT();
  const rd = useMarcaDaCampanha();
  const { intervalo_segundos: intervalo, intervalo_variacao_segundos: variacao } = campos.intervalo.valores;
  if (pessoas === null || pessoas <= 0) return null;

  let frase: string;
  if (intervalo === null || !campos.intervalo.valido) {
    // Sem intervalo próprio vale o ritmo do número, que esta tela não conhece:
    // nada de hora de término inventada.
    frase = (pessoas === 1 ? t("Cerca de 1 mensagem, no ritmo do número.") : t("Cerca de {n} mensagens, no ritmo do número.")).replace(
      "{n}",
      pessoas.toLocaleString(tag),
    );
  } else {
    const inicio =
      campos.quando.modo === "agendado" ? instanteDoAgendamento(campos.quando.data, campos.quando.hora, fuso) : agora;
    const previsao = inicio
      ? previsaoDoEnvio({ pessoas, intervalo: { min: intervalo, max: intervalo + variacao }, inicio, janela, fuso })
      : null;
    if (!previsao) return null;
    if (campos.quando.modo === "agendado") {
      const data = dataNoFuso(previsao.comeca, fuso);
      const hora = horaNoFuso(previsao.comeca, fuso);
      const minutos = Math.max(1, Math.round((previsao.termina.getTime() - previsao.comeca.getTime()) / 60_000));
      const duracao =
        minutos < 60
          ? t("{n} min").replace("{n}", String(minutos))
          : t("{n} h").replace("{n}", String(Math.round(minutos / 60)));
      const [, mes, dia] = (data ?? "--").split("-");
      frase = t("Começa em {data} às {hora} e leva cerca de {duracao}.")
        .replace("{data}", `${dia}/${mes}`)
        .replace("{hora}", hora ?? "")
        .replace("{duracao}", duracao);
    } else {
      let diaDaSemana = "";
      try {
        diaDaSemana = new Intl.DateTimeFormat(tag, { weekday: "short", timeZone: fuso })
          .format(previsao.termina)
          .replace(/\.$/, "");
      } catch {
        // Fuso ou idioma desconhecido: fica só a hora.
      }
      frase = t("Começa agora e termina por volta de {quando}.").replace(
        "{quando}",
        [diaDaSemana, horaNoFuso(previsao.termina, fuso) ?? ""].filter(Boolean).join(", "),
      );
    }
  }

  return (
    <p data-rd-campanha={rd("previsao")} className="rounded-lg bg-accent-500/10 px-3.5 py-3 text-sm font-semibold">
      {frase}
    </p>
  );
}
