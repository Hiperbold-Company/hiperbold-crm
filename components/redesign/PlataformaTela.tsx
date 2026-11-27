"use client";
/**
 * PADRÃO DE LISTA DA PLATAFORMA (`/admin/*`) NO V49 — cabeçalho de ponta a ponta
 * (título + subtítulo à esquerda, KPIs pequenos à direita, ação no topo), faixa
 * de busca com lupa, chips com contador e "N de N", e o corpo logo abaixo.
 *
 * Diferente de `ListaPadrao`, esta peça NÃO guarda estado nem filtra: as telas
 * de `/admin` filtram no servidor ou têm componentes próprios. Ela só desenha a
 * moldura. Só é montada com o redesign ligado (a tela decide); regras de CSS no
 * bloco "Onda 7 E listas2" de `app/globals.css`.
 */
import type { ReactNode } from "react";

import { useT } from "@/hooks/i18n/useT";

export interface KpiDaPlataforma {
  rotulo: string;
  valor: string;
}

export function PlataformaTela({
  titulo,
  subtitulo,
  kpis,
  acoes,
  barra,
  children,
}: {
  titulo: string;
  subtitulo?: string;
  kpis?: KpiDaPlataforma[];
  acoes?: ReactNode;
  /** Faixa abaixo do título, dentro da faixa branca (busca, chips, filtros). */
  barra?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <div data-rd-plataforma="faixa-tela">
      <header data-rd-plataforma="faixa-cabecalho">
        <div data-rd-plataforma="faixa-topo">
          <div data-rd-plataforma="faixa-titulo">
            <h1>{titulo}</h1>
            {subtitulo ? <p>{subtitulo}</p> : null}
          </div>
          {kpis && kpis.length > 0 ? (
            <ul aria-label={t("Resumo")} data-rd-plataforma="kpis">
              {kpis.map((k) => (
                <li key={k.rotulo}>
                  <strong>{k.valor}</strong>
                  <span>{k.rotulo}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {acoes ? <div data-rd-plataforma="faixa-acoes">{acoes}</div> : null}
        </div>
        {barra}
      </header>
      <div data-rd-plataforma="faixa-corpo">{children}</div>
    </div>
  );
}

export interface ChipDaPlataforma {
  id: string;
  rotulo: string;
  contagem?: number;
}

/** Busca com lupa + chips com contador + "N de N". Controlada pela tela. */
export function PlataformaBusca({
  placeholder,
  valor,
  onChange,
  chips,
  ativo,
  onChip,
  contador,
}: {
  placeholder: string;
  valor: string;
  onChange: (v: string) => void;
  chips?: ChipDaPlataforma[];
  ativo?: string;
  onChip?: (id: string) => void;
  contador?: string;
}) {
  return (
    <div data-rd-plataforma="busca-linha">
      <span data-rd-plataforma="busca-campo" data-rd-lupa="campo">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input
          type="search"
          aria-label={placeholder}
          placeholder={placeholder}
          value={valor}
          onChange={(e) => onChange(e.target.value)}
        />
      </span>
      {chips && chips.length > 0 ? (
        <div data-rd-plataforma="chips">
          {chips.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={c.id === ativo}
              data-rd-plataforma="chip"
              onClick={() => onChip?.(c.id)}
            >
              <span>{c.rotulo}</span>
              {c.contagem === undefined ? null : <span data-rd-plataforma="chip-contagem">{c.contagem}</span>}
            </button>
          ))}
        </div>
      ) : null}
      {contador ? (
        <span aria-live="polite" data-rd-plataforma="contador">
          {contador}
        </span>
      ) : null}
    </div>
  );
}

/** Estado vazio do padrão (ícone + frase), dentro do cartão da tabela. */
export function PlataformaVazio({ children }: { children: ReactNode }) {
  return <div data-rd-plataforma="vazio">{children}</div>;
}

export function iniciaisDe(texto: string): string {
  const partes = texto
    .replace(/[^\p{L}\p{N}\s_.-]/gu, "")
    .split(/[\s_.-]+/)
    .filter(Boolean);
  if (partes.length === 0) return "?";
  const a = partes[0]?.[0] ?? "";
  const b = partes.length > 1 ? (partes[1]?.[0] ?? "") : (partes[0]?.[1] ?? "");
  return (a + b).toUpperCase();
}
