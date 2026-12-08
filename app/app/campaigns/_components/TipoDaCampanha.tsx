"use client";
/**
 * "Por onde enviar": o tipo da campanha, em dois cartões (radiogroup).
 *
 * O tipo não é uma coluna: é o modo do número (`modoDeCampanhaDoCanal`) —
 * oficial = modelo aprovado, não oficial = texto livre. A tela só filtra a lista
 * de números por ele; quem decide continua sendo a capability do canal.
 */
import Link from "next/link";
import { useRef, type ReactNode } from "react";

import { useT } from "@/hooks/i18n/useT";
import { modoDeCampanhaDoCanal } from "@/lib/channels/capabilities";
import { useMarcaDaCampanha } from "@/lib/redesign/campanha";
import { PlugsConnected, ShieldCheck } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

export type TipoDeCampanha = "oficial" | "nao_oficial";

/** O tipo do número, pelo provider. `null` = não carrega campanha (rede social, provider desconhecido). */
export function tipoDoProvider(provider: string | null | undefined): TipoDeCampanha | null {
  const modo = modoDeCampanhaDoCanal(provider);
  if (modo === "template") return "oficial";
  if (modo === "text") return "nao_oficial";
  return null;
}

interface Props {
  /** `null` = nada escolhido ainda (o assistente pede a escolha): nenhum cartão marcado. */
  valor: TipoDeCampanha | null;
  contagem: { oficial: number; naoOficial: number };
  /** Fora do rascunho o tipo não muda. */
  travado?: boolean;
  onChange: (tipo: TipoDeCampanha) => void;
  /** Conteúdo extra no fim de cada cartão (as listas "Conexões" e "Regras" do assistente). */
  detalhes?: (tipo: TipoDeCampanha) => ReactNode;
}

export function TipoDaCampanha({ valor, contagem, travado = false, onChange, detalhes }: Props) {
  const t = useT();
  const rd = useMarcaDaCampanha();
  const refs = useRef<Record<TipoDeCampanha, HTMLDivElement | null>>({ oficial: null, nao_oficial: null });

  const cartoes: {
    tipo: TipoDeCampanha;
    titulo: string;
    texto: string;
    quantos: number;
    Icone: typeof ShieldCheck;
  }[] = [
    {
      tipo: "oficial",
      titulo: t("API Oficial"),
      texto: t("Modelos aprovados pela Meta. Envio rápido ou gradual."),
      quantos: contagem.oficial,
      Icone: ShieldCheck,
    },
    {
      tipo: "nao_oficial",
      titulo: t("API não oficial"),
      texto: t("Texto livre pelo número conectado por QR Code. Envio gradual, com intervalo."),
      quantos: contagem.naoOficial,
      Icone: PlugsConnected,
    },
  ];

  const desabilitado = (tipo: TipoDeCampanha, quantos: number) =>
    tipo !== valor && (travado || quantos === 0);

  function escolher(tipo: TipoDeCampanha, quantos: number) {
    if (tipo === valor || desabilitado(tipo, quantos)) return;
    onChange(tipo);
  }

  function aoTeclar(e: React.KeyboardEvent, indice: number) {
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    const outro = cartoes[1 - indice]!;
    if (desabilitado(outro.tipo, outro.quantos)) return;
    onChange(outro.tipo);
    refs.current[outro.tipo]?.focus();
  }

  return (
    <div className="space-y-2">
      <div role="radiogroup" aria-label={t("Por onde enviar")} data-rd-campanha={rd("tipo")} className="grid gap-3 sm:grid-cols-2">
        {cartoes.map((c, i) => {
          const marcado = c.tipo === valor;
          const off = desabilitado(c.tipo, c.quantos);
          return (
            <div
              key={c.tipo}
              ref={(el) => {
                refs.current[c.tipo] = el;
              }}
              role="radio"
              data-rd-campanha={rd("tipo-cartao")}
              aria-checked={marcado}
              aria-disabled={off || undefined}
              // Nada escolhido: o primeiro cartão recebe o Tab.
              tabIndex={marcado || (valor === null && i === 0) ? 0 : -1}
              onClick={() => escolher(c.tipo, c.quantos)}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  escolher(c.tipo, c.quantos);
                } else aoTeclar(e, i);
              }}
              className={cn(
                "relative flex min-h-[72px] items-start gap-3 rounded-lg border p-3 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-accent-500",
                marcado ? "border-[1.5px] border-accent-500 bg-accent-500/5" : "border-border",
                off ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-surface-elevated",
              )}
            >
              <c.Icone size={22} aria-hidden className="mt-0.5 shrink-0" data-rd-campanha={rd("tipo-icone")} />
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium" data-rd-campanha={rd("tipo-titulo")}>
                  {c.titulo}
                </p>
                <p className="text-sm text-muted-foreground" data-rd-campanha={rd("tipo-texto")}>
                  {c.texto}
                </p>
                {c.quantos === 0 ? (
                  <p className="text-xs text-warning-fg" data-rd-campanha={rd("tipo-rodape")}>
                    {t("Nenhum número conectado")}{" "}
                    <Link href="/app/connections" className="underline" onClick={(e) => e.stopPropagation()}>
                      {t("Conectar")}
                    </Link>
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground" data-rd-campanha={rd("tipo-rodape")}>
                    {c.quantos === 1 ? t("1 número") : t("{n} números").replace("{n}", String(c.quantos))}
                  </p>
                )}
                {detalhes?.(c.tipo)}
              </div>
            </div>
          );
        })}
      </div>
      {travado && (
        <p className="text-sm text-muted-foreground" data-rd-campanha={rd("tipo-travado")}>
          {t("O tipo não muda depois que a campanha sai do rascunho.")}
        </p>
      )}
    </div>
  );
}
