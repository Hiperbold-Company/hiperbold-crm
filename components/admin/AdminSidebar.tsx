"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { ArrowLeft, ArrowRight } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { LogotipoDoProduto, SimboloDoProduto } from "@/components/branding/MarcaDoProduto";
import { marcaEhADoProduto } from "@/lib/branding";
import { useMarcaDaInstalacao } from "@/lib/branding/contexto";
import { useT } from "@/hooks/i18n/useT";
import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import { destinosDoAdmin } from "@/lib/admin/navegacao";
import { secoesDoMenuDaPlataforma, useMarcaDaPlataforma } from "@/lib/redesign/plataforma";
import { BuscaDoAdmin } from "./BuscaDoAdmin";
import { ContadorDeIncidentes } from "@/components/admin/redesign/ContadorDeIncidentes";
import { iniciaisDe } from "@/components/redesign/PlataformaTela";
import { ThemeToggle } from "@/components/theme/theme-toggle";

/**
 * Menu do administrador da instalação.
 *
 * A LISTA não mora mais aqui: saiu para `lib/admin/navegacao.ts` quando a busca
 * (⌘K) do painel virou seu segundo consumidor. Duas cópias divergem no primeiro
 * item novo que alguém esquece de duplicar — e a busca passaria a levar a telas
 * que o menu não mostra.
 *
 * Ela continua fora de `lib/navigation/registry.ts` de propósito: aquele
 * registro descreve a navegação do TENANT (`app/app/**`) e o teste de
 * completude que o vigia varre só aquela raiz. O administrador de plataforma
 * tem navegação própria. Quem vigia a completude DESTA lista é
 * `tests/unit/admin-navegacao-completude.test.ts`.
 */

interface AdminSidebarProps {
  userEmail: string;
  /** Nome da sessão; no redesign o cartão do menu mostra o nome (o e-mail fica no `title`). */
  userName?: string | null;
  /** Módulos ligados na instalação: decidem as entradas com `modulo`. Padrão: nenhum. */
  modulosLigados?: readonly ModuloOpcional[];
  /** "mobile" = conteúdo desta MESMA navegação dentro do drawer que `AdminShell`
   * abre abaixo de `lg` — mesmo padrão de `components/shell/Sidebar.tsx`. */
  variant?: "desktop" | "mobile";
}

