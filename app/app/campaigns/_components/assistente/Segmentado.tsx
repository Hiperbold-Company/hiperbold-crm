"use client";
/**
 * Escolha segmentada (radiogroup) do assistente: "Por etiquetas / Por etapa /
 * Uma lista" no Público e "Agora / Agendar" no Quando. As setas só MOVEM o foco
 * entre as opções; quem troca é Espaço/Enter (ou o clique). Trocar aqui pode
 * limpar critérios (com confirmação), e uma seta não pode disparar isso sem a
 * pessoa pedir. Só a opção marcada recebe o Tab.
 */
import { useRef } from "react";

import { cn } from "@/lib/utils";

export interface OpcaoDoSegmentado<V extends string> {
  valor: V;
  rotulo: string;
}

export function Segmentado<V extends string>({
  rotulo,
  opcoes,
  valor,
  onChange,
  marca,
  disabled = false,
}: {
  rotulo: string;
  opcoes: OpcaoDoSegmentado<V>[];
  valor: V;
  onChange: (valor: V) => void;
  marca?: string;
  disabled?: boolean;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  function aoTeclar(e: React.KeyboardEvent, i: number) {
    const passo = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (passo === 0) return;
    e.preventDefault();
    const proximo = (i + passo + opcoes.length) % opcoes.length;
    refs.current[proximo]?.focus();
  }

  return (
    <div
      role="radiogroup"
      aria-label={rotulo}
      data-rd-campanha={marca}
      className="flex max-w-full gap-1 overflow-x-auto rounded-lg border border-border p-1"
    >
      {opcoes.map((o, i) => {
        const marcado = o.valor === valor;
        return (
          <button
            key={o.valor}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={marcado}
            tabIndex={marcado ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(o.valor)}
            onKeyDown={(e) => aoTeclar(e, i)}
            className={cn(
              "min-h-9 shrink-0 rounded-md px-3 text-sm whitespace-nowrap",
              marcado ? "bg-accent-500/10 font-medium text-foreground" : "text-muted-foreground hover:bg-surface-elevated",
            )}
          >
            {o.rotulo}
          </button>
        );
      })}
    </div>
  );
}
