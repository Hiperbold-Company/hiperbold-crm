"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";

import { toggleSidebar } from "@/app/actions/shell/toggleSidebar";
import { ConnectionHealthDot } from "@/components/connections/ConnectionHealthDot";
import { AlertsBell } from "@/components/shell/AlertsBell";
import { ContadorDaFila } from "@/components/shell/ContadorDaFila";
import { ContadorDeCasos } from "@/components/shell/ContadorDeCasos";
import { ContadorDeTarefas } from "@/components/shell/ContadorDeTarefas";
import { SearchTrigger } from "@/components/shell/SearchTrigger";
import { SinoDeTarefas } from "@/components/shell/SinoDeTarefas";
import { VersionFooter } from "@/components/shell/VersionFooter";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useT } from "@/hooks/i18n/useT";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import type { Idioma } from "@/lib/i18n/idiomas";
import { usePrefetchPorIntencao } from "@/hooks/navigation/prefetchPorIntencao";
import { useAbaixoDeMd } from "@/hooks/useAbaixoDeMd";
import { urlDaAjuda } from "@/lib/ajuda/artigos";
import { useBaseDaCentralDeAjuda } from "@/lib/ajuda/contexto";
import type { NavDestination } from "@/lib/navigation/registry";
import type { IdDeArea } from "@/lib/redesign/areas";
import {
  ArrowSquareOut,
  CalendarBlank,
  CaretDoubleLeft,
  CaretDoubleRight,
  ChartBar,
  Chat,
  Gear,
  House,
  Kanban,
  Lightning,
  ListChecks,
  Plugs,
  Question,
  Sparkle,
  SquaresFour,
  Users,
  type Icon,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { classeDoItemDoTrilho as classeDoItem } from "./item-do-trilho";
import { CartaoDaEmpresa, MarcaDoMenu } from "./MarcaECartaoDaEmpresa";
import { MenuDoUsuarioNovo } from "./MenuDoUsuarioNovo";
import { useNavegacaoDaMoldura } from "./navegacao";
import { TodasAsSecoes } from "./TodasAsSecoes";

/**
 * Rótulo do trilho recolhido: o item tem 59px úteis e "Conversas" pede 60,
 * "Automações" 70 (medido). O rótulo avança 6px sobre o respiro de cada lado
 * (71px), ainda dentro dos 76px do trilho, e o que passar disso quebra em duas linhas (nunca
 * reticências: em inglês "Conversations" e "Automations" são maiores).
 */
const RECOLHIDO_ROTULO =
  "-mx-1.5 max-w-[calc(100%+0.75rem)] text-center leading-tight [overflow-wrap:anywhere]";

/**
 * Rótulo curto só no trilho recolhido, por idioma. Em inglês "Conversations"
 * pede ~83px e o rótulo tem 71: partia em "Conversatio/ns" (hifenização não
 * funciona no Chromium). No trilho vira "Inbox"; o menu aberto e o título da
 * tela seguem "Conversations". Os outros idiomas ficam com o rótulo da área.
 */
const ROTULO_CURTO_NO_TRILHO: Partial<Record<Idioma, Partial<Record<IdDeArea, string>>>> = {
  en: { conversas: "Caixa de entrada" },
};

/**
 * Os ícones do trilho, como no v49 (balão em Conversas, brilho na IA, raio em
 * Automações). Só desenho: a porta, o rótulo e a permissão continuam vindo do
 * catálogo — área sem ícone aqui usa o do catálogo.
 */
const ICONE_DA_AREA: Partial<Record<IdDeArea, Icon>> = {
  inicio: House,
  conversas: Chat,
  pipeline: Kanban,
  contatos: Users,
  tarefas: ListChecks,
  agenda: CalendarBlank,
  metricas: ChartBar,
  ia: Sparkle,
  automacoes: Lightning,
  conexoes: Plugs,
};

function Contador({ item, compacto }: { item: NavDestination; compacto: boolean }) {
  if (item.contador === "casos") return <ContadorDeCasos compacto={compacto} />;
  if (item.contador === "fila") return <ContadorDaFila compacto={compacto} />;
  if (item.contador === "tarefas") return <ContadorDeTarefas compacto={compacto} />;
  return null;
}

/**
 * O MENU LATERAL DA MOLDURA NOVA (protótipo: trilho de 76px que abre para 232px).
 *
 * Mesmas portas do `Sidebar` de sempre — `useNavegacaoDaMoldura` projeta o
 * mesmo `sidebarGroups()` —, mesmos contadores, mesmo ponto de saúde da
 * conexão, mesma central de ajuda, mesmo rodapé de Configurações e de versão,
 * e o MESMO cookie de recolher (`toggleSidebar`). Muda só o desenho: lista
 * plana no trilho, e o inventário inteiro atrás do "Mais".
 *
 * `sticky` e nunca `fixed`, com o desconto de `--faixas-de-cima`: o porquê
 * está no `Sidebar` (a barra precisa OCUPAR lugar na linha).
 */
export function MenuLateral({ collapsed }: { collapsed: boolean }) {
  const t = useT();
  const idioma = useIdioma();
  const aberto = !collapsed;
  const nav = useNavegacaoDaMoldura();
  const intencao = usePrefetchPorIntencao();
  const [recolhendo, startTransition] = useTransition();
  const [maisAberto, setMaisAberto] = useState(false);
  // O "Ajuda" do trilho abre o artigo da tela atual (o que o botão "Ajuda" do
  // topo fazia) e, sem artigo próprio, a página inicial da central.
  const aba = useSearchParams()?.get("tab") ?? null;
  const centralDeAjuda = urlDaAjuda(useBaseDaCentralDeAjuda(), nav.pathname, aba);
  // Busca, tarefas vencidas e avisos moram no trilho só no computador; no
  // celular quem os monta é a faixa de cima (`BarraDaArea`). Um lugar por vez:
  // duas buscas seriam dois ⌘K e duas paletas.
  const celular = useAbaixoDeMd();
  const rotuloAlternar = aberto ? t("Recolher menu") : t("Abrir menu");

  return (
    <aside
      data-moldura="redesign"
      className={cn(
        "sticky top-[var(--faixas-de-cima,0px)] z-30 flex h-[calc(100dvh-var(--faixas-de-cima,0px))] shrink-0 flex-col gap-0.5 overflow-y-auto overflow-x-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-r border-border bg-surface transition-[width] duration-base",
        aberto ? "w-58 p-3" : "w-19 px-2 py-3",
      )}
    >
      <div className={cn("flex min-h-10 items-center pb-3", aberto ? "px-3" : "justify-center")}>
        <MarcaDoMenu aberto={aberto} />
      </div>
      <div className="pb-2.5">
        <CartaoDaEmpresa aberto={aberto} />
      </div>

      <nav aria-label={t("Navegação principal")} className="flex shrink-0 flex-col gap-0.5">
        <ul className="flex flex-col gap-0.5">
          {nav.areas.map((area) => {
            const item = area.primeira;
            const Icone = ICONE_DA_AREA[area.id] ?? item.icon;
            // Com a coluna de Configurações aberta (Conexões, Aviso vindo de
            // Configurações), quem acende é o rodapé, não a área.
            const ativo = nav.area?.id === area.id && nav.gruposDasConfiguracoes.length === 0;
            return (
              <li key={area.id}>
                <Link
                  href={area.href}
                  {...intencao(area.href)}
                  title={aberto ? undefined : t(area.rotulo)}
                  aria-current={ativo ? "page" : undefined}
                  className={classeDoItem(aberto, ativo)}
                >
                  <span className="relative inline-flex shrink-0">
                    <Icone size={20} weight={ativo ? "fill" : "regular"} aria-hidden />
                    {item.healthDot && (
                      <ConnectionHealthDot className="absolute -top-1 -right-1.5" />
                    )}
                    {/* O selo do v49: número preso ao ícone, nos dois estados do menu. */}
                    <span data-rd-casco="selo">
                      <Contador item={item} compacto={false} />
                    </span>
                  </span>
                  <span className={cn(aberto ? "max-w-full truncate" : RECOLHIDO_ROTULO, aberto && "flex-1")}>{t((!aberto && ROTULO_CURTO_NO_TRILHO[idioma]?.[area.id]) || area.rotulo)}</span>
                </Link>
              </li>
            );
          })}
          <li>
            <Sheet open={maisAberto} onOpenChange={setMaisAberto}>
              <SheetTrigger asChild>
                <button
                  type="button"
                  aria-label={t("Todas as seções")}
                  title={aberto ? undefined : t("Todas as seções")}
                  className={classeDoItem(aberto, maisAberto)}
                >
                  <SquaresFour size={20} weight={maisAberto ? "fill" : "regular"} aria-hidden />
                  <span className={cn(aberto ? "max-w-full truncate" : RECOLHIDO_ROTULO, aberto && "flex-1 text-left")}>{t("Mais")}</span>
                </button>
              </SheetTrigger>
              <SheetContent side="left" className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-0 p-0">
                <div className="px-5 pt-4 pb-3">
                  <SheetTitle className="text-base font-bold">{t("Todas as seções")}</SheetTitle>
                  <SheetDescription className="sr-only">
                    {t("Todas as telas que você pode abrir, por área.")}
                  </SheetDescription>
                </div>
                <TodasAsSecoes
                  todas={nav.todas}
                  pathname={nav.pathname}
                  onNavigate={() => setMaisAberto(false)}
                />
              </SheetContent>
            </Sheet>
          </li>
        </ul>
      </nav>

      <div className="mt-auto flex shrink-0 flex-col gap-0.5 pt-2">
        {!celular && (
          <>
            <SearchTrigger trilho={{ aberto }} />
            <SinoDeTarefas trilho={{ aberto }} />
            <AlertsBell trilho={{ aberto, ativo: nav.pathname.startsWith("/app/ai/inbox") }} />
          </>
        )}
        {centralDeAjuda && (
          <a
            href={centralDeAjuda}
            target="_blank"
            rel="noopener noreferrer"
            title={aberto ? undefined : t("Central de ajuda")}
            aria-label={aberto ? undefined : t("Central de ajuda (abre em nova aba)")}
            className={classeDoItem(aberto, false)}
          >
            <Question size={20} aria-hidden />
            <span className={cn(aberto ? "max-w-full truncate" : RECOLHIDO_ROTULO, aberto && "flex-1")}>
              {aberto ? t("Central de ajuda") : t("Ajuda")}
            </span>
            {aberto && (
              <>
                <ArrowSquareOut size={14} className="shrink-0" aria-hidden />
                <span className="sr-only">{t("(abre em nova aba)")}</span>
              </>
            )}
          </a>
        )}
        {nav.rodape && (
          <Link
            href={nav.rodape.href}
            {...intencao(nav.rodape.href)}
            title={aberto ? undefined : t(nav.rodape.label)}
            aria-current={nav.pathname.startsWith(nav.rodape.href) || nav.gruposDasConfiguracoes.length > 0 ? "page" : undefined}
            className={classeDoItem(aberto, nav.pathname.startsWith(nav.rodape.href) || nav.gruposDasConfiguracoes.length > 0)}
          >
            <Gear size={20} aria-hidden />
            <span className={cn(aberto ? "max-w-full truncate" : RECOLHIDO_ROTULO, aberto && "flex-1")}>
              {aberto ? t(nav.rodape.label) : t("Ajustes")}
            </span>
          </Link>
        )}
        {/* A versão fica na lateral aberta ("»"): o trilho do v49 não tem rodapé de texto. */}
        {aberto && <VersionFooter collapsed={false} />}
        <div aria-hidden className="mx-1.5 my-2 h-px bg-border" />
        <MenuDoUsuarioNovo aberto={aberto} />
        <button
          type="button"
          onClick={() => startTransition(() => toggleSidebar(collapsed))}
          disabled={recolhendo}
          aria-label={rotuloAlternar}
          title={rotuloAlternar}
          className={classeDoItem(aberto, false)}
        >
          {aberto ? <CaretDoubleLeft size={18} aria-hidden /> : <CaretDoubleRight size={18} aria-hidden />}
          {aberto && <span className="flex-1 text-left">{rotuloAlternar}</span>}
        </button>
      </div>
    </aside>
  );
}
