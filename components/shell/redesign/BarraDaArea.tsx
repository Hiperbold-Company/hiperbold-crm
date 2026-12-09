"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { AlertsBell } from "@/components/shell/AlertsBell";
import { AvisoDePropostaEmDestaque } from "@/components/shell/AvisoDePropostaEmDestaque";
import { BotaoAjuda } from "@/components/shell/BotaoAjuda";
import { SearchTrigger } from "@/components/shell/SearchTrigger";
import { SinoDeTarefas } from "@/components/shell/SinoDeTarefas";
import { useT } from "@/hooks/i18n/useT";
import { usePrefetchPorIntencao } from "@/hooks/navigation/prefetchPorIntencao";
import { useAbaixoDeMd } from "@/hooks/useAbaixoDeMd";
import { cn } from "@/lib/utils";

import { abaDaTela, useNavegacaoDaMoldura } from "./navegacao";

/**
 * Esmaece a borda da faixa de abas do lado em que ainda há aba escondida.
 * Sem isto, a rolagem até a aba atual deixava o primeiro rótulo cortado ao
 * meio ("…s goal"), sem nenhum sinal de que a faixa rola.
 */
export function mascaraDaFaixa(scrollLeft: number, clientWidth: number, scrollWidth: number) {
  const folga = 1;
  const esquerda = scrollLeft > folga;
  const direita = scrollLeft + clientWidth < scrollWidth - folga;
  if (!esquerda && !direita) return undefined;
  const a = esquerda ? "transparent 0, #000 32px" : "#000 0";
  const b = direita ? "#000 calc(100% - 32px), transparent 100%" : "#000 100%";
  return `linear-gradient(to right, ${a}, ${b})`;
}

/**
 * O TOPO DA ÁREA DE CONTEÚDO na moldura nova.
 *
 * O protótipo põe aqui SÓ as abas da área, sublinhadas, numa faixa de 44px —
 * e a tela sem abas (Início) não tem faixa nenhuma. No computador, então, a
 * faixa sem abas se esconde, e as ferramentas que a casca de sempre tem no
 * topo — busca (⌘K), tarefas vencidas e avisos — moram no trilho do menu
 * lateral (`MenuLateral`); a ajuda da tela virou o "Ajuda" do trilho. No
 * celular nada muda: nome da tela e as mesmas ferramentas à direita.
 * O aviso de proposta é `fixed` e fica FORA do `<header>`: esconder a faixa
 * não pode escondê-lo.
 *
 * As abas são os destinos que este papel vê no MESMO grupo e na MESMA seção
 * do catálogo que a tela atual (`useNavegacaoDaMoldura`). Com menos de duas,
 * não há abas a mostrar.
 *
 * No celular a faixa mostra o nome da tela atual no lugar das abas, como no
 * protótipo; a troca de empresa mora no "Mais" da barra de baixo.
 */
