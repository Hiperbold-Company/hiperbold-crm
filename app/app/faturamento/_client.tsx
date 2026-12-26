"use client";
/**
 * O faturamento na tela.
 *
 * ⚠️ NENHUM NÚMERO É CALCULADO AQUI. Todos vêm prontos de
 * `fn_relatorio_financeiro`, e isso é o desenho: somar na tela o que a API
 * devolve paginado é como um relatório passa a mentir sem ninguém perceber. Esta
 * tela formata e dispõe; ela não faz conta.
 *
 * A única exceção é a porcentagem de cada forma de pagamento sobre o faturado, e
 * ela é uma razão entre dois números que já vieram somados — não uma segunda
 * apuração dos mesmos dados.
 *
 * ⚠️ MOEDAS DIFERENTES NÃO SE SOMAM (#1531). Com lançamentos ou comandas em mais
 * de uma moeda no período, cada moeda ganha o seu bloco — cartões, ticket
 * médio e listas —, com os números que o relatório já devolve separados em
 * `por_moeda`. A ordem dos blocos é a única decisão da tela, e ela não é uma
 * conta: a moeda da organização primeiro, as demais em ordem alfabética.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { useTeamMembers } from "@/hooks/team/useTeamMembers";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { diaDeHojeLocal } from "@/lib/ai/pacing-knobs";
import { apiClient } from "@/lib/api/client";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { variacaoPercentual } from "@/lib/metrics/desempenho";
import { periodoAnteriorDeDias, textoDaVariacao } from "@/lib/metrics/periodo-anterior";
import { formatCents } from "@/lib/money";
import { useRedesign } from "@/lib/redesign/contexto";

import { ListaDeLancamentos, type Conta, type Lancamento } from "./_lancamentos";
import { ReceitaMensal, type SerieDaReceita } from "./_receita-mensal";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

type Forma = { nome: string; quantidade: number; total_cents: number };
type Profissional = { attendant_user_id: string | null; itens: number; comissao_cents: number };
type Servico = { nome: string; quantidade: number; total_cents: number };
type Cliente = { contact_id: string; comandas: number; total_cents: number };

/** O que o relatório devolve no topo e, com as mesmas chaves, para cada moeda. */
type Totais = {
  entradas_cents: number;
  saidas_cents: number;
  saldo_cents: number;
  comandas_finalizadas: number;
  comandas_estornadas: number;
  faturado_cents: number;
  ticket_medio_cents: number;
  por_forma: Forma[];
  por_profissional: Profissional[];
  por_servico: Servico[];
  por_cliente: Cliente[];
};

type Relatorio = Totais & {
  de: string;
  ate: string;
  por_moeda?: Record<string, Totais>;
};

/** O que `/api/v1/reports/financeiro/previsto` devolve: um balde por moeda. */
type Previsto = {
  totais: Array<{ moeda: string; ponderado_cents: number; bruto_cents: number; n: number }>;
  parcial: boolean;
};

/** O formato de `/api/v1/team/assignable`: o nome vem em `full_name`. */
type Pessoa = { user_id: string; full_name: string | null };

/**
 * O período padrão do relatório no calendário de quem usa a tela (#2935).
 * `toISOString()` dava o dia UTC: depois das 21h em Brasília o "até" pulava para
 * amanhã e, no último dia do mês, o "dia 1º" saltava para o mês seguinte. O
 * `primeiroDoMes` é derivado do MESMO `hoje` local, então os dois andam juntos.
 */
export const hoje = () => diaDeHojeLocal();
export const primeiroDoMes = () => `${hoje().slice(0, 7)}-01`;

export type PeriodoRapido = "mes" | "passado" | "trimestre" | "ano";

const doisDigitos = (n: number) => String(n).padStart(2, "0");

/**
 * Os intervalos do seletor do protótipo, no calendário de quem usa a tela, a
 * partir do mesmo `hoje` local. Texto puro (AAAA-MM-DD): sem `Date`, para o dia
 * não andar com o fuso.
 */
