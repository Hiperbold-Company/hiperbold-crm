"use client";

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";

/**
 * A tela de execuções de IA.
 *
 * Abre pelo RESUMO, não pela lista. A pergunta que traz alguém aqui é "está
 * tudo bem?", e obrigar a ler cem linhas para descobrir isso é como um painel
 * de log para de ser aberto. A lista completa fica logo abaixo, para quem já
 * sabe o que procura.
 *
 * Cada falha mostra três coisas, nesta ordem: o que o CLIENTE viu acontecer, o
 * que fazer a respeito, e só então a mensagem crua do provedor. A ordem é a
 * decisão de desenho mais importante aqui — invertê-la faz a tela abrir com
 * jargão e devolve ao operador o trabalho de adivinhação que ela veio acabar.
 */
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { SeloDeStatus } from "@/components/redesign/SeloDeStatus";
import { useMarcaDasAutomacoes } from "@/lib/redesign/automacoes";
import { useRedesign } from "@/lib/redesign/contexto";
import { PROVEDOR_DO_JEV } from "@/lib/ai/decisao/credencial";
import { RoteamentoResultados } from "./RoteamentoResultados";

interface Execucao {
  id: string;
  purpose: string;
  pontoRotulo: string;
  provider: string;
  provedorRotulo: string;
  model: string;
  status: string;
  error_code: string | null;
  error_message: string | null;
  http_status: number | null;
  consequencia: string | null;
  oQueFazer: string | null;
  porQueEsteModelo: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_cents: number | null;
  latency_ms: number | null;
  created_at: string;
  /** Nome do agente da execução; `null` quando ela não é de um agente (ou é anterior ao registro). */
  agente_nome?: string | null;
  /** O que a execução fez, em frase já traduzida; ausente/`null` quando não há execução de agente por trás. */
  frase?: string | null;
}

interface Resumo {
  total: number;
  erros: number;
  /** Execuções da empresa no mês e hoje (fuso dela); `null`/ausente = sem o dado. */
  no_mes?: number | null;
  hoje?: number | null;
  porCodigo: Array<{ codigo: string; quantas: number; oQueFazer: string | null }>;
}

