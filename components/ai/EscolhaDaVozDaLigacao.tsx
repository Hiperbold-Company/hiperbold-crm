"use client";
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { usePreviaDeVoz } from "@/hooks/ai/usePreviaDeVoz";
import { useT } from "@/hooks/i18n/useT";
import {
  AGENT_VOICE_MODEL_OPTIONS,
  AGENT_VOICE_OPTIONS,
  type AgentVoice,
  type AgentVoiceModel,
} from "@/lib/ai/guardrails-schema";
import { rotuloDaVoz, rotuloDoModeloDeVoz } from "@/lib/ai/voz/rotulos";
import { ApiError } from "@/lib/api/types";
import { CircleNotch, Play, StopCircle, Warning } from "@/lib/ui/icons";

const ROTA_DA_PREVIA = "/api/v1/ai/voz/preview-realtime";

/**
 * Seletor do modelo de voz da ligação. Mostra o nome amigável
 * (`lib/ai/voz/rotulos.ts`) e grava o código do provedor.
 */
export function SeletorDoModeloDeVoz({
  value,
  onChange,
  disabled,
}: {
  value: AgentVoiceModel;
  onChange: (v: AgentVoiceModel) => void;
  disabled?: boolean;
}) {
  const t = useT();
  return (
    <div className="space-y-1">
      <Label htmlFor="voz_modelo">{t("Modelo de voz")}</Label>
      <Select value={value} onValueChange={(v) => onChange(v as AgentVoiceModel)} disabled={disabled}>
        <SelectTrigger id="voz_modelo">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {AGENT_VOICE_MODEL_OPTIONS.map((m) => (
            <SelectItem key={m} value={m}>
              {rotuloDoModeloDeVoz(m)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/**
 * Seletor da voz da ligação com o botão "Ouvir": nome amigável na tela, código
 * gravado, e a prévia pedida a `preview-realtime` com a voz escolhida.
 */
export function SeletorDaVozDaLigacao({
  value,
  onChange,
  disabled,
}: {
  value: AgentVoice | "" | undefined;
  onChange: (v: AgentVoice) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const { audioRef, eventosDoAudio, gerando, tocando, ouvir: pedirPrevia, parar } = usePreviaDeVoz();
  const [erro, setErro] = React.useState<string | null>(null);
  const semVoz = !value;

  async function ouvir() {
    if (!value) return;
    setErro(null);
    try {
      await pedirPrevia(ROTA_DA_PREVIA, { voice: value });
    } catch (err) {
      // A rota já devolve a frase pronta e traduzida (limite, orçamento,
      // credencial); qualquer outra falha vira a frase genérica.
      setErro(err instanceof ApiError && err.message !== err.code ? err.message : t("Não consegui gerar a prévia agora. Tente de novo."));
    }
  }

  const rotuloDoBotao = gerando
    ? t("Gerando a prévia da voz")
    : tocando
      ? t("Parar a prévia da voz")
      : t("Ouvir a voz escolhida");

  return (
    <div className="space-y-1">
      <Label htmlFor="voz_da_ligacao">{t("Voz")}</Label>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Select
            value={value || undefined}
            onValueChange={(v) => {
              parar();
              setErro(null);
              onChange(v as AgentVoice);
            }}
            disabled={disabled}
          >
            <SelectTrigger id="voz_da_ligacao">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AGENT_VOICE_OPTIONS.map((v) => (
                <SelectItem key={v} value={v}>
                  {rotuloDaVoz(v)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-w-28 shrink-0"
          aria-label={rotuloDoBotao}
          aria-busy={gerando}
          title={rotuloDoBotao}
          disabled={semVoz || gerando}
          onClick={() => (tocando ? parar() : void ouvir())}
          data-testid="voz-ligacao-ouvir"
        >
          {gerando ? (
            <CircleNotch className="animate-spin" aria-hidden />
          ) : tocando ? (
            <StopCircle aria-hidden />
          ) : (
            <Play aria-hidden />
          )}
          <span>{gerando ? t("Gerando…") : tocando ? t("Parar") : t("Ouvir")}</span>
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {t("A prévia usa a mesma voz, mas na ligação ela pode soar um pouco diferente.")}
      </p>
      {erro !== null && (
        <p className="flex items-start gap-1.5 text-xs text-destructive" role="alert" data-testid="voz-ligacao-erro">
          <Warning className="mt-px size-3.5 shrink-0" aria-hidden />
          {erro}
        </p>
      )}
      <audio ref={audioRef} {...eventosDoAudio} data-testid="voz-ligacao-audio" />
    </div>
  );
}
