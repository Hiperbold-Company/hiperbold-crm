/**
 * MODO TV do Desempenho: o que a TV pede e o que ela tira da resposta. Módulo puro.
 *
 * Nenhum número nasce aqui. A TV lê as MESMAS rotas da tela Desempenho
 * (`/metrics/metas` e `/metrics/negocios`, sem filtro de funil, atendente ou tag) e só
 * escolhe o que mostrar: quem conta é o banco, com a RLS de quem está logado.
 *
 * As janelas saem do fuso da EMPRESA, não do relógio da TV: o aparelho pode estar com o
 * fuso errado, e a série diária do banco já é por dia da empresa.
 */
import { diaLocalISO, instanteDe, offsetEmMinutos, partesNoFuso } from "@/lib/agenda/fuso";
import { ApiError } from "@/lib/api/types";
import type { MetaDoMes, MetasDoMes } from "@/hooks/metrics/useMetasDoMes";
import type { DesempenhoNegocios } from "@/hooks/metrics/useDesempenho";
import type { ProgressoDaReceita, ProgressoDaReceitaDoVendedor } from "@/lib/metas/receita";
import { fimDeHoje } from "@/lib/metrics/fim-de-hoje";
import { MOEDA_PADRAO } from "@/lib/money";

/**
 * O endereço do modo TV: um modo da tela Desempenho, não uma página à parte. A empresa vai
 * junto só para ser COMPARADA com a da sessão; nunca escolhe os dados.
 */
export function caminhoDoModoTv(orgId: string): string {
  return `/app/metrics?modo=tv&empresa=${encodeURIComponent(orgId)}`;
}

/** Por que a TV parou de mostrar números. Nestes casos o último dado sai da tela. */
export type BloqueioDaTv = "sessao" | "acesso" | "empresa" | "outra_empresa";

/** Recusa que tentar de novo não resolve. Rede, 429 e 5xx devolvem `null`: o último dado fica. */
export function bloqueioDoErro(erro: unknown): BloqueioDaTv | null {
  if (!(erro instanceof ApiError)) return null;
  if (erro.status === 401) return "sessao";
  if (erro.status === 403) return "acesso";
  if (erro.status === 409) return "empresa";
  return null;
}
/** Uma leitura por minuto. */
export const INTERVALO_DA_TV_MS = 60_000;
/** Sem leitura boa por mais que isto, a TV avisa que os números estão parados. */
export const ATRASO_TOLERADO_MS = INTERVALO_DA_TV_MS * 2.5;
/** Ninguém rola uma TV: o que passa dos limites vira uma linha "+N", e a lista inteira fica no Desempenho. */
export const LIMITE_DO_RANKING = 5;
export const LIMITE_DE_METAS = 3;

const dois = (n: number) => String(n).padStart(2, "0");

/** ISO com o deslocamento do fuso: a rota de metas lê o MÊS do texto desta string. */
function isoComDeslocamento(instante: Date, fuso: string): string {
  const p = partesNoFuso(instante, fuso);
  const minutos = offsetEmMinutos(instante, fuso);
  const abs = Math.abs(minutos);
  return (
    `${p.ano}-${dois(p.mes)}-${dois(p.dia)}T${dois(p.hora)}:${dois(p.minuto)}:${dois(p.segundo)}` +
    `${minutos < 0 ? "-" : "+"}${dois(Math.floor(abs / 60))}:${dois(abs % 60)}`
  );
}

/**
 * As duas consultas da TV neste instante: a meta pelo mês inteiro (como o painel "Meta do
 * mês") e os negócios do dia 1º até o fim de hoje (como o atalho "Este mês").
 */
export function consultasDaTv(agora: Date, fuso: string): { metas: string; negocios: string } {
  const { ano, mes } = partesNoFuso(agora, fuso);
  const inicio = instanteDe({ ano, mes, dia: 1 }, fuso);
  const proximo = instanteDe(mes === 12 ? { ano: ano + 1, mes: 1, dia: 1 } : { ano, mes: mes + 1, dia: 1 }, fuso);
  return {
    metas: new URLSearchParams({
      from: isoComDeslocamento(inicio, fuso),
      to: isoComDeslocamento(proximo, fuso),
    }).toString(),
    negocios: new URLSearchParams({
      from: inicio.toISOString(),
      to: fimDeHoje(agora, fuso).toISOString(),
    }).toString(),
  };
}

export type BlocoDeMeta =
  | { tipo: "receita"; chave: string; vendedor: string | null | undefined; meta: ProgressoDaReceita; projecao: number | null }
  | { tipo: "vendas"; chave: string; vendedor: string | null | undefined; funil: string | null | undefined; meta: MetaDoMes; projecao: number | null };

