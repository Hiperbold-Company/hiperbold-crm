"use client";

/**
 * O MODO TV do Desempenho (`/app/metrics?modo=tv`): meta do mês, ranking de vendedores e o
 * dia de hoje, para deixar numa TV da equipe. Só leitura.
 *
 * Os números vêm das rotas da tela Desempenho (`useModoTv`), então cada pessoa vê aqui o
 * que já vê lá. Só nomes da equipe e números: nada de contato, título de negócio ou telefone.
 * Os avisos do CRM (mensagem nova leva o nome do cliente) não aparecem nem tocam enquanto a
 * TV está aberta: `data-modo-tv`, lido por `app/globals.css` e `lib/notifications/tv-aberta.ts`.
 *
 * Fica em `z-[55]`: acima da casca e abaixo do bloqueio de assinatura suspensa (`z-[60]`).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useModoTv } from "@/hooks/metrics/useModoTv";
import { useDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { recarregarAba } from "@/lib/auth/recarregar-aba";
import { diaLocalISO } from "@/lib/agenda/fuso";
import { mesLegivel } from "@/lib/metas/periodo";
import { rotuloPorQuantidade } from "@/lib/metrics/meta-do-mes";
import {
  ATRASO_TOLERADO_MS,
  caminhoDoModoTv,
  hojeDaTv,
  LIMITE_DE_METAS,
  metasDaTv,
  moedaDaTv,
  rankingDaTv,
  type BlocoDeMeta,
  type BloqueioDaTv,
  type HojeDaTv,
  type RankingDaTv,
} from "@/lib/metrics/modo-tv";
import { formatCents, MOEDA_PADRAO } from "@/lib/money";
import { marcarTvAberta } from "@/lib/notifications/tv-aberta";
import { useMarcaDasMetricas } from "@/lib/redesign/metricas";
import { useRedesign } from "@/lib/redesign/contexto";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import { ArrowsOutSimple, Warning, X } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { dinheiro } from "./paineis-compartilhados";

/** A permissão de tela cheia não muda com a página aberta: não há o que assinar. */
const semAssinatura = () => () => {};
const navegadorPermiteTelaCheia = () => document.fullscreenEnabled === true;
const semTelaCheiaNoServidor = () => false;

export interface EmpresaDaTv {
  orgId: string;
  nome: string | null;
  fuso: string | null;
  moeda: string | null;
}

type Estado = "carregando" | "erro" | "ok";

/** Uma falha antes do primeiro dado é erro até dar certo: não pisca para "carregando" a cada tentativa. */
function estadoDe(q: { data: unknown; errorUpdateCount: number }): Estado {
  if (q.data) return "ok";
  return q.errorUpdateCount > 0 ? "erro" : "carregando";
}

interface Props {
  /** A empresa ATIVA da sessão: é dela que saem os dados, sempre. */
  empresa: EmpresaDaTv;
  /** Vê os negócios de todos (gerência, ou atendente numa empresa sem restrição). */
  veAEquipe: boolean;
  /** A empresa do endereço não é a ativa: a TV não lê nem mostra número nenhum. */
  abertaParaOutraEmpresa?: boolean;
}

export function ModoTvDoDesempenho(props: Props) {
  const montado = useDepoisDeMontar();
  if (!montado) return null;
  // No `body`: dentro da casca, a barra lateral e as faixas do topo passariam por cima.
  return createPortal(<Tela {...props} />, document.body);
}