export function AdminSidebar({ userEmail, userName = null, variant = "desktop", modulosLigados = [] }: AdminSidebarProps) {
  const t = useT();
  const rd = useMarcaDaPlataforma();
  const isMobile = variant === "mobile";
  const pathname = usePathname();
  // Por PROP do servidor, e nunca `branding()`: aquela função lê fontes
  // diferentes nos dois lados da fronteira (`window.__PUBLIC_ENV__` no
  // navegador, `process.env` no servidor), e desde que o layout raiz passou a
  // injetar a marca do BANCO as duas divergem — o nome renderizado no SSR não
  // batia com o hidratado, que é hydration mismatch. Ver `lib/branding/contexto.tsx`.
  const marca = useMarcaDaInstalacao();
  const destinos = destinosDoAdmin(modulosLigados);
  const lista = useRef<HTMLElement>(null);
  const redesignLigado = rd("menu-lista") !== undefined;

  // Com o redesign, os itens têm 40px e a lista passa da dobra: o item da tela
  // aberta (Credenciais, Recursos opcionais, Extensões) ficava escondido. Rola SÓ
  // a lista, e só quando o item começa fora da vista; desligado, nada muda.
  useEffect(() => {
    const n = lista.current;
    if (!redesignLigado || !n) return;
    const ativo = n.querySelector<HTMLElement>('[aria-current="page"]');
    if (!ativo) return;
    const caixa = n.getBoundingClientRect();
    const item = ativo.getBoundingClientRect();
    if (item.top < caixa.top || item.bottom > caixa.bottom) {
      n.scrollTop += item.top - caixa.top - (caixa.height - item.height) / 2;
    }
  }, [pathname, redesignLigado]);

  if (redesignLigado) {
    // O casco do v49: selo "PLATAFORMA", seções, "Voltar para o CRM" e o cartão
    // do usuário. Mesma lista de telas (`destinosDoAdmin`), só reagrupada.
    const secoes = secoesDoMenuDaPlataforma(destinos);
    const nomeDoCartao = userName?.trim() || userEmail;
    const iniciais = userName?.trim()
      ? iniciaisDe(nomeDoCartao)
      : userEmail.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase();
    return (
      <aside
        data-rd-plataforma={rd("menu")}
        className={cn(
          "flex flex-col border-r bg-card",
          isMobile ? "h-full w-full" : "hidden w-60 shrink-0 lg:flex",
        )}
      >
        <div
          className="flex flex-col items-start gap-2 border-b px-4 py-4"
          data-rd-plataforma={rd("menu-topo")}
        >
          <div className="flex items-center gap-2" data-rd-plataforma={rd("menu-marca")}>
            {marca.logoUrl ? (
              <>
                {/* <img> de propósito: a URL é de quem hospeda (ver Sidebar do /app). */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={marca.logoUrl}
                  alt={marca.name}
                  className={cn(
                    "h-7 w-auto max-w-[min(10rem,100%)] object-contain",
                    marca.logoDarkUrl && "dark:hidden",
                  )}
                />
                {marca.logoDarkUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={marca.logoDarkUrl}
                    alt={marca.name}
                    className="hidden h-7 w-auto max-w-[min(10rem,100%)] object-contain dark:block"
                  />
                ) : null}
              </>
            ) : marcaEhADoProduto(marca) ? (
              <LogotipoDoProduto nome={marca.name} className="h-6 w-auto" />
            ) : (
              <span className="text-sm font-semibold tracking-tight">{marca.name}</span>
            )}
          </div>
          <span data-rd-plataforma={rd("menu-selo")} className="rd-fs-11">
            {t("Plataforma")}
          </span>
        </div>
        <div className="px-3 pt-3" data-rd-plataforma={rd("menu-busca")}>
          <BuscaDoAdmin
            modulosLigados={modulosLigados}
            atalho={!isMobile}
            className="w-full justify-start"
          />
        </div>
        <nav
          ref={lista}
          className="flex-1 overflow-y-auto p-2"
          data-rd-plataforma={rd("menu-lista")}
          aria-label={t("Navegação plataforma")}
        >
          {secoes.map((secao) => (
            <div key={secao.titulo} className="flex flex-col">
              <p data-rd-plataforma={rd("menu-grupo")} className="rd-fs-11">
                {t(secao.titulo)}
              </p>
              {secao.itens.map((entrada) => {
                const destino = entrada.destino;
                const isActive =
                  pathname === destino.href || pathname.startsWith(destino.href + "/");
                const Icon = destino.icon;
                return (
                  <Link
                    key={destino.href}
                    href={destino.href}
                    aria-current={isActive ? "page" : undefined}
                    data-rd-plataforma={rd("menu-item")}
                    className="flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors"
                  >
                    <Icon size={18} weight={isActive ? "fill" : "regular"} aria-hidden />
                    <span className="truncate">{t(entrada.rotulo)}</span>
                    {destino.href === "/admin/incidents" ? <ContadorDeIncidentes /> : null}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="space-y-1 border-t p-3" data-rd-plataforma={rd("menu-rodape")}>
          <Link
            href="/app"
            data-rd-plataforma={rd("menu-item")}
            className="flex items-center gap-3 rounded-md px-3 py-2 text-sm"
          >
            <ArrowLeft size={18} aria-hidden />
            <span className="truncate">{t("Voltar para o CRM")}</span>
          </Link>
          <div className="flex items-center gap-2" data-rd-plataforma={rd("menu-usuario")}>
            <span aria-hidden>{iniciais}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate" title={userEmail}>
                {nomeDoCartao}
              </span>
              <small className="rd-fs-11">{t("Admin da plataforma")}</small>
            </span>
            <ThemeToggle atalho={!isMobile} className="h-8 w-8 shrink-0 lg:h-8 lg:w-8" />
          </div>
        </div>
      </aside>
    );
  }

  return (
    <aside
      data-rd-plataforma={rd("menu")}
      className={cn(
        "flex flex-col border-r bg-card",
        isMobile ? "h-full w-full" : "hidden w-60 shrink-0 lg:flex",
      )}
    >
      <div className="flex h-14 items-center gap-3 border-b px-4" data-rd-plataforma={rd("menu-topo")}>
        {/* O nome já está escrito ao lado — o símbolo é reforço, não legenda. */}
        {marcaEhADoProduto(marca) && (
          <SimboloDoProduto nome={marca.name} decorativo className="h-8 w-8" />
        )}
        <div className="flex flex-col" data-rd-plataforma={rd("menu-marca")}>
          <span className="text-xs uppercase tracking-wider text-muted-foreground">
            {marca.name}
          </span>
          <span className="text-sm font-semibold tracking-tight">{t("Admin Plataforma")}</span>
        </div>
      </div>
      <nav
        ref={lista}
        className="flex-1 space-y-1 overflow-y-auto p-2"
        data-rd-plataforma={rd("menu-lista")}
        aria-label={t("Navegação plataforma")}>
        {destinos.map((item) => {
          const isActive =
            pathname === item.href || pathname.startsWith(item.href + "/");
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={isActive ? "page" : undefined}
              data-rd-plataforma={rd("menu-item")}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
                isActive
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              <Icon size={18} weight={isActive ? "fill" : "regular"} aria-hidden />
              <span className="truncate">{t(item.label)}</span>
            </Link>
          );
        })}
      </nav>
      <div className="space-y-2 border-t p-3" data-rd-plataforma={rd("menu-rodape")}>
        <Link
          href="/app"
          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
        >
          <ArrowRight size={14} aria-hidden />
          <span>{t("Voltar pra app")}</span>
        </Link>
        <p className="truncate px-2 text-xs text-muted-foreground" title={userEmail}>
          {userEmail}
        </p>
      </div>
    </aside>
  );
}