/**
 * As metas na ordem da TV: receita da empresa, vendas da empresa, funis. As de vendedor só
 * entram quando não há nenhuma dessas (é o caso de quem só tem a própria meta).
 *
 * `daEmpresa: false` para quem não vê os negócios de todos: o realizado que a rota devolve a
 * essa pessoa é só o dela, e contra a meta da empresa seria um percentual falso.
 * `receitaDaEmpresa` segue o painel "Meta do mês", que só a desenha no novo visual.
 */
export function metasDaTv(m: MetasDoMes, ve: { daEmpresa: boolean; receitaDaEmpresa: boolean }): BlocoDeMeta[] {
  const vendas = (x: MetaDoMes): BlocoDeMeta => ({
    tipo: "vendas",
    chave: x.id,
    vendedor: x.escopo === "vendedor" ? (x.vendedor_nome ?? null) : undefined,
    funil: x.escopo === "funil" ? x.pipeline_nome : undefined,
    meta: x,
    projecao: x.projecao ?? null,
  });
  const receita = (x: ProgressoDaReceitaDoVendedor): BlocoDeMeta => ({
    tipo: "receita",
    chave: x.id,
    vendedor: x.vendedor_nome,
    meta: x,
    projecao: x.projecao_cents,
  });
  const daEmpresa: BlocoDeMeta[] = [
    ...(m.meta_receita && ve.receitaDaEmpresa
      ? [{ tipo: "receita" as const, chave: "receita-empresa", vendedor: undefined, meta: m.meta_receita, projecao: null }]
      : []),
    ...m.metas.filter((x) => x.escopo !== "vendedor").map(vendas),
  ];
  if (ve.daEmpresa && daEmpresa.length > 0) return daEmpresa;
  return [...(m.metas_receita_vendedores ?? []).map(receita), ...m.metas.filter((x) => x.escopo === "vendedor").map(vendas)];
}

export interface LinhaDoRanking {
  id: string;
  nome: string | null;
  vendas: number;
  valorCents: number;
  /** Percentual da meta individual (receita primeiro, senão vendas), quando ela existe. */
  percentualDaMeta: number | null;
}

export interface RankingDaTv {
  linhas: LinhaDoRanking[];
  /** Pessoas com venda que não couberam. */
  restantes: number;
  /** Vendas sem dono: contam no total, mas não disputam posição. */
  semDono: { vendas: number; valorCents: number } | null;
}

/** O ranking na ordem que o banco devolve (valor, depois quantidade), só com quem vendeu. */
export function rankingDaTv(d: DesempenhoNegocios, metas?: MetasDoMes | null): RankingDaTv {
  const comVenda = d.atendentes.filter((a) => a.ganhos > 0);
  const pessoas = comVenda.filter((a) => a.user_id !== null);
  const orfao = comVenda.find((a) => a.user_id === null);
  const percentual = (id: string) =>
    metas?.metas_receita_vendedores?.find((x) => x.vendedor_id === id)?.percentual ??
    metas?.metas.find((x) => x.escopo === "vendedor" && x.vendedor_id === id)?.percentual ??
    null;
  return {
    linhas: pessoas.slice(0, LIMITE_DO_RANKING).map((a) => ({
      id: a.user_id as string,
      nome: a.name,
      vendas: a.ganhos,
      valorCents: a.valor_ganho_cents,
      percentualDaMeta: percentual(a.user_id as string),
    })),
    restantes: Math.max(0, pessoas.length - LIMITE_DO_RANKING),
    semDono: orfao ? { vendas: orfao.ganhos, valorCents: orfao.valor_ganho_cents } : null,
  };
}

export interface HojeDaTv {
  dia: string;
  vendas: number;
  valorCents: number;
  criados: number;
  movimentacoes: number;
}

/** O dia da leitura na série diária do banco. `lidoEm` e não "agora": dado parado diz de que dia é. */
export function hojeDaTv(d: DesempenhoNegocios, lidoEm: Date, fuso: string): HojeDaTv {
  const dia = diaLocalISO(lidoEm, fuso);
  const linha = d.diario.find((x) => x.dia === dia);
  return {
    dia,
    vendas: linha?.ganhos ?? 0,
    valorCents: linha?.ganhos_valor_cents ?? 0,
    criados: linha?.criados ?? 0,
    movimentacoes: linha?.movimentacoes ?? 0,
  };
}

/**
 * A moeda dos valores: a que o banco escolheu para o recorte. Sem nenhum valor somado ele
 * devolve BRL por falta de amostra, e o zero de uma empresa em dólar sairia em real.
 */
export function moedaDaTv(d: DesempenhoNegocios, moedaDaEmpresa: string | null | undefined): string {
  const temValor = Object.values(d.cartoes).some((c) => c.valor_cents > 0) || d.fora_da_moeda > 0;
  return temValor ? d.moeda : moedaDaEmpresa?.trim().toUpperCase() || d.moeda || MOEDA_PADRAO;
}