export function intervaloRapido(p: PeriodoRapido, dia: string): { de: string; ate: string } {
  const ano = Number(dia.slice(0, 4));
  const mes = Number(dia.slice(5, 7));
  if (p === "ano") return { de: `${ano}-01-01`, ate: dia };
  if (p === "trimestre") {
    const inicio = Math.floor((mes - 1) / 3) * 3 + 1;
    return { de: `${ano}-${doisDigitos(inicio)}-01`, ate: dia };
  }
  if (p === "passado") {
    const a = mes === 1 ? ano - 1 : ano;
    const m = mes === 1 ? 12 : mes - 1;
    const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
    return { de: `${a}-${doisDigitos(m)}-01`, ate: `${a}-${doisDigitos(m)}-${doisDigitos(ultimo)}` };
  }
  return { de: `${dia.slice(0, 7)}-01`, ate: dia };
}

const PERIODOS_RAPIDOS: PeriodoRapido[] = ["mes", "passado", "trimestre", "ano"];

/**
 * Um bloco por moeda, na ordem de `formatSomaPorMoeda` (lib/money.ts): a moeda
 * da organização primeiro, as demais em ordem alfabética do código ISO —
 * determinística, para o bloco não trocar de lugar a cada recarga.
 *
 * Sem `por_moeda` (período vazio, ou o banco ainda sem a migration 0444), um
 * bloco só com os números do topo na moeda da organização. Numa organização em
 * real é a tela de antes; em outra moeda, não.
 *
 * ponytail: nenhuma rota grava `currency` em comanda, lançamento ou recorrência
 * — as linhas nascem 'BRL' pelo default da coluna, a mesma classe de defeito que
 * a 0400 corrigiu para os negócios nascidos da conversa. Até a escrita herdar `organizations.currency`,
 * uma organização em outra moeda vê o período com movimento em R$ e o vazio na
 * moeda dela (e, sem a 0444, os totais em BRL saem com o símbolo dela). Teto
 * conhecido; o upgrade é a escrita herdar a moeda, e este fallback fica certo.
 */
function blocosPorMoeda(r: Relatorio, moedaDaOrg: string): Array<[string, Totais]> {
  const blocos = Object.entries(r.por_moeda ?? {});
  if (blocos.length === 0) return [[moedaDaOrg, r]];
  return blocos.sort(([a], [b]) =>
    a === moedaDaOrg ? -1 : b === moedaDaOrg ? 1 : a.localeCompare(b),
  );
}

const TODOS = "__todos__";

/** Um funil do seletor (o mesmo formato do filtro de Métricas). */
export type FunilDoFiltro = { id: string; name: string };

/** A parte da query com o recorte por funil e atendente (vazia sem filtro). */
export function recorteNaQuery(funil: string | null, atendente: string | null): string {
  const p = new URLSearchParams();
  if (funil) p.set("pipeline_id", funil);
  if (atendente) p.set("owner_user_id", atendente);
  const q = p.toString();
  return q ? `&${q}` : "";
}

