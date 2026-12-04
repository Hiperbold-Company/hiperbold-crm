"use client";
/**
 * "Agendar" no detalhe da campanha: data e horário no fuso da ORGANIZAÇÃO, com a
 * mesma régua do assistente (`errosDoAgendamento`: de hoje em diante, e hoje só
 * com 15 minutos de antecedência). Quem grava é a ação `agendar`, que recebe o
 * instante UTC (`instanteDoAgendamento`).
 */
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";

import { dataNoFuso, errosDoAgendamento, horaNoFuso, instanteDoAgendamento } from "../_components/assistenteDaCampanha";

export function DialogoAgendarCampanha({
  fuso,
  enviando,
  onAgendar,
  onFechar,
}: {
  fuso: string;
  enviando: boolean;
  /** Recebe o instante em ISO (UTC). */
  onAgendar: (scheduledAt: string) => void;
  onFechar: () => void;
}) {
  const t = useT();
  const [data, setData] = useState("");
  const [hora, setHora] = useState("");
  const [tentou, setTentou] = useState(false);
  const hoje = dataNoFuso(new Date(), fuso) ?? undefined;
  const erros = tentou ? errosDoAgendamento(data, hora, new Date(), fuso) : {};

  function agendar() {
    setTentou(true);
    const e = errosDoAgendamento(data, hora, new Date(), fuso);
    if (e.quando_data || e.quando_hora) return;
    const instante = instanteDoAgendamento(data, hora, fuso);
    if (instante) onAgendar(instante.toISOString());
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !enviando && onFechar()}>
      <DialogContent data-testid="dialogo-agendar-campanha">
        <DialogHeader>
          <DialogTitle>{t("Agendar campanha")}</DialogTitle>
          <DialogDescription>
            {t("A campanha começa sozinha na data e no horário escolhidos (fuso da empresa: {fuso}).").replace(
              "{fuso}",
              fuso,
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4 sm:grid-cols-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            agendar();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="agendar-data">{t("Data")}</Label>
            <Input
              id="agendar-data"
              type="date"
              min={hoje}
              value={data}
              onChange={(e) => setData(e.target.value)}
              aria-invalid={erros.quando_data ? true : undefined}
              aria-describedby={erros.quando_data ? "agendar-data-erro" : undefined}
            />
            {erros.quando_data && (
              <p id="agendar-data-erro" className="text-sm text-error-fg">
                {t("Escolha uma data de hoje em diante.")}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agendar-hora">{t("Horário")}</Label>
            <Input
              id="agendar-hora"
              type="time"
              step={900}
              value={hora}
              onChange={(e) => setHora(e.target.value)}
              aria-invalid={erros.quando_hora ? true : undefined}
              aria-describedby={erros.quando_hora ? "agendar-hora-erro" : undefined}
            />
            {erros.quando_hora && (
              <p id="agendar-hora-erro" className="text-sm text-error-fg">
                {t("Escolha um horário com pelo menos 15 minutos de antecedência.")}
              </p>
            )}
          </div>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onFechar} disabled={enviando}>
              {t("Voltar")}
            </Button>
            <Button type="submit" disabled={enviando}>
              {enviando ? t("Agendando…") : t("Confirmar agendamento")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Agendada para dd/mm às HH:MM", no fuso da organização. */
export function textoDoAgendamento(scheduledAt: string, fuso: string, t: (s: string) => string): string | null {
  const instante = new Date(scheduledAt);
  if (Number.isNaN(instante.getTime())) return null;
  const data = dataNoFuso(instante, fuso);
  const hora = horaNoFuso(instante, fuso);
  if (!data || !hora) return null;
  const [, mes, dia] = data.split("-");
  return t("Agendada para {data} às {hora}").replace("{data}", `${dia}/${mes}`).replace("{hora}", hora);
}
