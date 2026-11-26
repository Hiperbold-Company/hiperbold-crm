"use client";

/**
 * ETAPAS DO FUNIL NO REDESIGN (onda 7) — a coluna «Seus funis» e o funil escolhido.
 *
 * Só monta com a chave do redesign ligada (`PipelinesClient` desvia para cá);
 * desligada, a tela segue no acordeão de sempre (`_acordeao-do-funil.tsx`).
 *
 * O que muda é a FORMA de escolher o funil, não o que a tela faz:
 * - um funil por vez à direita, escolhido na coluna da esquerda;
 * - o hash (`#etapas-<id>`, `#mapeamento-<id>`, `#funil-<id>`) escolhe o funil
 *   dono da âncora, na abertura, quando muda e no clique num link para ela
 *   (inclusive com o MESMO hash, que não dispara `hashchange`) — a mesma régua
 *   do acordeão (`funilDoHash`);
 * - duplicar escolhe o funil novo, com o mesmo plano B de recarregar.
 *
 * ⚠️ O CORPO DE UM FUNIL MONTA NA PRIMEIRA ESCOLHA E DEPOIS SÓ SE ESCONDE
 * (`hidden`). Desmontar apagaria o que foi editado e não salvo; montar todos na
 * abertura traria de volta o #3176 (o editor com listas longas de cada funil).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useT } from "@/hooks/i18n/useT";
import { useAgentMapping } from "@/hooks/pipelines/useAgentMapping";
import { Copy } from "@/lib/ui/icons";
import { ancoraDoFunil, funilDoHash } from "./_acordeao-do-funil";
import { DialogoDuplicarFunil, type FunilDeOrigem } from "./_duplicar-funil";

/** Quanto esperar o `router.refresh()` trazer o funil novo antes de recarregar a página. */
const ESPERA_DO_FUNIL_NOVO_MS = 4000;

function rolarAte(id: string) {
  // O corpo acabou de deixar de ser `hidden`; rolar antes do layout não acha nada.
  requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
}

/** "1 etapa", "4 etapas" — só etapas: a tela não mostra contagem de negócios (regra do Filipe). */
function textoDasEtapas(n: number, t: (s: string) => string): string {
  return n === 1 ? t("1 etapa") : `${n} ${t("etapas")}`;
}

/**
 * Quantas etapas o funil tem: a leitura viva do funil quando já veio (é ela que
 * muda ao criar ou arquivar), e a do servidor enquanto não vem.
 */
function useNumeroDeEtapas(pipelineId: string, doServidor: number): number {
  const consulta = useAgentMapping(pipelineId);
  return consulta.data ? consulta.data.etapas.length : doServidor;
}

function CartaoDoFunil({
  funil,
  etapasDoServidor,
  atual,
  aoEscolher,
}: {
  funil: FunilDeOrigem;
  etapasDoServidor: number;
  atual: boolean;
  aoEscolher: () => void;
}) {
  const t = useT();
  const n = useNumeroDeEtapas(funil.id, etapasDoServidor);
  return (
    <button
      type="button"
      aria-current={atual ? "true" : undefined}
      onClick={aoEscolher}
      data-rd-etapas="funil"
      data-testid={`escolher-funil-${funil.id}`}
      className={`flex w-full flex-col items-start gap-[3px] rounded-[10px] border px-3 py-2.5 text-left text-text focus-visible:outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring ${
        atual ? "border-accent bg-accent-soft" : "border-transparent bg-transparent hover:bg-surface-elevated"
      }`}
    >
      <span className="flex w-full items-center gap-1.5">
        <span className="truncate text-sm font-semibold">{funil.name}</span>
        {funil.is_default && (
          <span className="inline-flex h-5 items-center rounded-full bg-accent-soft px-2 text-[11px] font-semibold text-accent">
            {t("Entrada")}
          </span>
        )}
      </span>
      <span className="text-xs text-text-muted">{textoDasEtapas(n, t)}</span>
      {funil.is_default && (
        <span className="text-xs leading-snug text-text-muted">
          {t("Funil de entrada — conversas novas viram negócio aqui")}
        </span>
      )}
    </button>
  );
}

function TituloDoFunil({ funil, etapasDoServidor }: { funil: FunilDeOrigem; etapasDoServidor: number }) {
  const t = useT();
  const n = useNumeroDeEtapas(funil.id, etapasDoServidor);
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <h2 className="m-0 text-xl font-bold">{funil.name}</h2>
      <span className="text-[13px] text-text-muted">{textoDasEtapas(n, t)}</span>
    </div>
  );
}

