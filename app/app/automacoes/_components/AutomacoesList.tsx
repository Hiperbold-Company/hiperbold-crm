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
  const data_ = (iso: string) => dataDaUltimaExecucao(iso, idioma, fuso);

  // Com a chave ligada, `acoes` e `conteudo` deixam o CSS subir estes botões para a
  // faixa do título (v49) sem mover elemento nenhum: desligada, nenhum atributo.
  const botaoNova = (
    <div className="flex w-full items-start gap-2 sm:w-auto" data-rd-automacoes={rd("acoes")}>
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
              <Input
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder={t("Buscar pelo nome")}
                aria-label={t("Buscar pelo nome")}
                className="w-full sm:w-56"
                data-testid="busca-de-automacoes"
                data-rd-automacoes={rd("busca")}
              />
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
  bloqueado,
}: {
  linha: LinhaDaLista;
  data_: (iso: string) => string;
  /** Teto de automações do plano cheio (follow-up não conta): duplicar seria recusado. */
  bloqueado: boolean;
}) {
  const t = useT();
  const rd = useMarcaDasAutomacoes();
  return (
    <li data-testid={`linha-${a.tipo}`} data-id={a.id}>
      <Card className="flex h-full flex-col gap-3 p-4 transition-colors hover:border-accent-400" data-rd-automacoes={rd("cartao")}>
        <Link href={a.href} className="flex flex-1 flex-col gap-2" data-rd-automacoes={rd("cartao-corpo")}>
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
          {a.tipo === "regra" && (
            <p className="text-xs text-text-muted">
              {a.conversivel
                ? t("Dá para passar para o formato novo. Abra para ver como fica.")
                : t("Regra antiga — continua funcionando; abra na tela antiga.")}
            </p>
          )}
          <p className="text-xs text-text-muted">
            {a.ultimaExecucao ? `${t("Última execução em")} ${data_(a.ultimaExecucao)}` : t("Ainda não rodou")}
          </p>
        </Link>
        {a.tipo === "automacao" && (
          <div className="flex items-center justify-between gap-2 border-t border-border pt-2" data-rd-automacoes={rd("cartao-rodape")}>
            <Link href={`/app/automacoes/${a.id}/execucoes`} className="text-xs text-accent-600 hover:underline">
              {t("Ver execuções")}
            </Link>
            <div className="flex flex-wrap items-center justify-end gap-1">
              <DuplicarAutomacaoButton flowId={a.id} tipo="automacao" bloqueado={bloqueado} />
              <ExportarAutomacaoButton flowId={a.id} />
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