export function Faturamento({
  podeLancar,
  moedaDaOrg,
  funis = [],
  podeEscolherAtendente = false,
  currentUserId = "",
}: {
  podeLancar: boolean;
  moedaDaOrg: string;
  funis?: FunilDoFiltro[];
  /** Gerente para cima — o mesmo piso do filtro de atendente de Métricas. */
  podeEscolherAtendente?: boolean;
  currentUserId?: string;
}) {
  const t = useT();
  const ligado = useRedesign();
  const qc = useQueryClient();
  const [de, setDe] = useState(primeiroDoMes);
  const [ate, setAte] = useState(hoje);
  // Recorte pelo negócio ao qual a comanda está ligada (funil e responsável).
  const [funil, setFunil] = useState<string | null>(null);
  const [atendente, setAtendente] = useState<string | null>(null);
  const recorte = recorteNaQuery(funil, atendente);
  const membros = useTeamMembers({ enabled: podeEscolherAtendente });

  const relatorio = useQuery({
    queryKey: ["relatorio", "financeiro", de, ate, funil, atendente],
    queryFn: async () =>
      (
        await apiClient.get<{ data: Relatorio }>(
          `/api/v1/reports/financeiro?de=${de}&ate=${ate}${recorte}`,
        )
      ).data,
  });

  // Só com o redesign ligado (desligado, nenhuma requisição nova sai): o mesmo
  // relatório no período anterior de MESMA duração, para a variação dos cartões.
  const diasAnteriores = periodoAnteriorDeDias(de, ate);
  const relatorioAnterior = useQuery({
    queryKey: ["relatorio", "financeiro", diasAnteriores?.de, diasAnteriores?.ate, funil, atendente],
    enabled: ligado && diasAnteriores !== null,
    queryFn: async () =>
      (
        await apiClient.get<{ data: Relatorio }>(
          `/api/v1/reports/financeiro?de=${diasAnteriores?.de}&ate=${diasAnteriores?.ate}${recorte}`,
        )
      ).data,
  });

  // O "Previsto" é uma foto de hoje (negócios abertos × chance da etapa), não
  // depende do período escolhido, mas segue o recorte de funil e atendente.
  const previsto = useQuery({
    queryKey: ["relatorio", "financeiro", "previsto", funil, atendente],
    enabled: ligado,
    queryFn: async () =>
      (
        await apiClient.get<{ data: Previsto }>(
          `/api/v1/reports/financeiro/previsto${recorte ? `?${recorte.slice(1)}` : ""}`,
        )
      ).data,
  });

  // Série mensal de RECEITA GANHA (negócios ganhos) + meta de cada mês: só no
  // novo visual, e segue o mesmo recorte de funil e atendente. O fuso é o de quem
  // olha a tela — o mês de venda é o dele.
  const receitaMensal = useQuery({
    queryKey: ["relatorio", "financeiro", "receita-mensal", funil, atendente],
    enabled: ligado,
    queryFn: async () => {
      const fuso = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const q = `tz=${encodeURIComponent(fuso)}${recorte}`;
      return (await apiClient.get<{ data: SerieDaReceita }>(`/api/v1/reports/financeiro/receita-mensal?${q}`))
        .data;
    },
  });

  // Os nomes de quem atendeu não vêm do relatório: ele devolve o id, e juntar
  // aqui evita que a função no banco precise conhecer a tabela de equipe.
  const equipe = useQuery({
    queryKey: ["team", "assignable"],
    queryFn: async () => (await apiClient.get<{ data: Pessoa[] }>("/api/v1/team/assignable")).data,
  });

  const nomeDe = (id: string | null) => {
    if (!id) return t("Sem responsável");
    const p = (equipe.data ?? []).find((x) => x.user_id === id);
    return p ? rotuloDoMembro(p, t) : t("Sem responsável");
  };

  // Os nomes dos clientes, pelo mesmo motivo dos da equipe: o relatório devolve
  // id, e resolver aqui evita que a função no banco precise conhecer contatos.
  const contatos = useQuery({
    queryKey: ["contacts", "para-relatorio"],
    queryFn: async () =>
      (
        await apiClient.get<{ data: Array<{ id: string; display_name: string | null; name: string | null }> }>(
          "/api/v1/contacts?limit=100",
        )
      ).data,
  });

  const nomeDoContato = (id: string) =>
    rotuloDoContato(
      (contatos.data ?? []).find((x) => x.id === id),
      t,
    );

  const lancamentos = useQuery({
    queryKey: ["lancamentos", de, ate, funil, atendente],
    queryFn: async () =>
      (
        await apiClient.get<{ data: Lancamento[] }>(
          `/api/v1/financeiro/lancamentos?de=${de}&ate=${ate}${recorte}`,
        )
      ).data,
  });

  const contas = useQuery({
    queryKey: ["financeiro", "catalogo", "contas"],
    queryFn: async () =>
      (await apiClient.get<{ data: Conta[] }>("/api/v1/financeiro/catalogo/contas")).data,
  });

  // O RELATÓRIO ENTRA NA INVALIDAÇÃO junto com a lista, e não só ela: lançar uma
  // saída muda o saldo do período, e deixar o cartão com o número velho seria a
  // tela se contradizendo a três centímetros de distância.
  const recarregar = () => {
    void qc.invalidateQueries({ queryKey: ["lancamentos"] });
    void qc.invalidateQueries({ queryKey: ["relatorio", "financeiro"] });
  };

  const criar = useMutation({
    mutationFn: (corpo: Record<string, unknown>) =>
      apiClient.post("/api/v1/financeiro/lancamentos", corpo),
    onSuccess: recarregar,
    // A resposta pode se perder depois de gravar: a lista relida mostra se o lançamento entrou.
    onError: (erro) => {
      showApiError(erro);
      recarregar();
    },
  });

  const pagar = useMutation({
    mutationFn: (id: string) =>
      apiClient.patch(`/api/v1/financeiro/lancamentos/${id}`, { pay: true }),
    onSuccess: recarregar,
    onError: showApiError,
  });

  const remover = useMutation({
    mutationFn: (id: string) => apiClient.delete(`/api/v1/financeiro/lancamentos/${id}`),
    onSuccess: recarregar,
    onError: showApiError,
  });

  const r = relatorio.data;
  const blocos = r ? blocosPorMoeda(r, moedaDaOrg) : [];
  const variasMoedas = blocos.length > 1;

  return (
    <div className="flex flex-col gap-4">
      {ligado ? (
        // Período e Exportar juntos no topo direito, como no protótipo v49.
        <div data-rd-faturamento="acoes">
        <div
          role="group"
          aria-label={t("Período do relatório")}
          data-rd-faturamento="periodo"
        >
          {PERIODOS_RAPIDOS.map((id) => {
            const alvo = intervaloRapido(id, hoje());
            const ativo = alvo.de === de && alvo.ate === ate;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={ativo}
                data-ativo={ativo ? "true" : undefined}
                onClick={() => {
                  setDe(alvo.de);
                  setAte(alvo.ate);
                }}
              >
                {id === "mes"
                  ? t("Este mês")
                  : id === "passado"
                    ? t("Mês passado")
                    : id === "trimestre"
                      ? t("Trimestre")
                      : t("Ano")}
              </button>
            );
          })}
        </div>
          {/* Link simples: o navegador manda o cookie de sessão e baixa o arquivo.
              O CSV sai do mesmo relatório, com este período e a empresa da sessão. */}
          <a
            href={`/api/v1/reports/financeiro/exportar?de=${de}&ate=${ate}${recorte}`}
            download
            data-rd-faturamento="exportar"
          >
            {t("Exportar")}
          </a>
        </div>
      ) : null}

      <form className="flex flex-wrap items-end gap-2" data-rd-faturamento={ligado ? "datas" : undefined}>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("De")}
          <input
            type="date"
            value={de}
            data-testid="periodo-de"
            onChange={(e) => setDe(e.target.value)}
            className="rounded-md border border-border bg-surface-elevated p-2 text-sm text-text max-md:min-h-11"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Até")}
          <input
            type="date"
            value={ate}
            data-testid="periodo-ate"
            onChange={(e) => setAte(e.target.value)}
            className="rounded-md border border-border bg-surface-elevated p-2 text-sm text-text max-md:min-h-11"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Funil")}
          <Select
            value={funil ?? TODOS}
            onValueChange={(v) => setFunil(v === TODOS ? null : v)}
          >
            <SelectTrigger
              className="w-full sm:w-56"
              aria-label={t("Funil")}
              data-testid="faturamento-funil"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={TODOS}>{t("Todos os funis")}</SelectItem>
              {funis.map((f) => (
                <SelectItem key={f.id} value={f.id}>
                  {f.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        {podeEscolherAtendente ? (
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Atendente")}
            <Select
              value={atendente ?? TODOS}
              onValueChange={(v) => setAtendente(v === TODOS ? null : v)}
            >
              <SelectTrigger
                className="w-full sm:w-56"
                aria-label={t("Atendente")}
                data-testid="faturamento-atendente"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={TODOS}>{t("Todos os atendentes")}</SelectItem>
                {(membros.data?.data ?? [])
                  .filter((m) => m.role !== "viewer" && !m.revoked_at)
                  .map((m) => (
                    <SelectItem key={m.user_id} value={m.user_id}>
                      {rotuloDoMembro(m, t)}
                      {m.user_id === currentUserId ? ` ${t("(você)")}` : ""}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </label>
        ) : null}
      </form>

      {relatorio.isError ? (
        <p className="text-sm text-danger">{t("Não foi possível carregar o período.")}</p>
      ) : null}

      {variasMoedas ? (
        <p className="text-sm text-text-muted">
          {t("Moedas diferentes não se somam: cada uma tem o seu bloco.")}
        </p>
      ) : null}

      {/*
        Com UMA moeda o bloco entra sem moldura nem título: a tela fica
        exatamente como era. A moldura só aparece quando há o que separar.
      */}
      {ligado && receitaMensal.data ? <ReceitaMensal serie={receitaMensal.data} /> : null}

      {blocos.map(([moeda, totais], i) => {
        const bloco = (
          <BlocoDaMoeda
            moeda={moeda}
            totais={totais}
            comAviso={i === 0}
            nomeDe={nomeDe}
            nomeDoContato={nomeDoContato}
            anterior={
              relatorioAnterior.data
                ? (blocosPorMoeda(relatorioAnterior.data, moedaDaOrg).find(([m]) => m === moeda)?.[1] ?? null)
                : null
            }
            anteriorCarregado={!!relatorioAnterior.data}
            previstoCents={
              previsto.data ? (previsto.data.totais.find((x) => x.moeda === moeda)?.ponderado_cents ?? 0) : null
            }
          />
        );
        return variasMoedas ? (
          <section key={moeda} data-testid={`bloco-${moeda}`} className="flex flex-col gap-4">
            <h2 className="text-base font-semibold">{moeda}</h2>
            {bloco}
          </section>
        ) : (
          <Fragment key={moeda}>{bloco}</Fragment>
        );
      })}

      <ListaDeLancamentos
        lancamentos={lancamentos.data ?? []}
        contas={contas.data ?? []}
        // A moeda da organização é a régua do valor digitado (#3367) — mesma
        // moeda que ordena os blocos acima. A `currency` gravada na linha ainda
        // nasce no padrão do banco, BRL (ver #3379).
        moeda={moedaDaOrg}
        podeLancar={podeLancar}
        onCriar={(corpo) => criar.mutateAsync(corpo)}
        onPagar={(id) => pagar.mutate(id)}
        onRemover={(id) => remover.mutate(id)}
      />
    </div>
  );
}

/**
 * Os números de UMA moeda: cartões, resumo e as quatro listas.
 *
 * ⚠️ Todo valor aqui é da moeda do bloco, inclusive a porcentagem de cada forma
 * de pagamento, que é sobre o faturado DESTA moeda. Dividir o real pelo
 * faturado das duas moedas juntas seria a soma entre moedas voltando por
 * outra porta.
 */
function BlocoDaMoeda({
  moeda,
  totais,
  comAviso,
  nomeDe,
  nomeDoContato,
  anterior,
  anteriorCarregado,
  previstoCents,
}: {
  moeda: string;
  totais: Totais;
  comAviso: boolean;
  nomeDe: (id: string | null) => string;
  nomeDoContato: (id: string) => string;
  /** Os totais desta moeda no período anterior; `null` quando a moeda não teve movimento lá. */
  anterior: Totais | null;
  anteriorCarregado: boolean;
  /** O previsto desta moeda; `null` enquanto carrega. */
  previstoCents: number | null;
}) {
  const t = useT();
  const ligado = useRedesign();
  const tag = useTagDeIdioma();
  // Sem base (período anterior zerado, ou a moeda não existia lá) a variação é
  // "—", nunca 100%: `variacaoPercentual` devolve `null` quando o anterior é 0.
  const variacaoDe = (atual: number, antes: number | undefined) => ({
    carregando: !anteriorCarregado,
    valor: textoDaVariacao(
      variacaoPercentual(atual, antes ?? 0),
      false,
      tag,
      t("vs. período anterior"),
    ),
  });
  return (
    <>
      {ligado ? (
        <div data-rd-faturamento="kpis">
          <CartaoDoPrototipo
            titulo={t("Faturado")}
            valor={formatCents(totais.faturado_cents, moeda)}
            nota={t("Soma das comandas finalizadas.")}
            variacao={variacaoDe(totais.faturado_cents, anterior?.faturado_cents)}
          />
          <CartaoDoPrototipo
            titulo={t("Comandas finalizadas")}
            valor={String(totais.comandas_finalizadas)}
            nota={t("Comandas fechadas no período.")}
            variacao={variacaoDe(totais.comandas_finalizadas, anterior?.comandas_finalizadas)}
          />
          <CartaoDoPrototipo
            titulo={t("Ticket médio")}
            valor={formatCents(totais.ticket_medio_cents, moeda)}
            nota={t("Valor médio de cada venda.")}
            variacao={variacaoDe(totais.ticket_medio_cents, anterior?.ticket_medio_cents)}
          />
          <CartaoDoPrototipo
            titulo={t("Previsto")}
            valor={previstoCents === null ? "—" : formatCents(previstoCents, moeda)}
            nota={t("Negócios abertos × chance de ganho.")}
            // O previsto é uma foto de hoje: não há "período anterior" para comparar.
            variacao={{ carregando: false, valor: null }}
          />
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Cartao titulo={t("Entrou")} valor={formatCents(totais.entradas_cents, moeda)} destaque />
        <Cartao titulo={t("Saiu")} valor={formatCents(totais.saidas_cents, moeda)} />
        <Cartao titulo={t("Saldo")} valor={formatCents(totais.saldo_cents, moeda)} destaque />
        {/* Com a chave ligada o KPI "Ticket médio" de cima já o mostra. */}
        {ligado ? null : (
          <Cartao titulo={t("Ticket médio")} valor={formatCents(totais.ticket_medio_cents, moeda)} />
        )}
      </div>

      <p className="text-sm text-text-muted" data-testid="resumo-de-comandas">
        {totais.comandas_finalizadas} {t("comanda(s) finalizada(s)")}
        {totais.comandas_estornadas > 0
          ? `, ${totais.comandas_estornadas} ${t("estornada(s)")}`
          : ""}
        {" · "}
        {formatCents(totais.faturado_cents, moeda)} {t("faturado")}
      </p>

      {/*
        ⚠️ O FATURADO E O QUE ENTROU PODEM DIFERIR, e isso não é defeito: uma
        comanda fechada hoje pode ter lançamento com data de amanhã, e um
        lançamento manual (aluguel, material) não veio de comanda nenhuma.
        Comparar os dois é erro de leitura, e o aviso existe para que ninguém
        passe a tarde procurando a diferença. Com várias moedas, ele entra só no
        primeiro bloco: repetido em cada um, viraria ruído que ninguém lê.
      */}
      {comAviso ? (
        <p className="text-xs text-text-muted">
          {t(
            "O faturado soma comandas; o que entrou soma lançamentos pagos. Os dois não precisam bater.",
          )}
        </p>
      ) : null}

      <Tabela titulo={t("Por forma de pagamento")} vazio={t("Nenhuma comanda no período.")}>
        {totais.por_forma.map((f) => (
          <tr key={f.nome} className="border-b border-border/60">
            <td className="py-1">{f.nome}</td>
            <td className="py-1 text-right text-text-muted">{f.quantidade}</td>
            <td className="py-1 text-right tabular-nums">{formatCents(f.total_cents, moeda)}</td>
            <td className="py-1 text-right text-text-muted">
              {totais.faturado_cents > 0
                ? `${Math.round((f.total_cents / totais.faturado_cents) * 100)}%`
                : "—"}
            </td>
          </tr>
        ))}
      </Tabela>

      <Tabela titulo={t("Serviços que mais faturaram")} vazio={t("Nenhum item no período.")}>
        {totais.por_servico.map((sv) => (
          <tr key={sv.nome} className="border-b border-border/60">
            <td className="py-1">{sv.nome}</td>
            <td className="py-1 text-right text-text-muted">{sv.quantidade}</td>
            <td className="py-1 text-right tabular-nums" colSpan={2}>
              {formatCents(sv.total_cents, moeda)}
            </td>
          </tr>
        ))}
      </Tabela>

      <Tabela titulo={t("Clientes que mais gastaram")} vazio={t("Nenhum cliente no período.")}>
        {totais.por_cliente.map((c) => (
          <tr key={c.contact_id} className="border-b border-border/60">
            <td className="py-1">{nomeDoContato(c.contact_id)}</td>
            <td className="py-1 text-right text-text-muted">{c.comandas}</td>
            <td className="py-1 text-right tabular-nums" colSpan={2}>
              {formatCents(c.total_cents, moeda)}
            </td>
          </tr>
        ))}
      </Tabela>

      <Tabela titulo={t("Comissão por pessoa")} vazio={t("Nenhuma comissão no período.")}>
        {totais.por_profissional.map((p) => (
          <tr key={p.attendant_user_id ?? "sem"} className="border-b border-border/60">
            <td className="py-1">{nomeDe(p.attendant_user_id)}</td>
            <td className="py-1 text-right text-text-muted">{p.itens}</td>
            <td className="py-1 text-right tabular-nums" colSpan={2}>
              {formatCents(p.comissao_cents, moeda)}
            </td>
          </tr>
        ))}
      </Tabela>
    </>
  );
}

function CartaoDoPrototipo({
  titulo,
  valor,
  nota,
  variacao,
}: {
  titulo: string;
  valor: string;
  nota: string;
  variacao: { carregando: boolean; valor: { texto: string; bom: boolean } | null };
}) {
  return (
    <div data-rd-faturamento="kpi">
      <p data-rd-faturamento="kpi-titulo">{titulo}</p>
      <p data-rd-faturamento="kpi-valor">{valor}</p>
      <p data-rd-faturamento="kpi-nota">{nota}</p>
      <p
        data-rd-faturamento="kpi-variacao"
        data-bom={variacao.valor ? String(variacao.valor.bom) : undefined}
      >
        {variacao.carregando ? "" : (variacao.valor?.texto ?? "—")}
      </p>
    </div>
  );
}

function Cartao({
  titulo,
  valor,
  destaque,
}: {
  titulo: string;
  valor: string;
  destaque?: boolean;
}) {
  return (
    <div className="rounded-md border border-border p-3">
      <p className="text-xs text-text-muted">{titulo}</p>
      <p className={`tabular-nums ${destaque ? "text-xl font-semibold" : "text-lg"}`}>{valor}</p>
    </div>
  );
}

function Tabela({
  titulo,
  vazio,
  children,
}: {
  titulo: string;
  vazio: string;
  children: React.ReactNode;
}) {
  const temLinha = Array.isArray(children) ? children.length > 0 : Boolean(children);
  return (
    <section className="rounded-md border border-border p-3">
      <h2 className="mb-2 text-sm font-semibold">{titulo}</h2>
      {temLinha ? (
        <table className="w-full text-sm">
          <tbody>{children}</tbody>
        </table>
      ) : (
        <p className="text-sm text-text-muted">{vazio}</p>
      )}
    </section>
  );
}
