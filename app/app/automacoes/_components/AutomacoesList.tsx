"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useMemo, useState } from "react";

import { AvisoDeLimiteDoPlano } from "@/components/billing/AvisoDeLimiteDoPlano";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FlowStatusBadge } from "@/app/app/ai/followups/_components/FlowStatusBadge";
import { DeleteFollowupFlowButton } from "@/app/app/ai/followups/_components/DeleteFollowupFlowButton";
import {
  useCreateFollowupFlow,
  useFollowupFlows,
  type FollowupFlowPointerRow,
} from "@/hooks/followup/useFollowupFlows";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDasAutomacoes } from "@/lib/redesign/automacoes";
import { useRedesign } from "@/lib/redesign/contexto";
import { ordenarBarra, useAcaoNoTitulo } from "@/lib/redesign/acao-no-titulo";
import { dataDaUltimaExecucao } from "@/lib/automacoes/data-da-lista";
import { useFusoDaOrganizacao } from "@/hooks/auth/AuthProvider";
import { ErroComRetry } from "@/components/empty/ErroComRetry";
import { FlowArrow, Plus } from "@/lib/ui/icons";
import { AcoesNoCelular } from "@/components/shell/AcoesNoCelular";
import { FiltrosNoCelular } from "@/components/shell/FiltrosNoCelular";
import {
  ROTULO_DO_TIPO,
  TIPOS_DA_LISTA,
  filtrarLista,
  montarListaUnica,
  type LinhaDaLista,
  type PonteiroDaLista,
  type RegraDaLista,
  type TipoDaLista,
} from "@/lib/automacoes/lista-unica";

import { variacaoPercentual, type NegociosCriados } from "@/lib/automacoes/negocios-criados";
import { DuplicarAutomacaoButton } from "./DuplicarAutomacaoButton";
import { ExportarAutomacaoButton } from "./ExportarAutomacaoButton";
import { ImportarAutomacaoDialog } from "./ImportarAutomacaoDialog";
import { ModelosDeAutomacaoDialog, type OpcaoDeCampo, type OpcaoDeEtapa } from "./ModelosDeAutomacaoDialog";

/** "Todos" + os três tipos, na ordem do filtro. */
const FILTROS_DE_TIPO = ["todos", ...TIPOS_DA_LISTA] as const;

