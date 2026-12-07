"use client";

/**
 * Editor do preço em USD de um plano (D-253): três campos em dólar (vazio = sem
 * preço nesse ciclo). Grava pela ação `definirPrecoEmDolar`.
 */
import { useState, useTransition } from "react";

import { definirPrecoEmDolar } from "@/app/actions/admin/precoEmDolar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";

function emDolares(c: number | null): string {
  return c === null ? "" : (c / 100).toFixed(2);
}

function emCentavos(v: string): number | null | "invalido" {
  const limpo = v.trim().replace(",", ".");
  if (limpo === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(limpo)) return "invalido";
  const c = Math.round(Number(limpo) * 100);
  return c > 0 ? c : "invalido";
}

export function PrecoEmDolar(p: { planCode: string; mensal: number | null; semestral: number | null; anual: number | null }) {
  const t = useT();
  const [valores, setValores] = useState({ mensal: emDolares(p.mensal), semestral: emDolares(p.semestral), anual: emDolares(p.anual) });
  const [recado, setRecado] = useState<string | null>(null);
  const [pendente, iniciar] = useTransition();

  function salvar() {
    const mensal = emCentavos(valores.mensal);
    const semestral = emCentavos(valores.semestral);
    const anual = emCentavos(valores.anual);
    if (mensal === "invalido" || semestral === "invalido" || anual === "invalido") {
      setRecado(t("Valores inválidos. Use dólares com até 2 casas, maiores que zero, ou deixe vazio."));
      return;
    }
    iniciar(async () => {
      const r = await definirPrecoEmDolar({ planCode: p.planCode, mensal, semestral, anual });
      setRecado(r.ok ? t("Preço em dólar salvo.") : t(r.error));
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-1">
      {(["mensal", "semestral", "anual"] as const).map((c) => (
        <Input
          key={c}
          aria-label={t(c === "mensal" ? "Preço mensal em USD" : c === "semestral" ? "Preço semestral em USD" : "Preço anual em USD")}
          placeholder={t(c === "mensal" ? "mensal" : c === "semestral" ? "semestral" : "anual")}
          inputMode="decimal"
          className="h-8 w-24"
          value={valores[c]}
          onChange={(e) => setValores((v) => ({ ...v, [c]: e.target.value }))}
        />
      ))}
      <Button size="sm" variant="secondary" disabled={pendente} onClick={salvar}>
        {t("Salvar USD")}
      </Button>
      {recado && <span className="text-xs text-muted-foreground">{recado}</span>}
    </div>
  );
}
