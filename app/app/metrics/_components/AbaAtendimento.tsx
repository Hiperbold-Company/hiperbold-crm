"use client";

/**
 * Aba ATENDIMENTO de Desempenho. Fonte: `GET /api/v1/metrics/atendimento`
 * (`fn_desempenho_atendimento`, 0982) e, na tabela de performance que a tela
 * já tinha, `GET /api/v1/metrics/attendants` com o mesmo período e atendente.
 *
 * Fora daqui por não serem medíveis no schema atual: duração do atendimento,
 * departamento e tempo para iniciar (ver cabeçalho da 0982).
 */
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useAttendantMetrics, type AttendantMetric } from "@/hooks/metrics/useAttendantMetrics";
import { useDesempenhoAtendimento } from "@/hooks/metrics/useDesempenho";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatarDuracao, variacaoPercentual } from "@/lib/metrics/desempenho";
import { formatarPercentual } from "@/lib/metrics/formatar-percentual";
import { queryDoPeriodoAnterior, textoDaVariacao } from "@/lib/metrics/periodo-anterior";
import { useMarcaDasMetricas } from "@/lib/redesign/metricas";

import { BarrasPorDia, CartaoKpi, COR, LinhasPorDia, Painel } from "./graficos";
import {
  CELULA_DE_NUMERO,
  PainelAtendimentosPorAtendente,
  PainelQuandoOsClientesEscrevem,
  PainelRankingDeAtendimento,
} from "./paineis-compartilhados";

function nome(
  a: { user_id: string | null; name: string | null; email?: string | null },
  t: (s: string) => string,
  currentUserId: string,
): string {
  if (!a.user_id) return t("Sem responsável");
  const base = a.name ?? a.email ?? `${t("Atendente")} ${a.user_id.slice(0, 8)}`;
  return a.user_id === currentUserId ? `${base} ${t("(você)")}` : base;
}

export function AbaAtendimento({
  query,
  janela,
  atendente,
  canCompare,
  currentUserId,
}: {
  query: string;
  janela: { from: string; to: string };
  atendente: string | null;
  canCompare: boolean;
  currentUserId: string;
}) {
  const t = useT();
  const { data, isLoading, isError } = useDesempenhoAtendimento(query);
  const tag = useTagDeIdioma();
  const rd = useMarcaDasMetricas();
  // Só com o redesign ligado: desligado, nenhuma requisição nova sai.
  const comVariacao = !!rd("kpi");
  const anterior = useDesempenhoAtendimento(queryDoPeriodoAnterior(query, janela), comVariacao);

  if (isLoading) return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;
  if (isError || !data) return <p className="text-sm text-destructive">{t("Erro ao carregar métricas.")}</p>;
  const d = data.data;
  const variacao = variacaoPercentual(d.cartoes.atendimentos, d.cartoes.atendimentos_anterior);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" data-testid="desempenho-cartoes-atendimento">
        <CartaoKpi
          titulo={t("Atendimentos")}
          valor={d.cartoes.atendimentos.toLocaleString()}
          detalhe={
            variacao == null
              ? t("sem base no período anterior")
              : `${formatarPercentual(variacao, tag, { comSinal: true })} ${t("vs. período anterior")}`
          }
        />
        <CartaoKpi
          titulo={t("Finalizados")}
          tom="ganho"
          valor={d.cartoes.finalizados.toLocaleString()}
          variacao={
            comVariacao && anterior.data
              ? textoDaVariacao(
                  variacaoPercentual(d.cartoes.finalizados, anterior.data.data.cartoes.finalizados),
                  false,
                  tag,
                  t("vs. período anterior"),
                )
              : null
          }
        />
        <CartaoKpi titulo={t("Em aberto")} tom="alerta" valor={d.cartoes.em_aberto.toLocaleString()} />
        <CartaoKpi
          titulo={t("Aguardando resposta")}
          tom="perda"
          valor={d.cartoes.aguardando.toLocaleString()}
          detalhe={t("cliente falou por último")}
        />
        <CartaoKpi titulo={t("1ª resposta (média)")} tom="info" valor={formatarDuracao(d.tempos.primeira_resposta_seg)} />
        <CartaoKpi
          titulo={t("Tempo de resposta (média)")}
          tom="info"
          valor={formatarDuracao(d.tempos.resposta_seg)}
          detalhe={`${d.tempos.respostas.toLocaleString()} ${t("respostas")}`}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Painel titulo={t("Atendimentos por dia")} descricao={t("Atendimentos iniciados em cada dia.")}>
          <BarrasPorDia dados={d.diario} chave="atendimentos" />
        </Painel>
        <Painel
          titulo={t("Tempo de resposta por dia")}
          descricao={t("Só respostas de pessoas; o robô não entra na conta.")}
        >
          <LinhasPorDia
            dados={d.diario}
            formatar={(n) => formatarDuracao(n)}
            series={[
              { chave: "primeira_resposta_seg", nome: t("1ª resposta"), cor: COR.primaria },
              { chave: "resposta_seg", nome: t("Resposta"), cor: COR.alerta },
            ]}
          />
        </Painel>
      </div>

      <PainelQuandoOsClientesEscrevem d={d} />

      <div className="grid gap-4 lg:grid-cols-5">
        <PainelAtendimentosPorAtendente atendentes={d.atendentes} nomeDe={(a) => nome(a, t, currentUserId)} />
        <PainelRankingDeAtendimento atendentes={d.atendentes} nomeDe={(a) => nome(a, t, currentUserId)} />
      </div>

      <PerformanceDosAtendentes
        janela={janela}
        atendente={atendente}
        canCompare={canCompare}
        currentUserId={currentUserId}
      />
    </div>
  );
}

