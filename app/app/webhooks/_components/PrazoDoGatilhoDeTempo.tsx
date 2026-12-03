"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";
import { DIAS_MAX, DIAS_MIN, HORAS_MAX, HORAS_MIN, type DirecaoDoSilencio } from "@/lib/automation/gatilhos-de-tempo";
import {
  MENSAGEM_DA_FAIXA_DE_HORAS,
  horasForaDaFaixa,
  prazoAoTrocarUnidade,
  unidadeEfetiva,
  unidadeEscolhivel,
  type UnidadeDoPrazo,
} from "@/lib/automation/prazo-do-silencio";

/**
 * O prazo dos gatilhos de tempo ("Depois de"), o MESMO no editor de Regras e no
 * desenho da automação (fase 15). No silêncio do cliente o número tem ao lado o
 * seletor Horas | Dias (12 a 72 horas, ou dias); nas outras direções e na etapa
 * parada, o sufixo fixo "dias". Com a chave do redesign ligada o seletor ganha
 * `data-rd-regras="unidade"` e vira o segmentado do v2; desligada, dois botões
 * do shadcn.
 */
export function PrazoDoGatilhoDeTempo(props: {
  id: string;
  evento: string;
  direcao: DirecaoDoSilencio;
  valor: string;
  unidade: UnidadeDoPrazo | undefined;
  onChange: (prazo: { valor: string; unidade: UnidadeDoPrazo }) => void;
  /** A direção acabou de trocar com o prazo em horas e a tela converteu para dias. */
  convertido?: boolean;
}) {
  const t = useT();
  const redesign = useRedesign();
  const escolhivel = unidadeEscolhivel(props.evento, props.direcao);
  const unidade = unidadeEfetiva(props.evento, props.direcao, props.unidade);
  const horas = unidade === "horas";
  const foraDaFaixa = horas && horasForaDaFaixa(props.valor);
  const ajudaId = `${props.id}-ajuda`;
  const erroId = `${props.id}-erro`;
  /** Horas → Dias pelo seletor converteu o número: mostra o aviso até a próxima edição. */
  const [convertidoPelaUnidade, setConvertidoPelaUnidade] = useState(false);

  function trocarUnidade(para: UnidadeDoPrazo) {
    const prazo = prazoAoTrocarUnidade(props.valor, unidade, para);
    setConvertidoPelaUnidade(prazo.convertido);
    props.onChange({ valor: prazo.valor, unidade: prazo.unidade });
  }

  return (
    <div className="space-y-1">
      <Label htmlFor={props.id}>{t("Depois de")}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={props.id}
          className="w-24"
          type="number"
          inputMode="numeric"
          value={props.valor}
          min={horas ? HORAS_MIN : DIAS_MIN}
          max={horas ? HORAS_MAX : DIAS_MAX}
          aria-invalid={foraDaFaixa || undefined}
          aria-describedby={horas ? (foraDaFaixa ? `${ajudaId} ${erroId}` : ajudaId) : undefined}
          onChange={(e) => {
            setConvertidoPelaUnidade(false);
            props.onChange({ valor: e.target.value, unidade });
          }}
        />
        {escolhivel ? (
          <div
            role="group"
            aria-label={t("Unidade")}
            data-rd-regras={redesign ? "unidade" : undefined}
            className="inline-flex rounded-md border border-border"
          >
            <Button
              type="button"
              size="sm"
              variant={horas ? "secondary" : "ghost"}
              aria-pressed={horas}
              onClick={() => trocarUnidade("horas")}
            >
              {t("Horas")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={horas ? "ghost" : "secondary"}
              aria-pressed={!horas}
              onClick={() => trocarUnidade("dias")}
            >
              {t("Dias")}
            </Button>
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">{t("dias")}</span>
        )}
      </div>
      {horas ? (
        <p id={ajudaId} className="text-xs text-muted-foreground">
          {t("De 12 a 72 horas, contadas da última mensagem do cliente.")}
        </p>
      ) : null}
      {foraDaFaixa ? (
        <p id={erroId} role="alert" className="text-xs text-destructive">
          {t(MENSAGEM_DA_FAIXA_DE_HORAS)}
        </p>
      ) : null}
      {convertidoPelaUnidade && !horas ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("Convertido para dias, arredondando para cima.")}
        </p>
      ) : null}
      {props.convertido && !convertidoPelaUnidade && !horas ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("Nessa direção, o prazo só conta em dias.")}
        </p>
      ) : null}
    </div>
  );
}