function Tela({ empresa, veAEquipe, abertaParaOutraEmpresa = false }: Props) {
  const t = useT();
  const tag = useTagDeIdioma();
  const fuso = fusoUtilizavel(empresa.fuso);
  const { metas, negocios, bloqueio } = useModoTv(
    empresa.orgId,
    fuso,
    abertaParaOutraEmpresa ? "outra_empresa" : null,
  );
  const novoVisual = useRedesign();
  const agora = useRelogio();
  const { raiz, telaCheia, podeTelaCheia, entrarEmTelaCheia, sair } = useSaidaETelaCheia();

  useEffect(() => marcarTvAberta(), []);

  const lidos = (bloqueio ? [] : [metas.data?.lidoEm, negocios.data?.lidoEm]).filter(
    (x): x is number => x !== undefined,
  );
  // A hora mostrada é a da leitura MAIS ANTIGA na tela: nenhum número é mais velho do que ela diz.
  const atualizadoEm = lidos.length > 0 ? Math.min(...lidos) : null;
  const parado =
    atualizadoEm !== null &&
    (metas.isError || negocios.isError || agora.getTime() - atualizadoEm > ATRASO_TOLERADO_MS);

  const hora = (instante: Date, comDia = false) =>
    new Intl.DateTimeFormat(tag, {
      timeZone: fuso,
      hour: "2-digit",
      minute: "2-digit",
      ...(comDia ? { day: "2-digit", month: "2-digit" } : {}),
    }).format(instante);
  const deOutroDia = atualizadoEm !== null && diaLocalISO(new Date(atualizadoEm), fuso) !== diaLocalISO(agora, fuso);

  const dadosDeMeta = metas.data?.dados ?? null;
  const d = negocios.data?.dados ?? null;
  const blocos = dadosDeMeta ? metasDaTv(dadosDeMeta, { daEmpresa: veAEquipe, receitaDaEmpresa: novoVisual }) : [];
  const hoje = d && negocios.data ? hojeDaTv(d, new Date(negocios.data.lidoEm), fuso) : null;
  const moeda = d ? moedaDaTv(d, empresa.moeda) : MOEDA_PADRAO;
  // O percentual individual só acompanha o ranking do MESMO mês (as duas leituras falham separadas).
  const mesDoRanking = hoje?.dia.slice(0, 7) ?? null;
  const metasDoRanking = dadosDeMeta?.periodo.slice(0, 7) === mesDoRanking ? dadosDeMeta : null;

  return (
    <div
      ref={raiz}
      role="dialog"
      aria-modal="true"
      aria-labelledby="modo-tv-titulo"
      tabIndex={-1}
      onKeyDown={prenderFoco}
      data-modo-tv=""
      data-testid="modo-tv"
      className="fixed inset-0 z-[55] flex flex-col gap-4 overflow-x-hidden overflow-y-auto bg-background p-4 text-text outline-hidden sm:p-6 xl:gap-3 2xl:gap-8 2xl:p-10"
    >
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 id="modo-tv-titulo" className="truncate text-2xl font-semibold tracking-tight 2xl:text-4xl">
            {(abertaParaOutraEmpresa ? null : empresa.nome) ?? t("Modo TV")}
          </h1>
          <p className="text-sm text-text-muted xl:text-base 2xl:text-xl">
            {atualizadoEm === null ? (
              t("Desempenho do mês")
            ) : (
              <span data-testid="tv-atualizado">
                {t("Atualizado às")} <span className="tabular-nums">{hora(new Date(atualizadoEm), deOutroDia)}</span>
              </span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 2xl:gap-4">
          <span className="mr-2 text-3xl font-semibold tabular-nums 2xl:mr-4 2xl:text-5xl" aria-hidden data-testid="tv-relogio">
            {hora(agora)}
          </span>
          {podeTelaCheia && !telaCheia ? (
            <Button variant="outline" onClick={entrarEmTelaCheia} aria-label={t("Tela cheia")} title={t("Tela cheia")}>
              <ArrowsOutSimple aria-hidden />
            </Button>
          ) : null}
          <Button variant="outline" onClick={sair} data-testid="sair-do-modo-tv">
            <X aria-hidden />
            {t("Sair")}
            <kbd className="hidden rounded-xs border border-border px-1.5 text-xs text-text-muted sm:inline">Esc</kbd>
          </Button>
        </div>
      </header>

      {bloqueio ? <Bloqueada motivo={bloqueio} empresa={empresa} /> : null}
      {parado && atualizadoEm !== null ? (
        <p
          role="status"
          data-testid="tv-parada"
          className="flex items-start gap-3 rounded-md border border-warning bg-warning-bg px-4 py-2 text-base font-medium 2xl:text-2xl"
        >
          <Warning aria-hidden className="mt-0.5 size-5 shrink-0 2xl:size-7" />
          <span>
            {t("Não consegui atualizar os números. Estes são de")}{" "}
            <span className="tabular-nums">{hora(new Date(atualizadoEm), deOutroDia)}</span>.{" "}
            {t("A TV continua tentando sozinha.")}
          </span>
        </p>
      ) : null}
      {!veAEquipe && !bloqueio ? (
        <p className="text-sm text-text-muted xl:text-base 2xl:text-xl" data-testid="tv-so-o-que-ve">
          {t("Os números são só dos negócios que esta conta pode ver.")}
        </p>
      ) : null}

      {bloqueio ? null : (
        <>
          <Hoje estado={estadoDe(negocios)} hoje={hoje} moeda={moeda} tag={tag} />

          <div className="grid flex-1 grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] 2xl:gap-8">
            <Metas
              estado={estadoDe(metas)}
              blocos={blocos}
              temMetaNoMes={dadosDeMeta?.motivo !== "sem_meta" || !!dadosDeMeta.meta_receita}
              mes={mesLegivel(dadosDeMeta?.periodo ?? null)}
            />
            <Ranking
              estado={estadoDe(negocios)}
              ranking={d ? rankingDaTv(d, metasDoRanking) : null}
              mes={mesLegivel(hoje?.dia ?? null)}
              moeda={moeda}
              foraDaMoeda={d?.fora_da_moeda ?? 0}
            />
          </div>
        </>
      )}
    </div>
  );
}

/** No lugar dos números: o que houve e o que fazer. Aqui dentro porque os avisos do canto estão escondidos. */
function Bloqueada({ motivo, empresa }: { motivo: BloqueioDaTv; empresa: EmpresaDaTv }) {
  const t = useT();
  const textos: Record<BloqueioDaTv, string> = {
    sessao: t("Sua sessão expirou. Entre de novo para continuar."),
    acesso: t("Esta conta não tem mais acesso a estes números."),
    empresa: t("A empresa ativa mudou em outra aba, e os números desta TV foram retirados."),
    outra_empresa: t("Esta TV foi aberta para outra empresa. A empresa ativa agora é"),
  };
  const daAtiva = motivo === "outra_empresa";
  return (
    <div
      role="alert"
      data-testid="tv-bloqueada"
      data-motivo={motivo}
      className="flex flex-1 flex-col items-center justify-center gap-6 text-center"
    >
      <Warning aria-hidden className="size-12 text-warning 2xl:size-20" />
      <p className="max-w-4xl text-xl font-medium text-balance sm:text-3xl 2xl:text-5xl">
        {textos[motivo]}
        {daAtiva ? ` ${empresa.nome ?? "—"}.` : ""}
      </p>
      {daAtiva ? (
        <Button asChild size="lg">
          <Link href={caminhoDoModoTv(empresa.orgId)}>{t("Abrir o Modo TV desta empresa")}</Link>
        </Button>
      ) : (
        <Button size="lg" onClick={recarregarAba}>
          {t("Recarregar")}
        </Button>
      )}
    </div>
  );
}

/** O relógio da TV. Também é o que faz o aviso de "parado" aparecer quando nenhuma leitura termina. */
function useRelogio(): Date {
  const [agora, setAgora] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setAgora(new Date()), 5_000);
    return () => window.clearInterval(id);
  }, []);
  return agora;
}