/** A tabela que a tela já tinha (spec 13 §6), agora no período e atendente do filtro. */
function PerformanceDosAtendentes({
  janela,
  atendente,
  canCompare,
  currentUserId,
}: {
  janela: { from: string; to: string };
  atendente: string | null;
  canCompare: boolean;
  currentUserId: string;
}) {
  const t = useT();
  const { data, isLoading, isError } = useAttendantMetrics(atendente, janela);
  const linhas: AttendantMetric[] = data?.data.attendants ?? [];
  // #4918: os dois campos novos podem faltar num servidor ainda sem a migration
  // 1252 — o painel degrada para "nada a mostrar", nunca quebra a tela inteira.
  // Sem `canCompare` (papel agent) a rota não recebe `owner`: os dois blocos
  // chegariam com números da ORGANIZAÇÃO, e «Sua performance» é só do atendente.
  const semDono = (canCompare ? data?.data.no_owner : null) ?? { won: 0, lost: 0 };
  const agentes = (canCompare ? data?.data.ai_agents : null) ?? [];
  return (
    <>
    <Painel titulo={canCompare ? t("Performance por atendente") : t("Sua performance")}>
      {isLoading ? (
        <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
      ) : isError ? (
        <p className="text-sm text-destructive">{t("Erro ao carregar métricas.")}</p>
      ) : linhas.length === 0 && semDono.won + semDono.lost === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("Sem atividade no período (ganhos/perdidos, conversas ou respostas).")}
        </p>
      ) : (
        <Table className="max-md:block">
          <TableHeader className="max-md:hidden">
            <TableRow>
              <TableHead>{t("Atendente")}</TableHead>
              <TableHead className="text-right">{t("Ganhos")}</TableHead>
              {/* #4918: a parte do agente de IA DENTRO dos ganhos da linha. */}
              <TableHead className="text-right">{t("Com agente de IA")}</TableHead>
              <TableHead className="text-right">{t("Perdidos")}</TableHead>
              <TableHead className="text-right">{t("Conversas")}</TableHead>
              <TableHead className="text-right">{t("1ª resposta (média / mediana)")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="max-md:block">
            {linhas.map((a) => (
              <TableRow key={a.user_id} className="max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:py-2">
                <TableCell className="font-medium max-md:col-span-2 max-md:p-0">{nome(a, t, currentUserId)}</TableCell>
                <TableCell data-rotulo={t("Ganhos")} className={CELULA_DE_NUMERO}>
                  {a.won}
                </TableCell>
                <TableCell data-rotulo={t("Com agente de IA")} className={CELULA_DE_NUMERO}>
                  {a.won_with_agent ?? 0}
                </TableCell>
                <TableCell data-rotulo={t("Perdidos")} className={CELULA_DE_NUMERO}>
                  {a.lost}
                </TableCell>
                <TableCell data-rotulo={t("Conversas")} className={CELULA_DE_NUMERO}>
                  {a.conversations_handled}
                </TableCell>
                <TableCell
                  data-rotulo={t("1ª resposta (média / mediana)")}
                  className={`${CELULA_DE_NUMERO} max-md:col-span-2`}
                >
                  {formatarDuracao(a.avg_first_response_seconds)} ·{" "}
                  {formatarDuracao(a.median_first_response_seconds)}
                </TableCell>
              </TableRow>
            ))}
            {semDono.won + semDono.lost > 0 ? (
              <TableRow
                data-testid="linha-sem-atendente"
                className="text-muted-foreground max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:py-2"
              >
                <TableCell className="font-medium max-md:col-span-2 max-md:p-0">{t("Sem atendente")}</TableCell>
                <TableCell data-rotulo={t("Ganhos")} className={CELULA_DE_NUMERO}>{semDono.won}</TableCell>
                <TableCell data-rotulo={t("Com agente de IA")} className={CELULA_DE_NUMERO}>{"—"}</TableCell>
                <TableCell data-rotulo={t("Perdidos")} className={CELULA_DE_NUMERO}>{semDono.lost}</TableCell>
                <TableCell data-rotulo={t("Conversas")} className={CELULA_DE_NUMERO}>{"—"}</TableCell>
                <TableCell data-rotulo={t("1ª resposta (média / mediana)")} className={`${CELULA_DE_NUMERO} max-md:col-span-2`}>{"—"}</TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      )}
    </Painel>
    {agentes.length > 0 ? (
      <Painel titulo={t("Performance por agente de IA")}>
        <Table className="max-md:block">
          <TableHeader className="max-md:hidden">
            <TableRow>
              <TableHead>{t("Agente de IA")}</TableHead>
              <TableHead className="text-right">{t("Ganhos")}</TableHead>
              <TableHead className="text-right">{t("Perdidos")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="max-md:block">
            {agentes.map((agente) => (
              <TableRow
                key={agente.agent_id}
                data-testid="linha-do-agente"
                className="max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:py-2"
              >
                <TableCell className="font-medium max-md:col-span-2 max-md:p-0">{agente.name ?? t("Agente de IA")}</TableCell>
                <TableCell data-rotulo={t("Ganhos")} className={CELULA_DE_NUMERO}>{agente.won}</TableCell>
                <TableCell data-rotulo={t("Perdidos")} className={CELULA_DE_NUMERO}>{agente.lost}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="mt-2 text-xs text-muted-foreground">
          {t("Negócios em que o agente de IA é o dono no fechamento. Ganhos em que ele trabalhou a conversa de um atendente aparecem em «Com agente de IA», na tabela acima.")}
        </p>
      </Painel>
    ) : null}
    </>
  );
}
