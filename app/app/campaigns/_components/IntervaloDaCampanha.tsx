"use client";
/**
 * O intervalo entre mensagens da campanha por número não oficial: "de X a Y
 * minutos". Cada mensagem espera um tempo sorteado nessa faixa.
 *
 * A tela fala em MINUTOS (o envio gradual roda uma vez por minuto; faixa em
 * segundos não mudaria nada), o banco guarda SEGUNDOS: `intervalo_segundos` = X·60
 * e `intervalo_variacao_segundos` = (Y−X)·60. Os dois campos vazios = a campanha
 * herda o ritmo do número, como sempre foi.
 */
import { useState } from "react";

import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDaCampanha } from "@/lib/redesign/campanha";

export interface ValoresDoIntervalo {
  intervalo_segundos: number | null;
  intervalo_variacao_segundos: number;
}

interface Props {
  intervaloSegundos: number | null;
  variacaoSegundos: number;
  onChange: (valores: ValoresDoIntervalo, valido: boolean) => void;
}

type Problema = "minimo" | "ordem" | null;

const emMinutos = (segundos: number) => String(Math.round((segundos / 60) * 100) / 100);

function calcular(de: string, ate: string): { valores: ValoresDoIntervalo; problema: Problema } {
  const vazio = { intervalo_segundos: null, intervalo_variacao_segundos: 0 };
  if (de.trim() === "" && ate.trim() === "") return { valores: vazio, problema: null };
  const x = de.trim() === "" ? NaN : Number(de);
  // Só o primeiro número = intervalo fixo (Y = X).
  const y = ate.trim() === "" ? x : Number(ate);
  if (!Number.isFinite(x) || x < 1 || !Number.isFinite(y)) return { valores: vazio, problema: "minimo" };
  if (y < x) return { valores: vazio, problema: "ordem" };
  return {
    valores: {
      intervalo_segundos: Math.round(x * 60),
      intervalo_variacao_segundos: Math.round((y - x) * 60),
    },
    problema: null,
  };
}

export function IntervaloDaCampanha({ intervaloSegundos, variacaoSegundos, onChange }: Props) {
  const t = useT();
  const rd = useMarcaDaCampanha();
  const [de, setDe] = useState(intervaloSegundos === null ? "" : emMinutos(intervaloSegundos));
  const [ate, setAte] = useState(
    intervaloSegundos === null ? "" : emMinutos(intervaloSegundos + variacaoSegundos),
  );
  const { problema } = calcular(de, ate);

  function mudar(novoDe: string, novoAte: string) {
    setDe(novoDe);
    setAte(novoAte);
    const r = calcular(novoDe, novoAte);
    onChange(r.valores, r.problema === null);
  }

  const erroNoPrimeiro = problema === "minimo";
  const erroNoSegundo = problema === "ordem";
  const mensagem =
    problema === "minimo"
      ? t("O mínimo é 1 minuto.")
      : problema === "ordem"
        ? t("O segundo número precisa ser maior ou igual ao primeiro.")
        : null;

  const campo = (
    id: string,
    valor: string,
    rotulo: string,
    invalido: boolean,
    aoMudar: (v: string) => void,
  ) => (
    <Input
      key={id}
      id={id}
      type="number"
      min={1}
      className="h-11 w-20 sm:h-9"
      data-rd-campanha={rd("intervalo-campo")}
      value={valor}
      aria-label={rotulo}
      aria-invalid={invalido || undefined}
      aria-describedby={mensagem && invalido ? "intervalo-erro" : "intervalo-ajuda"}
      onChange={(e) => aoMudar(e.target.value)}
    />
  );

  // A frase inteira é UMA chave de tradução: cada idioma põe os campos onde a gramática pede.
  const partes = t("Intervalo entre mensagens: de {de} a {ate} minutos").split(/(\{de\}|\{ate\})/);

  return (
    <div className="space-y-2" data-rd-campanha={rd("intervalo")}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {partes.map((parte, i) =>
          parte === "{de}" ? (
            campo("intervalo-de", de, t("Intervalo mínimo, em minutos"), erroNoPrimeiro, (v) => mudar(v, ate))
          ) : parte === "{ate}" ? (
            campo("intervalo-ate", ate, t("Intervalo máximo, em minutos"), erroNoSegundo, (v) => mudar(de, v))
          ) : (
            <span key={i}>{parte}</span>
          ),
        )}
      </div>
      <p id="intervalo-ajuda" className="text-sm text-muted-foreground" data-rd-campanha={rd("intervalo-ajuda")}>
        {t("Cada mensagem espera um tempo sorteado nessa faixa. Mínimo de 1 minuto.")}
      </p>
      {mensagem && (
        <p id="intervalo-erro" role="alert" className="text-sm text-error-fg">
          {mensagem}
        </p>
      )}
    </div>
  );
}