/** Tab circula só dentro da TV: a tela de trás está coberta. */
function prenderFoco(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "Tab") return;
  const alvos = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]), a[href]")];
  const primeiro = alvos[0];
  const ultimo = alvos.at(-1);
  if (!primeiro || !ultimo) return;
  const foco = document.activeElement;
  if (e.shiftKey ? foco === primeiro || foco === e.currentTarget : foco === ultimo) {
    e.preventDefault();
    (e.shiftKey ? ultimo : primeiro).focus();
  }
}

/**
 * Sair (Esc ou botão) e a tela cheia do navegador. Quem fica em tela cheia é a própria TV:
 * ao sair do modo o elemento some e o navegador volta ao normal sozinho. Em tela cheia o
 * Esc é do navegador e não chega como tecla: o que se ouve é `fullscreenchange`.
 */
function useSaidaETelaCheia() {
  const router = useRouter();
  const raiz = useRef<HTMLDivElement>(null);
  const [telaCheia, setTelaCheia] = useState(false);
  const podeTelaCheia = useSyncExternalStore(semAssinatura, navegadorPermiteTelaCheia, semTelaCheiaNoServidor);

  const sair = useCallback(() => router.replace("/app/metrics"), [router]);
  const entrarEmTelaCheia = useCallback(() => {
    // Recusa do navegador (política, TV sem suporte) não é erro: o modo TV já cobre a janela.
    void raiz.current?.requestFullscreen?.().catch(() => undefined);
  }, []);

  useEffect(() => {
    raiz.current?.focus();
    // Só logo depois do clique em "Modo TV"; recarregar a página não dá esse direito.
    if (document.fullscreenEnabled && navigator.userActivation?.isActive) entrarEmTelaCheia();
  }, [entrarEmTelaCheia]);

  useEffect(() => {
    let estava = false;
    const aoMudar = () => {
      const esta = document.fullscreenElement !== null && document.fullscreenElement === raiz.current;
      setTelaCheia(esta);
      if (estava && !esta) sair();
      estava = esta;
    };
    const aoTeclar = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) sair();
    };
    document.addEventListener("fullscreenchange", aoMudar);
    window.addEventListener("keydown", aoTeclar);
    return () => {
      document.removeEventListener("fullscreenchange", aoMudar);
      window.removeEventListener("keydown", aoTeclar);
    };
  }, [sair]);

  return { raiz, telaCheia, podeTelaCheia, entrarEmTelaCheia, sair };
}