export function BarraDaArea({ ajudaBase = null }: { ajudaBase?: string | null }) {
  const t = useT();
  const nav = useNavegacaoDaMoldura();
  const intencao = usePrefetchPorIntencao();
  // Na IA e em Configurações, no desktop, quem navega é a coluna lateral
  // (Montar/Ensinar/Acompanhar; Sua empresa/Conexões e IA/Comercial/Sua conta).
  const daIA = nav.area?.id === "ia";
  const daConfiguracao = nav.gruposDasConfiguracoes.length > 0;
  const abas = !daIA && !daConfiguracao && nav.abasDaArea.length >= 2 ? nav.abasDaArea : [];
  const celular = useAbaixoDeMd();
  // Sem abas (nem a trilha de Configurações), no computador não há faixa.
  const semFaixaNoComputador = abas.length === 0 && !daConfiguracao;
  const faixa = useRef<HTMLElement>(null);
  const [mascara, setMascara] = useState<string | undefined>(undefined);
  // Uma aba só: a de caminho mais longo que contém a tela atual. Sem isto,
  // "/app/tasks/planos" acendia "Tarefas" e "Planos de tarefa" juntas.
  const abaAtual = abaDaTela(nav.pathname, abas.map((aba) => aba.href));

  // Áreas com muitas abas (Configurações) passam da largura: a aba da tela
  // atual pode nascer fora da vista. Rola só a faixa (nunca a página) até ela.
  useEffect(() => {
    const n = faixa.current;
    const aba = n?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!n || !aba) return;
    const inicio = aba.offsetLeft - n.offsetLeft;
    const fim = inicio + aba.offsetWidth;
    if (inicio < n.scrollLeft || fim > n.scrollLeft + n.clientWidth) {
      n.scrollLeft = Math.max(0, inicio - 24);
    }
  }, [nav.pathname]);

  useEffect(() => {
    const n = faixa.current;
    if (!n) return;
    const medir = () => setMascara(mascaraDaFaixa(n.scrollLeft, n.clientWidth, n.scrollWidth));
    medir();
    n.addEventListener("scroll", medir, { passive: true });
    window.addEventListener("resize", medir);
    return () => {
      n.removeEventListener("scroll", medir);
      window.removeEventListener("resize", medir);
    };
  }, [nav.pathname, abas.length]);

  return (
    <>
    <header
      data-moldura="redesign"
      data-rd-casco="faixa"
      className={cn(
        "sticky top-[var(--faixas-de-cima,0px)] z-20 flex min-h-14 items-center gap-2 border-b border-border bg-surface px-3 md:h-11 md:min-h-0 md:px-6",
        semFaixaNoComputador && "md:hidden",
      )}
    >
      <div className={cn("flex min-w-0 items-center gap-2", (abas.length > 0 || daConfiguracao) && "md:hidden")}>
        {nav.titulo && (
          <span className="truncate text-base font-semibold">{t(nav.titulo)}</span>
        )}
      </div>
      {/* Em Configurações, no desktop, a trilha do v49 no lugar das abas: o título
          da tela já está no cabeçalho da página. No celular fica o nome da tela. */}
      {daConfiguracao && (
        <p className="hidden min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground md:flex">
          <span>{t("Configurações")}</span>
          {nav.grupoDaTela === "Sua empresa" && <><span aria-hidden="true">›</span><span>{t("Sua empresa")}</span></>}
          {nav.grupoDaTela === "Conexões e IA" && <><span aria-hidden="true">›</span><span>{t("Conexões e IA")}</span></>}
          {nav.grupoDaTela === "Comercial" && <><span aria-hidden="true">›</span><span>{t("Comercial")}</span></>}
          {nav.grupoDaTela === "Sua conta" && <><span aria-hidden="true">›</span><span>{t("Sua conta")}</span></>}
        </p>
      )}
      <nav
        ref={faixa}
        aria-label={t("Seções da área")}
        className="hidden min-w-0 flex-1 self-stretch overflow-x-auto md:flex md:gap-1"
        style={mascara ? { maskImage: mascara, WebkitMaskImage: mascara } : undefined}
      >
        {abas.map((aba) => {
          const aqui = aba.href === abaAtual;
          return (
            <Link
              key={aba.href}
              href={aba.href}
              {...intencao(aba.href)}
              aria-current={aqui ? "page" : undefined}
              className={cn(
                "inline-flex shrink-0 items-center px-3 text-sm whitespace-nowrap transition-colors",
                aqui
                  ? "font-semibold text-accent shadow-[inset_0_-2px_0_var(--color-accent)]"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(aba.label)}
            </Link>
          );
        })}
      </nav>
      {celular && (
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <SearchTrigger />
          <BotaoAjuda base={ajudaBase} />
          <SinoDeTarefas />
          <AlertsBell />
        </div>
      )}
    </header>
    <AvisoDePropostaEmDestaque />
    </>
  );
}