function duracao(ms: number | null): string {
  if (ms === null) return "—";
  return ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} s`;
}

export function ExecucoesDeIa() {
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  const ligado = useRedesign();
  const rd = useMarcaDasAutomacoes();
  const [execucoes, setExecucoes] = useState<Execucao[] | null>(null);
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [soErros, setSoErros] = useState(false);
  // O provedor mora na URL, e não em estado: é por ela que o cartão do Jev
  // traz a pessoa já filtrada ("Ver as decisões do Jev").
  const router = useRouter();
  const pathname = usePathname();
  const parametros = useSearchParams();
  const provider = parametros.get("provider");
  const abaRoteamento = parametros.get("tab") === "roteamento";
  const soOJev = provider === PROVEDOR_DO_JEV;

  const carregar = useCallback(async () => {
    // Mesmo tratamento do painel de provedores, e pela mesma razão medida lá:
    // sem ele, uma resposta não-JSON prende a tela em "Carregando…" sem nada
    // explicando — a falha muda que estas telas existem para acabar.
    try {
      const busca = new URLSearchParams();
      if (soErros) busca.set("status", "erro");
      if (provider) busca.set("provider", provider);
      const res = await fetch(`/api/v1/ai/runs${busca.toString() ? `?${busca}` : ""}`);
      const texto = await res.text();
      let json: { data?: { execucoes: Execucao[]; resumo: Resumo }; error?: { message?: string } };
      try {
        json = JSON.parse(texto);
      } catch {
        setErro(`${t("resposta inesperada do servidor")} (${res.status}): ${texto.slice(0, 200)}`);
        return;
      }
      if (!res.ok) {
        setErro(
          json?.error?.message ? t(json.error.message) : `${t("não consegui carregar")} (${res.status})`,
        );
        return;
      }
      setErro(null);
      setExecucoes(json.data!.execucoes);
      setResumo(json.data!.resumo);
    } catch (e) {
      setErro(e instanceof Error ? e.message : t("não consegui falar com o servidor"));
    }
  }, [soErros, provider, t]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  if (abaRoteamento) return <RoteamentoResultados />;

  if (erro) {
    return (
      <div className="p-6" data-rd-automacoes={rd("pagina")}>
        <Card className="border-destructive/40 p-6">
          <h2 className="font-medium">{t("Não consegui carregar as execuções")}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{erro}</p>
          <Button className="mt-4" variant="outline" onClick={() => void carregar()}>
            {t("Tentar de novo")}
          </Button>
        </Card>
      </div>
    );
  }

  if (!execucoes || !resumo) {
    return <div className="p-6 text-sm text-muted-foreground" data-rd-automacoes={rd("pagina")}>{t("Carregando…")}</div>;
  }

  if (ligado) {
    const falhou = (e: Execucao) => e.status === "erro";
    const nFalhas = execucoes.filter(falhou).length;
    const certas = resumo.total - resumo.erros;
    const jevExiste = soOJev || execucoes.some((e) => e.provider === PROVEDOR_DO_JEV);
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-testid="execucoes-de-ia">
        <ListaPadrao<Execucao>
          pontaAPonta
          resumoNoCabecalho
          rotulo={t("Execuções")}
          descricao={t("O que a IA fez e, quando falhou, o que aconteceu e o que fazer.")}
          acoes={
            <a
              href="/app/ai/runs?tab=roteamento"
              className="inline-flex h-9 items-center rounded-lg border border-[var(--color-border-strong)] px-3 text-sm font-medium text-[var(--color-text)] hover:bg-[var(--color-surface-elevated)]"
            >
              {t("Roteamento")}
            </a>
          }
          resumo={[
            { rotulo: t("Execuções"), valor: String(resumo.total) },
            {
              rotulo: t("Deram certo"),
              valor: resumo.total > 0 ? `${Math.round((certas / resumo.total) * 100)}%` : "—",
            },
            { rotulo: t("Falharam"), valor: String(resumo.erros) },
            ...(typeof resumo.no_mes === "number" ? [{ rotulo: t("No mês"), valor: String(resumo.no_mes) }] : []),
            ...(typeof resumo.hoje === "number" ? [{ rotulo: t("Hoje"), valor: String(resumo.hoje) }] : []),
          ]}
          contador={(n, total) =>
            t("{n} de {total} execuções").replace("{n}", String(n)).replace("{total}", String(total))
          }
          busca={{ placeholder: t("Buscar por ação ou modelo") }}
          pilulas={[
            { id: "todos", rotulo: t("Todos"), contagem: execucoes.length },
            { id: "ok", rotulo: t("Deu certo"), contagem: execucoes.length - nFalhas },
            { id: "erro", rotulo: t("Falhou"), contagem: nFalhas },
          ]}
          colunas={[
            {
              id: "acao",
              titulo: t("O que fez"),
              celula: (e) => <span className="block max-w-[360px] truncate font-semibold">{e.frase ?? t(e.pontoRotulo)}</span>,
            },
            {
              id: "agente",
              titulo: t("Agente"),
              celula: (e) => (
                <span className="block max-w-[200px] truncate rd-fs-13 text-[var(--color-text-muted)]">
                  {e.agente_nome ?? "—"}
                </span>
              ),
            },
            {
              id: "modelo",
              titulo: t("Modelo"),
              celula: (e) => (
                <span className="block max-w-[300px] truncate rd-fs-13 text-[var(--color-text-muted)]">
                  {e.provedorRotulo} · {e.model}
                </span>
              ),
            },
            {
              id: "resultado",
              titulo: t("Resultado"),
              celula: (e) => (
                <SeloDeStatus tom={falhou(e) ? "erro" : "ok"}>{falhou(e) ? t("Falhou") : t("Deu certo")}</SeloDeStatus>
              ),
            },
            { id: "duracao", titulo: t("Duração"), celula: (e) => <span className="tabular-nums">{duracao(e.latency_ms)}</span> },
            {
              id: "quando",
              titulo: t("Quando"),
              celula: (e) => (
                <span className="whitespace-nowrap">{new Date(e.created_at).toLocaleString(tagDoIdioma)}</span>
              ),
            },
          ]}
          linhas={execucoes}
          chave={(e) => e.id}
          filtrar={(e, { busca, pilula }) =>
            (pilula === "todos" || falhou(e) === (pilula === "erro")) &&
            `${e.frase ?? ""} ${t(e.pontoRotulo)} ${e.model} ${e.provedorRotulo}`.toLowerCase().includes(busca.trim().toLowerCase())
          }
          filtrosExtras={
            jevExiste || resumo.erros > 0 ? (
              <>
                {jevExiste ? (
                  <Button
                    size="sm"
                    variant={soOJev ? "default" : "outline"}
                    aria-pressed={soOJev}
                    onClick={() =>
                      router.replace(soOJev ? pathname : `${pathname}?provider=${PROVEDOR_DO_JEV}`)
                    }
                    data-testid="filtro-jev"
                  >
                    {soOJev ? t("Mostrando só o Jev") : t("Só o Jev")}
                  </Button>
                ) : null}
                {resumo.erros > 0 ? (
                  <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="resumo">
                    {resumo.porCodigo.map((c) => (
                      <li key={c.codigo} className="text-sm text-[var(--color-text-muted)]">
                        <strong className="mr-1.5 text-[var(--color-text)]">{c.quantas}×</strong>
                        {c.oQueFazer ? t(c.oQueFazer) : c.codigo}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : undefined
          }
          tituloDoPainel={(e) => t(e.pontoRotulo)}
          painel={(e) => (
            <div className="space-y-3 text-sm" data-testid={`execucao-${e.id}`}>
              <SeloDeStatus tom={falhou(e) ? "erro" : "ok"}>{falhou(e) ? t("Falhou") : t("Deu certo")}</SeloDeStatus>
              <p className="font-mono text-xs text-[var(--color-text-muted)]">
                {e.provedorRotulo} · {e.model}
              </p>
              {falhou(e) ? (
                <>
                  {e.consequencia ? (
                    <p data-testid="consequencia">
                      <span className="font-medium">{t("O que aconteceu:")}</span> {t(e.consequencia)}
                    </p>
                  ) : null}
                  {e.oQueFazer ? (
                    <p className="text-[var(--color-text-muted)]" data-testid="o-que-fazer">
                      <span className="font-medium">{t("O que fazer:")}</span> {t(e.oQueFazer)}
                    </p>
                  ) : null}
                  {e.error_message ? (
                    <details className="text-xs text-[var(--color-text-muted)]">
                      <summary className="cursor-pointer">{t("Mensagem técnica do provedor")}</summary>
                      <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-[var(--color-surface-elevated)] p-2">
                        {e.error_message}
                        {e.http_status ? `\n(${t("código")} ${e.http_status})` : ""}
                      </pre>
                    </details>
                  ) : null}
                </>
              ) : (
                <p className="text-xs text-[var(--color-text-muted)]">
                  {e.input_tokens + e.output_tokens} {t("tokens")}
                  {e.latency_ms !== null ? ` · ${e.latency_ms} ms` : ""}
                </p>
              )}
              <p className="text-xs text-[var(--color-text-muted)]">
                {new Date(e.created_at).toLocaleString(tagDoIdioma)}
                {e.porQueEsteModelo ? ` · ${t(e.porQueEsteModelo)}` : ""}
              </p>
            </div>
          )}
          vazio={
            soOJev
              ? t("O Jev ainda não mediu nenhuma mensagem.")
              : t("Nenhuma execução ainda. Assim que o agente atender alguém, aparece aqui.")
          }
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl p-6" data-testid="execucoes-de-ia" data-rd-automacoes={rd("pagina")}>
      <header className="mb-6" data-rd-automacoes={rd("cabecalho")}>
        <h1 className="text-2xl font-semibold tracking-tight" data-rd-automacoes={rd("titulo")}>{t("Execuções de IA")}</h1>
        <div className="mt-2 flex gap-3 text-sm" data-rd-automacoes={rd("abas")}><span aria-current="page" className="font-medium">{t("Execuções")}</span><a href="/app/ai/runs?tab=roteamento" className="underline">{t("Roteamento")}</a></div>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground" data-rd-automacoes={rd("descricao")}>
          {t(
            "Tudo que a inteligência artificial fez por aqui — e, quando algo falhou, o que aconteceu e o que fazer.",
          )}
        </p>
      </header>

      {/* O resumo responde "está tudo bem?" antes da lista. */}
      <Card className="mb-6 p-4" data-testid="resumo" data-rd-automacoes={rd("resumo")}>
        {resumo.erros === 0 ? (
          <p className="text-sm">
            <span className="font-medium text-success-fg">
              {t("Nenhuma falha")}
            </span>{" "}
            {t("nas últimas")} {resumo.total} {t("execuções.")}
          </p>
        ) : (
          <div>
            <p className="text-sm font-medium text-destructive" data-testid="tem-falhas">
              {resumo.erros} {t("de")} {resumo.total} {t("execuções falharam.")}
            </p>
            <ul className="mt-3 space-y-2">
              {resumo.porCodigo.map((c) => (
                <li key={c.codigo} className="text-sm">
                  <Badge variant="outline" className="mr-2 font-mono text-xs">
                    {c.quantas}×
                  </Badge>
                  {c.oQueFazer ? t(c.oQueFazer) : c.codigo}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      <div className="mb-3 flex flex-wrap gap-2" data-rd-automacoes={rd("barra")}>
        <Button
          size="sm"
          variant={soErros ? "default" : "outline"}
          onClick={() => setSoErros((v) => !v)}
          data-testid="filtro-erros"
        >
          {soErros ? t("Mostrando só as falhas") : t("Ver só as falhas")}
        </Button>
        {/* Só onde o Jev existe: numa instalação sem ele, o filtro seria ruído. */}
        {(soOJev || execucoes.some((e) => e.provider === PROVEDOR_DO_JEV)) && (
          <Button
            size="sm"
            variant={soOJev ? "default" : "outline"}
            aria-pressed={soOJev}
            onClick={() =>
              router.replace(soOJev ? pathname : `${pathname}?provider=${PROVEDOR_DO_JEV}`)
            }
            data-testid="filtro-jev"
          >
            {soOJev ? t("Mostrando só o Jev") : t("Só o Jev")}
          </Button>
        )}
      </div>

      {execucoes.length === 0 ? (
        <Card className="p-6 text-sm text-muted-foreground" data-testid="lista-vazia" data-rd-automacoes={rd("vazio")}>
          {soErros
            ? t("Nenhuma falha registrada.")
            : soOJev
              ? t("O Jev ainda não mediu nenhuma mensagem.")
              : t("Nenhuma execução ainda. Assim que o agente atender alguém, aparece aqui.")}
        </Card>
      ) : (
        <div className="space-y-2" data-rd-automacoes={rd("lista")}>
          {execucoes.map((e) => (
            <Card
              key={e.id}
              className={e.status === "erro" ? "border-destructive/40 p-4" : "p-4"}
              data-testid={`execucao-${e.id}`}
              data-rd-automacoes={rd("item")}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{t(e.pontoRotulo)}</span>
                  {e.status === "erro" && (
                    <Badge variant="destructive" className="text-xs">
                      {t("falhou")}
                    </Badge>
                  )}
                </div>
                <span className="font-mono text-xs text-muted-foreground">
                  {e.provedorRotulo} · {e.model}
                </span>
              </div>

              {e.status === "erro" ? (
                <div className="mt-2 space-y-2 text-sm">
                  {/* 1º: o que o CLIENTE viu. */}
                  {e.consequencia && (
                    <p data-testid="consequencia">
                      <span className="font-medium">{t("O que aconteceu:")}</span> {t(e.consequencia)}
                    </p>
                  )}
                  {/* 2º: o que fazer. */}
                  {e.oQueFazer && (
                    <p className="text-muted-foreground" data-testid="o-que-fazer">
                      <span className="font-medium">{t("O que fazer:")}</span> {t(e.oQueFazer)}
                    </p>
                  )}
                  {/* 3º: só então, o texto cru — para quem for investigar. */}
                  {e.error_message && (
                    <details className="text-xs text-muted-foreground">
                      <summary className="cursor-pointer">{t("Mensagem técnica do provedor")}</summary>
                      <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2">
                        {e.error_message}
                        {e.http_status ? `\n(${t("código")} ${e.http_status})` : ""}
                      </pre>
                    </details>
                  )}
                </div>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">
                  {e.input_tokens + e.output_tokens} {t("tokens")}
                  {e.latency_ms !== null ? ` · ${e.latency_ms} ms` : ""}
                </p>
              )}

              <p className="mt-2 text-xs text-muted-foreground">
                {new Date(e.created_at).toLocaleString(tagDoIdioma)}
                {e.porQueEsteModelo ? ` · ${t(e.porQueEsteModelo)}` : ""}
              </p>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