export function AutomacoesList({
  initialData,
  followups = [],
  regras = [],
  ultimasExecucoes = {},
  execucoesNoMes,
  falhasNoMes,
  negociosCriados,
  etapas = [],
  camposDeData = [],
  motivoDoBloqueio = null,
  falhouNoServidor = false,
}: {
  initialData: FollowupFlowPointerRow[];
  /** Lote 5 — tela única: follow-ups e regras antigas lidos no servidor (filtro de organização). */
  followups?: PonteiroDaLista[];
  regras?: RegraDaLista[];
  ultimasExecucoes?: Record<string, string>;
  /**
   * Redesign: execuções começadas neste mês, por automação/follow-up (o servidor só manda com a
   * chave ligada e a leitura completa). `undefined` = sem o dado: nenhuma contagem aparece.
   */
  execucoesNoMes?: Record<string, number>;
  /** Redesign: execuções que falharam (`dead`) neste mês, por automação/follow-up; mesma regra de `execucoesNoMes`. */
  falhasNoMes?: Record<string, number>;
  /**
   * Redesign (B38/B39): negócios que cada AUTOMAÇÃO criou neste mês e no anterior (fuso da empresa).
   * `null` numa janela = a contagem falhou (a tela mostra "—"); `undefined` = sem o dado.
   */
  negociosCriados?: Record<string, NegociosCriados>;
  etapas?: OpcaoDeEtapa[];
  camposDeData?: OpcaoDeCampo[];
  /** D-227: o teto de automações do plano está cheio (frase pronta do servidor); `null` = pode criar. */
  motivoDoBloqueio?: string | null;
  /** A leitura das automações falhou no servidor: a lista vazia não é "nenhuma automação". */
  falhouNoServidor?: boolean;
}) {
  const t = useT();
  const acaoPrimeiro = useAcaoNoTitulo(1280);
  const rd = useMarcaDasAutomacoes();
  const ligado = useRedesign();
  const idioma = useTagDeIdioma();
  const fuso = useFusoDaOrganizacao();
  const { data, isError, refetch, isFetching } = useFollowupFlows({ initialData, surface: "automacao" });
  const [servidorFalhou, setServidorFalhou] = useState(falhouNoServidor);
  const [aberto, setAberto] = useState(false);
  const [modelosAberto, setModelosAberto] = useState(false);
  const [importarAberto, setImportarAberto] = useState(false);
  const [tipo, setTipo] = useState<TipoDaLista | "todos">("todos");
  const [busca, setBusca] = useState("");
  const todas = useMemo(
    () =>
      montarListaUnica({
        automacoes: (data ?? []).map((a) => ({ id: a.id, name: a.name, status: a.status, surface: "automacao", updated_at: a.updated_at })),
        followups,
        regras,
        ultimasExecucoes,
      }),
    [data, followups, regras, ultimasExecucoes],
  );
  const lista = filtrarLista(todas, tipo, busca);
  // Resumo do cabeçalho (v49): só o que a tela já sabe ou o servidor contou no banco (B38/B39:
  // negócios criados). Sem o dado, o item não aparece.
  const resumo = ligado ? resumoDaLista(todas, execucoesNoMes, falhasNoMes, negociosCriados, t) : [];
  const data_ = (iso: string) => dataDaUltimaExecucao(iso, idioma, fuso);

  // Com a chave ligada, `acoes` e `conteudo` deixam o CSS subir estes botões para a
  // faixa do título (v49) sem mover elemento nenhum: desligada, nenhum atributo.
  const botaoNova = (
    <div className="flex w-full items-start gap-2 sm:w-auto" data-rd-automacoes={rd("acoes")}>
      {/* v49: "Chaves secretas" na mesma linha dos botões, à esquerda de Importar. Só quando a
          ação sobe ao título (redesign, ≥1280px): o link do cabeçalho some por CSS nessa largura. */}
      {acaoPrimeiro ? (
        <Link
          href="/app/automacoes/chaves"
          className="self-center whitespace-nowrap text-sm font-medium text-accent underline-offset-4 hover:underline"
          data-rd-automacoes={rd("link-secundario")}
        >
          {t("Chaves secretas")}
        </Link>
      ) : null}
      <AcoesNoCelular
        acoes={[
          { rotulo: t("Importar"), onSelect: () => setImportarAberto(true), desativada: motivoDoBloqueio !== null },
          { rotulo: t("Usar um modelo"), onSelect: () => setModelosAberto(true), desativada: motivoDoBloqueio !== null },
        ]}
      >
      <Button
        variant="outline"
        onClick={() => setImportarAberto(true)}
        data-testid="importar-automacao-botao"
        className="w-full sm:w-auto"
        disabled={motivoDoBloqueio !== null}
      >
        {t("Importar")}
      </Button>
      <Button
        variant="outline"
        onClick={() => setModelosAberto(true)}
        data-testid="usar-modelo-de-automacao"
        className="w-full sm:w-auto"
        disabled={motivoDoBloqueio !== null}
      >
        {t("Usar um modelo")}
      </Button>
      </AcoesNoCelular>
      <div className="flex flex-1 flex-col items-end sm:flex-initial">
      <Button
        onClick={() => setAberto(true)}
        data-testid="nova-automacao"
        className="w-full sm:w-auto"
        disabled={motivoDoBloqueio !== null}
      >
        <Plus size={14} aria-hidden className="mr-2" /> {t("Nova automação")}
      </Button>
      <AvisoDeLimiteDoPlano motivo={motivoDoBloqueio} testId="aviso-limite-de-automacoes" />
      </div>
    </div>
  );

  // Parte da leitura falhou. Sem nada para mostrar, o cartão de erro ocupa a
  // tela; com follow-ups ou regras já carregados, o erro vira uma faixa acima
  // da lista — esconder o que carregou bem (e os botões de criar) era pior.
  const falhou = servidorFalhou || isError;
  const tentarDeNovo = () => {
    void refetch().then((r) => {
      if (!r.isError) setServidorFalhou(false);
    });
  };

  return (
    <div className="flex flex-col gap-4" data-rd-automacoes={rd("conteudo")}>
      {resumo.length > 0 && todas.length > 0 ? (
        <ul aria-label={t("Resumo")} className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2 xl:grid-cols-4" data-rd-automacoes={rd("kpis")}>
          {resumo.map((r) => (
            <li key={r.rotulo} className="flex flex-col gap-1 rounded-xl border border-border bg-surface px-[18px] py-4">
              <span className="rd-fs-13 text-text-muted">{r.rotulo}</span>
              <strong className="text-2xl font-bold tabular-nums">{r.valor}</strong>
              <span className="rd-fs-13 text-text-muted">{r.nota}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {falhou && todas.length > 0 ? (
        <div
          role="alert"
          data-testid="faixa-erro-automacoes"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-error/40 bg-error-bg px-4 py-2 text-sm text-error-fg"
          data-rd-automacoes={rd("faixa-erro")}
        >
          <span>{t("Não foi possível carregar as automações")}</span>
          <Button type="button" size="sm" variant="outline" onClick={tentarDeNovo} disabled={isFetching}>
            {t("Tentar novamente")}
          </Button>
        </div>
      ) : null}
      {falhou && todas.length === 0 ? (
        <Card>
          <ErroComRetry
            titulo={t("Não foi possível carregar as automações")}
            onRetry={tentarDeNovo}
            tentando={isFetching}
          />
        </Card>
      ) : todas.length === 0 ? (
        <Card className="flex flex-col items-center gap-3 p-10 text-center" data-rd-automacoes={rd("vazio")}>
          <FlowArrow size={36} aria-hidden className="text-text-muted" />
          <h2 className="font-medium">{t("Nenhuma automação ainda")}</h2>
          <p className="max-w-sm text-sm text-text-muted">
            {t(
              "Exemplo: quando um lead chegar pelo Facebook, criar o negócio no funil de vendas, pôr a tag Facebook e definir o responsável por rodízio.",
            )}
          </p>
          {botaoNova}
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3" data-rd-automacoes={rd("barra")}>
            {/* Ação na faixa do título (redesign, computador): antes no DOM, para o
                Tab seguir a ordem que o olho lê; `key` só move o nó. */}
            {ordenarBarra(acaoPrimeiro, [
            <div key="filtros" className="flex flex-wrap items-center gap-2">
              {ligado ? (
                <span className="relative inline-flex" data-rd-lupa="campo">
                  <svg className="pointer-events-none absolute left-[11px] top-3 text-text-muted" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <circle cx="11" cy="11" r="7" />
                    <path d="M20 20l-3.5-3.5" />
                  </svg>
                <Input
                  value={busca}
                  onChange={(e) => setBusca(e.target.value)}
                  placeholder={t("Buscar pelo nome")}
                  aria-label={t("Buscar pelo nome")}
                  className="w-full sm:w-56"
                  data-testid="busca-de-automacoes"
                  data-rd-automacoes={rd("busca")}
                />
                </span>
              ) : (
              <Input
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder={t("Buscar pelo nome")}
                aria-label={t("Buscar pelo nome")}
                className="w-full sm:w-56"
                data-testid="busca-de-automacoes"
                data-rd-automacoes={rd("busca")}
              />
              )}
              <FiltrosNoCelular ativos={tipo !== "todos" ? 1 : 0}>
              <div role="group" aria-label={t("Filtrar por tipo")} className="flex flex-wrap gap-1" data-rd-automacoes={rd("filtros")}>
                {FILTROS_DE_TIPO.map((v) => (
                  <Button
                    key={v}
                    type="button"
                    size="sm"
                    variant={tipo === v ? "default" : "outline"}
                    aria-pressed={tipo === v}
                    onClick={() => setTipo(v)}
                    data-testid={`filtro-tipo-${v}`}
                  >
                    {v === "todos" ? t("Todos") : t(ROTULO_DO_TIPO[v])}
                  </Button>
                ))}
              </div>
              </FiltrosNoCelular>
              {ligado ? (
                <span aria-live="polite" className="ml-auto text-sm text-text-muted" data-rd-automacoes={rd("contagem")}>
                  {lista.length === 1 ? t("1 automação") : t("{n} automações").replace("{n}", String(lista.length))}
                </span>
              ) : null}
            </div>,
            <Fragment key="acao">{botaoNova}</Fragment>,
            ])}
          </div>
          {lista.length === 0 ? (
            <p className="text-sm text-text-muted" data-rd-automacoes={rd("vazio")}>{t("Nada encontrado com esse filtro.")}</p>
          ) : (
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="lista-de-automacoes" data-rd-automacoes={rd("grade")}>
              {lista.map((a) => (
                <LinhaDaListaUnica
                  key={`${a.tipo}:${a.id}`}
                  linha={a}
                  data_={data_}
                  vezesNoMes={execucoesNoMes?.[a.id]}
                  falhasNoMes={falhasNoMes?.[a.id]}
                  negocios={negociosCriados?.[a.id]}
                  bloqueado={motivoDoBloqueio !== null}
                />
              ))}
            </ul>
          )}
        </>
      )}
      <NovaAutomacaoDialog aberto={aberto} onAberto={setAberto} />
      <ImportarAutomacaoDialog aberto={importarAberto} onAberto={setImportarAberto} />
      <ModelosDeAutomacaoDialog aberto={modelosAberto} onAberto={setModelosAberto} etapas={etapas} camposDeData={camposDeData} />
    </div>
  );
}

function LinhaDaListaUnica({
  linha: a,
  data_,
  vezesNoMes,
  falhasNoMes,
  negocios,
  bloqueado,
}: {
  linha: LinhaDaLista;
  data_: (iso: string) => string;
  /** Redesign: execuções deste mês (só automação e follow-up; `undefined` = sem o dado). */
  vezesNoMes?: number;
  /** Redesign: execuções que falharam neste mês (`undefined` = sem o dado). */
  falhasNoMes?: number;
  /** Redesign (B38/B39): negócios criados pela automação no mês e no anterior (`undefined` = sem o dado). */
  negocios?: NegociosCriados;
  /** Teto de automações do plano cheio (follow-up não conta): duplicar seria recusado. */
  bloqueado: boolean;
}) {
  const t = useT();
  const rd = useMarcaDasAutomacoes();
  const ligado = useRedesign();
  return (
    <li data-testid={`linha-${a.tipo}`} data-id={a.id}>
      <Card className="flex h-full flex-col gap-3 p-4 transition-colors hover:border-accent-400" data-rd-automacoes={rd("cartao")}>
        <Link href={a.href} className="flex flex-1 flex-col gap-2" data-rd-automacoes={rd("cartao-corpo")}>
          {ligado ? (
            <div className="flex items-start gap-2.5">
              <span className="inline-flex h-9 w-9 flex-none items-center justify-center rounded-[10px] bg-accent-soft text-accent" data-rd-automacoes={rd("icone")}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M13 3L5 14h6l-1 7 8-11h-6z" />
                </svg>
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <h3 className="truncate font-medium" title={a.nome} data-rd-automacoes={rd("cartao-nome")}>
                  {a.nome}
                </h3>
                <p className="text-xs font-medium text-text-muted" data-testid="tipo-da-linha" data-rd-automacoes={rd("cartao-tipo")}>
                  {t(ROTULO_DO_TIPO[a.tipo])}
                </p>
              </div>
            {a.tipo === "regra" ? (
              <span className="rounded-full border border-border px-2 py-0.5 text-xs text-text-muted" data-rd-automacoes={rd("estado")}>
                {a.ligado ? t("Ligada") : t("Desligada")}
              </span>
            ) : (
              <FlowStatusBadge status={a.status as FollowupFlowPointerRow["status"]} />
            )}
            </div>
          ) : (
            <>
          <div className="flex items-start justify-between gap-2">
            <h3 className="min-w-0 flex-1 truncate font-medium" title={a.nome} data-rd-automacoes={rd("cartao-nome")}>
              {a.nome}
            </h3>
            {a.tipo === "regra" ? (
              <span className="rounded-full border border-border px-2 py-0.5 text-xs text-text-muted" data-rd-automacoes={rd("estado")}>
                {a.ligado ? t("Ligada") : t("Desligada")}
              </span>
            ) : (
              <FlowStatusBadge status={a.status as FollowupFlowPointerRow["status"]} />
            )}
          </div>
          <p className="text-xs font-medium text-text-muted" data-testid="tipo-da-linha" data-rd-automacoes={rd("cartao-tipo")}>
            {t(ROTULO_DO_TIPO[a.tipo])}
          </p>
            </>
          )}
          {a.tipo === "regra" && (
            <p className="text-xs text-text-muted">
              {a.conversivel
                ? t("Dá para passar para o formato novo. Abra para ver como fica.")
                : t("Regra antiga — continua funcionando; abra na tela antiga.")}
            </p>
          )}
          {ligado ? (
            <div className="flex items-center gap-2 text-xs text-text-muted" data-rd-automacoes={rd("ultima-execucao")}>
              <span className="flex-1">
                {a.ultimaExecucao ? `${t("Última execução em")} ${data_(a.ultimaExecucao)}` : t("Ainda não rodou")}
              </span>
              {vezesNoMes !== undefined && a.tipo !== "regra" ? (
                <strong className="font-semibold text-text">
                  {vezesNoMes === 1 ? t("1 vez este mês") : t("{n} vezes este mês").replace("{n}", String(vezesNoMes))}
                </strong>
              ) : null}
              {falhasNoMes && a.tipo !== "regra" ? (
                <span className="rounded-full bg-error-bg px-2 py-0.5 font-semibold text-error-fg" data-rd-automacoes={rd("falhas")}>
                  {falhasNoMes === 1 ? t("1 falhou") : t("{n} falharam").replace("{n}", String(falhasNoMes))}
                </span>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-text-muted">
              {a.ultimaExecucao ? `${t("Última execução em")} ${data_(a.ultimaExecucao)}` : t("Ainda não rodou")}
            </p>
          )}
          {ligado && a.tipo === "automacao" && negocios ? <NegociosCriadosDoMes negocios={negocios} /> : null}
        </Link>
        {a.tipo === "automacao" && (
          <div className="flex items-center justify-between gap-2 border-t border-border pt-2" data-rd-automacoes={rd("cartao-rodape")}>
            <Link href={`/app/automacoes/${a.id}/execucoes`} className="text-xs text-accent-600 hover:underline">
              {t("Ver execuções")}
            </Link>
            <div className="flex flex-wrap items-center justify-end gap-1">
              {ligado ? <ExportarAutomacaoButton flowId={a.id} /> : null}
              <DuplicarAutomacaoButton flowId={a.id} tipo="automacao" bloqueado={bloqueado} />
              {ligado ? null : <ExportarAutomacaoButton flowId={a.id} />}
              <DeleteFollowupFlowButton flowId={a.id} flowName={a.nome} />
            </div>
          </div>
        )}
        {a.tipo === "followup" && (
          <div className="flex items-center justify-end gap-2 border-t border-border pt-2" data-rd-automacoes={rd("cartao-rodape")}>
            <DuplicarAutomacaoButton flowId={a.id} tipo="followup" />
          </div>
        )}
      </Card>
    </li>
  );
}

function NovaAutomacaoDialog({ aberto, onAberto }: { aberto: boolean; onAberto: (v: boolean) => void }) {
  const t = useT();
  const router = useRouter();
  const criar = useCreateFollowupFlow();
  const [nome, setNome] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  const enviar = (e: React.FormEvent) => {
    e.preventDefault();
    setErro(null);
    criar.mutate(
      { name: nome.trim(), surface: "automacao" },
      {
        // A automação nasce com Início (manual) → Fim: abre direto no editor.
        onSuccess: (fluxo) => router.push(`/app/automacoes/${fluxo.id}`),
        onError: (err: unknown) =>
          setErro(err instanceof Error && err.message ? t(err.message) : t("Não consegui criar a automação. Tente de novo.")),
      },
    );
  };

  return (
    <Dialog
      open={aberto}
      onOpenChange={(v) => {
        if (!v) {
          setNome("");
          setErro(null);
        }
        onAberto(v);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Nova automação")}</DialogTitle>
          <DialogDescription>
            {t("Nasce como rascunho. No editor você escolhe o gatilho e monta os passos.")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={enviar} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="automacao-nome">{t("Nome")}</Label>
            <Input
              id="automacao-nome"
              value={nome}
              onChange={(e) => setNome(e.target.value)}
              placeholder={t("Ex: Novo lead do Facebook")}
              maxLength={80}
              required
              autoFocus
            />
          </div>
          {erro && (
            <p role="alert" className="text-sm text-error-fg">
              {erro}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onAberto(false)} disabled={criar.isPending}>
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={criar.isPending || nome.trim().length === 0} data-testid="criar-automacao">
              {criar.isPending ? t("Criando…") : t("Criar automação")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * B38/B39: "N negócios criados este mês" e a variação contra o mês anterior. Contagem que falhou
 * mostra "—"; sem base no mês anterior (zero ou falha), a variação não aparece.
 */
function NegociosCriadosDoMes({ negocios }: { negocios: NegociosCriados }) {
  const t = useT();
  const variacao = variacaoPercentual(negocios.noMes, negocios.noMesAnterior);
  const n = negocios.noMes;
  return (
    <div className="flex items-center gap-2 text-xs text-text-muted" data-testid="negocios-criados-do-mes">
      <span className="flex-1">
        {n === null ? (
          <>
            {t("Negócios criados")}: —
          </>
        ) : n === 1 ? (
          t("1 negócio criado este mês")
        ) : (
          t("{n} negócios criados este mês").replace("{n}", String(n))
        )}
      </span>
      {variacao !== null ? (
        <span
          className={`rounded-full px-2 py-0.5 font-semibold ${variacao < 0 ? "bg-error-bg text-error-fg" : "bg-accent-soft text-accent"}`}
          data-testid="variacao-negocios-criados"
          title={t("contra o mês anterior")}
        >
          {`${variacao > 0 ? "+" : variacao < 0 ? "−" : ""}${Math.abs(variacao)}%`}
        </span>
      ) : null}
    </div>
  );
}

interface ItemDoResumo {
  rotulo: string;
  valor: string;
  nota: string;
}

/** Os números do cabeçalho (v49) que a lista já permite calcular, sem inventar nenhum. */
function resumoDaLista(
  todas: LinhaDaLista[],
  execucoesNoMes: Record<string, number> | undefined,
  falhasNoMes: Record<string, number> | undefined,
  negociosCriados: Record<string, NegociosCriados> | undefined,
  t: (texto: string) => string,
): ItemDoResumo[] {
  if (todas.length === 0) return [];
  const itens: ItemDoResumo[] = [
    {
      rotulo: t("Ligadas agora"),
      valor: String(todas.filter((l) => l.ligado).length),
      nota: t("de {n} automações").replace("{n}", String(todas.length)),
    },
  ];
  if (execucoesNoMes) {
    itens.push({
      rotulo: t("Rodaram este mês"),
      valor: String(Object.values(execucoesNoMes).reduce((soma, n) => soma + n, 0)),
      nota: t("execuções de automações e follow-ups"),
    });
  }
  if (negociosCriados) {
    const janelas = Object.values(negociosCriados);
    // Soma só quando TODAS as contagens vieram: total parcial seria número errado.
    const completo = janelas.every((j) => j.noMes !== null);
    const total = completo ? janelas.reduce((soma, j) => soma + (j.noMes ?? 0), 0) : null;
    const anteriorCompleto = janelas.every((j) => j.noMesAnterior !== null);
    const anterior = anteriorCompleto ? janelas.reduce((soma, j) => soma + (j.noMesAnterior ?? 0), 0) : null;
    const variacao = variacaoPercentual(total, anterior);
    itens.push({
      rotulo: t("Negócios criados"),
      valor: total === null ? "—" : String(total),
      nota:
        variacao === null
          ? t("criados pelas automações este mês")
          : `${variacao > 0 ? "+" : variacao < 0 ? "−" : ""}${Math.abs(variacao)}% ${t("contra o mês anterior")}`,
    });
  }
  itens.push({
    rotulo: t("Em rascunho"),
    valor: String(todas.filter((l) => l.tipo !== "regra" && l.status === "draft").length),
    nota: t("ainda não publicadas"),
  });
  if (falhasNoMes) {
    const comFalha = Object.values(falhasNoMes).filter((n) => n > 0).length;
    itens.push({
      rotulo: t("Precisam de atenção"),
      valor: String(comFalha),
      nota: comFalha === 0 ? t("nenhuma execução falhou este mês") : t("com execução que falhou este mês"),
    });
  }
  return itens;
}