function PainelDaTv({
  titulo,
  mes,
  testId,
  children,
}: {
  titulo: string;
  mes: string | null;
  testId: string;
  children: ReactNode;
}) {
  const rd = useMarcaDasMetricas();
  return (
    <section
      data-testid={testId}
      data-rd-metricas={rd("tv-painel")}
      className="flex min-w-0 flex-col gap-4 rounded-md border border-border bg-surface p-4 sm:p-5 xl:gap-3 xl:py-4 2xl:gap-5 2xl:px-8 2xl:py-7"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 className="text-lg font-semibold 2xl:text-3xl">{titulo}</h2>
        {mes ? <span className="text-sm text-text-muted tabular-nums xl:text-base 2xl:text-xl">{mes}</span> : null}
      </div>
      {children}
    </section>
  );
}

function Recado({ children }: { children: ReactNode }) {
  return <p className="text-lg text-text-muted 2xl:text-3xl">{children}</p>;
}

function Linhas({ rotulo }: { rotulo: string }) {
  return (
    <div aria-busy="true" aria-label={rotulo} className="flex flex-col gap-4">
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-10 w-full motion-reduce:animate-none 2xl:h-16" />
      ))}
    </div>
  );
}

function Hoje({ estado, hoje, moeda, tag }: { estado: Estado; hoje: HojeDaTv | null; moeda: string; tag: string }) {
  const t = useT();
  const rd = useMarcaDasMetricas();
  // Meio-dia UTC: a data já vem no dia da empresa e não pode andar com o fuso do aparelho.
  const dia = hoje
    ? new Intl.DateTimeFormat(tag, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(
        new Date(`${hoje.dia}T12:00:00Z`),
      )
    : null;
  const cartoes = [
    { chave: "vendas", rotulo: t("Vendas"), valor: hoje?.vendas.toLocaleString(tag), destaque: true },
    { chave: "valor", rotulo: t("Valor vendido"), valor: hoje ? dinheiro(hoje.valorCents, moeda) : undefined, destaque: true },
    { chave: "criados", rotulo: t("Negócios criados"), valor: hoje?.criados.toLocaleString(tag), destaque: false },
    {
      chave: "movimentacoes",
      rotulo: t("Movimentações de etapa"),
      valor: hoje?.movimentacoes.toLocaleString(tag),
      destaque: false,
    },
  ];
  // O cartão mais comprido dita o tamanho dos quatro: mesma letra, mesma altura.
  const letras = Math.max(8, ...cartoes.map((c) => c.valor?.length ?? 0));
  return (
    <section data-testid="tv-hoje" className="flex flex-col gap-2 2xl:gap-4">
      <h2 className="text-lg font-semibold 2xl:text-3xl">
        {t("Hoje")}
        {dia ? <span className="font-normal text-text-muted"> · {dia}</span> : null}
      </h2>
      {estado === "erro" ? (
        <Recado>{t("Não consegui carregar os números de hoje. A TV continua tentando sozinha.")}</Recado>
      ) : (
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4 2xl:gap-6" aria-busy={estado === "carregando"} style={{ "--tv-letras": letras } as CSSProperties}>
          {cartoes.map((c) => (
            <div
              key={c.chave}
              data-hoje={c.chave}
              data-rd-metricas={rd("tv-painel")}
              className="@container flex min-w-0 flex-col justify-between gap-1 rounded-md border border-border bg-surface p-3 sm:px-5 2xl:p-6"
            >
              <dt className="text-sm text-text-muted xl:text-base 2xl:text-2xl">{c.rotulo}</dt>
              <dd
                data-tv-numero=""
                className={cn(
                  "font-semibold whitespace-nowrap tabular-nums",
                  c.destaque && hoje && hoje.vendas > 0 ? "text-success" : null,
                )}
              >
                {c.valor ?? <Skeleton className="h-8 w-20 motion-reduce:animate-none 2xl:h-14" />}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function Metas({
  estado,
  blocos,
  temMetaNoMes,
  mes,
}: {
  estado: Estado;
  blocos: BlocoDeMeta[];
  /** Há meta cadastrada, mesmo que não caiba mostrá-la aqui: "nenhuma cadastrada" seria falso. */
  temMetaNoMes: boolean;
  mes: string | null;
}) {
  const t = useT();
  return (
    <PainelDaTv titulo={t("Meta do mês")} mes={mes} testId="tv-metas">
      {estado === "carregando" ? <Linhas rotulo={t("Carregando a meta do mês")} /> : null}
      {estado === "erro" ? (
        <Recado>
          {t("Não consegui carregar a meta do mês — isto é uma falha de leitura, não a ausência de meta.")}
        </Recado>
      ) : null}
      {estado === "ok" && blocos.length === 0 ? (
        <Recado>
          {temMetaNoMes ? t("Nenhuma meta para mostrar aqui.") : t("Nenhuma meta cadastrada para este mês.")}
        </Recado>
      ) : null}
      {estado === "ok"
        ? blocos.slice(0, LIMITE_DE_METAS).map((b, i) => <UmaMeta key={b.chave} bloco={b} principal={i === 0} />)
        : null}
      {estado === "ok" && blocos.length > LIMITE_DE_METAS ? (
        <p className="text-sm text-text-muted xl:text-base 2xl:text-xl" data-testid="tv-mais-metas">
          +{blocos.length - LIMITE_DE_METAS}{" "}
          {rotuloPorQuantidade(blocos.length - LIMITE_DE_METAS, t("meta no Desempenho"), t("metas no Desempenho"))}
        </p>
      ) : null}
    </PainelDaTv>
  );
}

function UmaMeta({ bloco, principal }: { bloco: BlocoDeMeta; principal: boolean }) {
  const t = useT();
  // As mesmas réguas de escrita do painel "Meta do mês" do Desempenho.
  const escrever = (n: number) =>
    bloco.tipo === "receita" ? formatCents(n, bloco.meta.moeda ?? MOEDA_PADRAO) : String(n);
  const realizado = bloco.tipo === "receita" ? bloco.meta.realizado_cents : bloco.meta.realizado;
  const alvo = bloco.tipo === "receita" ? bloco.meta.alvo_cents : bloco.meta.alvo;
  const falta = bloco.tipo === "receita" ? bloco.meta.falta_cents : bloco.meta.falta;
  const dono =
    bloco.vendedor !== undefined
      ? (bloco.vendedor ?? t("Vendedor sem nome"))
      : bloco.tipo === "vendas" && bloco.funil !== undefined
        ? (bloco.funil ?? t("Funil"))
        : null;
  const nome = `${bloco.tipo === "receita" ? t("Meta de receita") : t("Vendas ganhas")}${dono ? ` · ${dono}` : ""}`;
  const { percentual, atingida } = bloco.meta;

  return (
    <div data-tv-meta={bloco.chave} className="flex flex-col gap-2 2xl:gap-3">
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="truncate text-sm text-text-muted xl:text-base 2xl:text-2xl">{nome}</p>
          <p
            className={cn(
              "font-semibold wrap-anywhere tabular-nums",
              principal ? "text-2xl xl:text-3xl 2xl:text-5xl" : "text-lg 2xl:text-3xl",
            )}
            data-tv-meta-parte="realizado"
          >
            {escrever(realizado)}
          </p>
        </div>
        <span
          data-tv-meta-parte="percentual"
          className={cn(
            "shrink-0 leading-none font-semibold tabular-nums",
            principal ? "text-5xl xl:text-6xl 2xl:text-8xl" : "text-2xl 2xl:text-5xl",
            atingida ? "text-success" : "text-accent",
          )}
        >
          {percentual}%
        </span>
      </div>
      <Progress
        valor={percentual}
        rotulo={nome}
        tom={atingida ? "sucesso" : "marca"}
        className={principal ? "h-4 2xl:h-7" : "h-2 2xl:h-4"}
        classeDoPreenchimento="motion-reduce:transition-none"
      />
      <p className="text-sm text-text-muted xl:text-base 2xl:text-2xl">
        {t("Meta")}: <span className="tabular-nums" data-tv-meta-parte="alvo">{escrever(alvo)}</span>
        {" · "}
        {atingida ? (
          t("Meta atingida.")
        ) : (
          <>
            {t("Faltam")} <span className="tabular-nums" data-tv-meta-parte="falta">{escrever(falta)}</span>
          </>
        )}
        {bloco.projecao !== null ? (
          <>
            {" · "}
            {t("Projeção para o fim do mês")}: <span className="tabular-nums">{escrever(bloco.projecao)}</span>
          </>
        ) : null}
        {bloco.tipo === "receita" && bloco.meta.parcial ? (
          <> · {t("Leitura parcial: as parcelas somam o que foi lido no período.")}</>
        ) : null}
      </p>
    </div>
  );
}

function Ranking({
  estado,
  ranking,
  mes,
  moeda,
  foraDaMoeda,
}: {
  estado: Estado;
  ranking: RankingDaTv | null;
  mes: string | null;
  moeda: string;
  foraDaMoeda: number;
}) {
  const t = useT();
  const vazio = ranking !== null && ranking.linhas.length === 0 && ranking.semDono === null;
  const contar = (n: number) => `${n} ${rotuloPorQuantidade(n, t("venda"), t("vendas"))}`;
  return (
    <PainelDaTv titulo={t("Ranking de vendedores")} mes={mes} testId="tv-ranking">
      {estado === "carregando" ? <Linhas rotulo={t("Carregando o ranking")} /> : null}
      {estado === "erro" ? (
        <Recado>{t("Não consegui carregar o ranking. A TV continua tentando sozinha.")}</Recado>
      ) : null}
      {vazio ? <Recado>{t("Nenhuma venda neste mês ainda.")}</Recado> : null}
      {ranking && ranking.linhas.length > 0 ? (
        <ol className="flex flex-col gap-1 2xl:gap-2">
          {ranking.linhas.map((l, i) => (
            <li
              key={l.id}
              data-tv-vendedor={l.id}
              className={cn(
                "flex items-center gap-3 rounded-sm px-2 py-1.5 sm:px-3 xl:py-1 2xl:gap-6 2xl:px-5 2xl:py-2",
                i === 0 ? "bg-accent-soft" : null,
              )}
            >
              <span
                className={cn(
                  "w-6 shrink-0 text-center text-xl font-semibold tabular-nums 2xl:w-10 2xl:text-4xl",
                  i === 0 ? "text-accent" : "text-text-muted",
                )}
              >
                {i + 1}
              </span>
              <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3 2xl:gap-6">
              <span className="min-w-0 flex-1">
                <span className="block wrap-break-word sm:truncate text-lg font-medium xl:text-xl 2xl:text-3xl">
                  {l.nome ?? `${t("Atendente")} ${l.id.slice(0, 8)}`}
                </span>
                <span className="block wrap-break-word sm:truncate text-xs text-text-muted tabular-nums xl:text-sm 2xl:text-xl">
                  {contar(l.vendas)}
                  {l.percentualDaMeta !== null ? ` · ${l.percentualDaMeta}% ${t("da meta")}` : ""}
                </span>
              </span>
              <span className="shrink-0 text-lg font-semibold tabular-nums xl:text-2xl 2xl:text-4xl" data-tv-valor="">
                {dinheiro(l.valorCents, moeda)}
              </span>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      {ranking && (ranking.restantes > 0 || ranking.semDono) ? (
        <p className="text-sm text-text-muted tabular-nums xl:text-base 2xl:text-xl">
          {[
            ranking.restantes > 0
              ? `+${ranking.restantes} ${rotuloPorQuantidade(ranking.restantes, t("vendedor com venda"), t("vendedores com venda"))}`
              : null,
            ranking.semDono
              ? `${t("Sem responsável")}: ${contar(ranking.semDono.vendas)}, ${dinheiro(ranking.semDono.valorCents, moeda)}`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
      {foraDaMoeda > 0 ? (
        <p className="text-sm text-text-muted xl:text-base 2xl:text-xl">
          {t("Valores em")} {moeda}. {foraDaMoeda}{" "}
          {t("negócios em outra moeda contam na quantidade e ficam fora das somas.")}
        </p>
      ) : null}
    </PainelDaTv>
  );
}