export function FunisDoRedesign({
  pipelines: funis,
  etapasPorFunil,
  podeDuplicar,
  corpoDoFunil,
}: {
  pipelines: FunilDeOrigem[];
  /** Etapas ativas de cada funil, lidas pelo servidor: o número enquanto a leitura viva não vem. */
  etapasPorFunil: Record<string, number>;
  /** `funis.editar` da pessoa — o mesmo critério da rota de duplicar. */
  podeDuplicar: boolean;
  corpoDoFunil: (funil: FunilDeOrigem) => ReactNode;
}) {
  const t = useT();
  const ids = useMemo(() => funis.map((f) => f.id), [funis]);
  const [escolhido, setEscolhido] = useState<string | null>(() => ids[0] ?? null);
  const [montados, setMontados] = useState(() => new Set<string>(ids[0] ? [ids[0]] : []));
  const [dialogo, setDialogo] = useState(false);
  const pendente = useRef<{ id: string; espera: number } | null>(null);
  const idsRef = useRef(ids);
  useEffect(() => {
    idsRef.current = ids;
  }, [ids]);

  const escolher = useCallback((id: string) => {
    setEscolhido(id);
    setMontados((atual) => (atual.has(id) ? atual : new Set(atual).add(id)));
  }, []);

  // O funil escolhido sumiu da lista (arquivado em outra aba): cai no primeiro.
  const atual = escolhido && ids.includes(escolhido) ? escolhido : (ids[0] ?? null);

  useEffect(() => {
    const segueOHash = () => {
      const id = funilDoHash(window.location.hash, idsRef.current);
      if (!id) return;
      escolher(id);
      rolarAte(window.location.hash.slice(1));
    };
    const segueOClique = (ev: MouseEvent) => {
      const link = ev.target instanceof Element ? ev.target.closest("a[href]") : null;
      const href = link?.getAttribute("href");
      if (!href || !href.includes("#")) return;
      let destino: URL;
      try {
        destino = new URL(href, window.location.href);
      } catch {
        return;
      }
      if (destino.pathname !== window.location.pathname) return;
      const id = funilDoHash(destino.hash, idsRef.current);
      if (!id) return;
      escolher(id);
      if (destino.hash === window.location.hash) rolarAte(destino.hash.slice(1));
    };
    segueOHash();
    window.addEventListener("hashchange", segueOHash);
    document.addEventListener("click", segueOClique);
    return () => {
      window.removeEventListener("hashchange", segueOHash);
      document.removeEventListener("click", segueOClique);
    };
  }, [escolher]);

  // O funil recém-duplicado: quando o refresh o traz, ele é escolhido e a página rola até ele.
  useEffect(() => {
    const p = pendente.current;
    if (!p || !ids.includes(p.id)) return;
    window.clearTimeout(p.espera);
    pendente.current = null;
    escolher(p.id);
    rolarAte(ancoraDoFunil(p.id));
  }, [ids, escolher]);
  useEffect(() => () => window.clearTimeout(pendente.current?.espera), []);

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row" data-rd-etapas="corpo">
      <aside
        aria-label={t("Funis")}
        className="flex flex-none flex-col gap-1 border-b border-border bg-surface px-3 py-4 md:w-[260px] md:overflow-y-auto md:border-b-0 md:border-r"
      >
        <div className="px-3 pb-1.5 text-xs font-bold uppercase tracking-[.04em] text-text-muted">
          {t("Seus funis")}
        </div>
        {funis.map((f) => (
          <CartaoDoFunil
            key={f.id}
            funil={f}
            etapasDoServidor={etapasPorFunil[f.id] ?? 0}
            atual={f.id === atual}
            aoEscolher={() => escolher(f.id)}
          />
        ))}
        {/* No lugar do «+ Novo funil» do protótipo: esta tela não cria funil do
            zero (isso é da tela Pipeline); ela duplica. O rótulo diz o que faz. */}
        {podeDuplicar && (
          <div className="mt-2 px-1">
            <button
              type="button"
              data-testid="duplicar-funil"
              onClick={() => setDialogo(true)}
              className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3.5 text-sm font-semibold text-text hover:bg-surface-elevated focus-visible:outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              <Copy size={14} aria-hidden />
              {t("Duplicar funil")}
            </button>
          </div>
        )}
      </aside>

      <div className="min-w-0 flex-1 overflow-y-auto bg-bg px-6 pb-24 pt-5">
        {funis.map((f) =>
          montados.has(f.id) || f.id === atual ? (
            <div
              key={f.id}
              id={ancoraDoFunil(f.id)}
              data-testid={`funil-${f.id}`}
              hidden={f.id !== atual}
              className="flex flex-col gap-4"
            >
              <TituloDoFunil funil={f} etapasDoServidor={etapasPorFunil[f.id] ?? 0} />
              {corpoDoFunil(f)}
            </div>
          ) : null,
        )}
      </div>

      {/* Montado só quando aberto: o diálogo usa o roteador, e a lista não precisa dele para existir. */}
      {podeDuplicar && dialogo && atual && (
        <DialogoDuplicarFunil
          funis={funis}
          origemInicial={atual}
          onFechar={() => setDialogo(false)}
          onDuplicado={(novoId) => {
            setDialogo(false);
            // Se o refresh não trouxer o funil novo (ver o acordeão), recarrega já com o hash dele.
            window.clearTimeout(pendente.current?.espera);
            pendente.current = {
              id: novoId,
              espera: window.setTimeout(() => {
                window.location.hash = ancoraDoFunil(novoId);
                window.location.reload();
              }, ESPERA_DO_FUNIL_NOVO_MS),
            };
          }}
        />
      )}
    </div>
  );
}
