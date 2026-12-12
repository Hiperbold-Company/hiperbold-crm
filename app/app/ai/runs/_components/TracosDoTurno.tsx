"use client";

/**
 * A TELA DO TRAÇO DO TURNO (oficial #5857, fatia que faltava do #3201).
 *
 * O expurgo (`fn_expurgar_traco_do_turno_vencido`, pelo cron de retenção) e o
 * leitor (`GET /api/v1/ai/turn-traces`) já existiam. Faltava quem LÊ: até aqui o
 * traço era escrito, podado e servido por uma rota que nenhuma tela chamava.
 *
 * ─── Por que é uma aba de "Execuções de IA", e não uma página nova ─────────
 *
 * É a mesma pergunta que traz alguém àquela tela — "o agente parou de
 * responder, o que aconteceu?" —, um nível abaixo. A rota já exige `manager` e
 * resolve a organização pela sessão; a aba herda as duas portas porque vive
 * debaixo do mesmo `page.tsx` (a porta no catálogo é a de "Execuções").
 *
 * ─── O que esta tela NÃO mostra, de propósito ──────────────────────────────
 *
 * Telefone, e-mail, nome de contato e texto de mensagem. A identificação do
 * turno é o `job_id`, e cada campo é lido UM A UM do recibo. Não se espalha o
 * objeto da linha em lugar nenhum.
 *
 * Também não mostra CUSTO EM DÓLAR: neste fork a empresa é cobrada em tokens de
 * IA, não em dólar (`tests/unit/telas-da-empresa-sem-dolar.test.ts`). O
 * oficial mostra `cost_cents` em USD; aqui a coluna é a de tokens.
 *
 * Com o redesign ligado, a lista é o padrão de lista do v2 (`ListaPadrao`, o
 * mesmo de Execuções) e o rastro abre no painel lateral. Desligado, é a tela do
 * oficial.
 */
import { useCallback, useEffect, useState } from "react";

import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { SeloDeStatus } from "@/components/redesign/SeloDeStatus";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDasAutomacoes } from "@/lib/redesign/automacoes";
import { useRedesign } from "@/lib/redesign/contexto";
import {
  codigoCurto,
  houveCorte,
  passosDoRastro,
  resumoDasFerramentas,
  type ReciboDoTraco,
} from "@/lib/traco-do-turno/leitura-do-traco";

import { AbasDasExecucoes } from "./AbasDasExecucoes";

/** Motivo que a rota dá quando a lista vem vazia — `null` quando há traço. */
type MotivoDoVazio = "nenhum_turno_na_janela" | "fora_da_retencao" | null;

interface Resposta {
  tracos: ReciboDoTraco[];
  total: number;
  motivo_do_vazio: MotivoDoVazio;
  janela: { de: string; ate: string; dias: number };
  retencao_dias: number;
  truncado_pela_retencao: boolean;
}

const ROTULO_DO_STATUS: Record<string, string> = {
  completed: "completo",
  failed: "falhou",
  aborted: "adiado",
};

/** O estado da ferramenta, do ponto de vista de quem lê o rastro. */
const ROTULO_DO_ESTADO: Record<string, string> = {
  ok: "deu certo",
  falhou: "falhou",
  bloqueada: "bloqueada",
};

const LIMITE = 50;

function tokensDoTurno(traco: ReciboDoTraco): number | null {
  if (traco.tokens_in === null && traco.tokens_out === null) return null;
  return (traco.tokens_in ?? 0) + (traco.tokens_out ?? 0);
}

function codigoDoTurno(traco: ReciboDoTraco): string | null {
  return codigoCurto(traco.job_id) ?? codigoCurto(traco.preview_run_id);
}

export function TracosDoTurno() {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  // "1 ferramentas" / "1 falharam" / "1 bloqueadas": a palavra concorda com o número.
  // As duas formas chegam já traduzidas (t() literal, que o cercado de i18n lê).
  const contagem = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;
  const ligado = useRedesign();
  const rd = useMarcaDasAutomacoes();
  const [dados, setDados] = useState<Resposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aberto, setAberto] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    // Mesmo tratamento das telas irmãs: resposta não-JSON vira frase, não um
    // "Carregando…" eterno.
    try {
      const resposta = await fetch(`/api/v1/ai/turn-traces?limite=${LIMITE}`);
      const texto = await resposta.text();
      let json: { data?: Resposta; error?: { message?: string } };
      try {
        json = JSON.parse(texto);
      } catch {
        setErro(`${t("resposta inesperada do servidor")} (${resposta.status})`);
        return;
      }
      if (!resposta.ok || !json.data) {
        setErro(json.error?.message ? t(json.error.message) : t("não consegui carregar"));
        return;
      }
      setErro(null);
      setDados(json.data);
    } catch {
      setErro(t("não consegui falar com o servidor"));
    }
  }, [t]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  if (erro) {
    return (
      <div className="mx-auto w-full max-w-5xl p-6" data-rd-automacoes={rd("pagina")}>
        <Cabecalho />
        <Card className="border-destructive/40 p-6" data-rd-automacoes={rd("faixa-erro")}>
          <h2 className="font-medium">{t("Não consegui carregar o traço do turno")}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{erro}</p>
          <Button className="mt-4" variant="outline" onClick={() => void carregar()}>
            {t("Tentar de novo")}
          </Button>
        </Card>
      </div>
    );
  }

  if (!dados) {
    return (
      <div className="mx-auto w-full max-w-5xl p-6 text-sm text-muted-foreground" data-rd-automacoes={rd("pagina")}>
        {t("Carregando…")}
      </div>
    );
  }

  const textoDoVazio =
    dados.motivo_do_vazio === "fora_da_retencao"
      ? t("O período pedido está fora do prazo de retenção: o traço já foi apagado.")
      : t("Nenhum turno nesta janela. Assim que o agente atender alguém, o traço aparece aqui.");
  const avisoDeCorte =
    dados.tracos.length >= LIMITE ? (
      <p className="text-xs text-muted-foreground" data-testid="tracos-cortados">
        {t("Mostrando os 50 turnos mais recentes desta janela.")}
      </p>
    ) : null;

  if (ligado) {
    // Só `failed` conta como falha: `aborted` ("adiado") é, por exemplo, a
    // passagem para uma pessoa, e não um defeito do turno.
    const comFalha = (traco: ReciboDoTraco) => traco.status === "failed";
    const nFalhas = dados.tracos.filter(comFalha).length;
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-testid="tracos-do-turno">
        <ListaPadrao<ReciboDoTraco>
          pontaAPonta
          resumoNoCabecalho
          rotulo={t("Traço do turno")}
          descricao={t(
            "O que o agente fez em cada turno, passo a passo: as ferramentas que chamou, as habilidades que carregou, as fontes ligadas e como terminou. Só identificadores técnicos — nenhum telefone, e-mail ou texto de conversa.",
          )}
          acoes={<AbasDasExecucoes atual="Traço do turno" className="inline-flex items-center gap-0.5" />}
          resumo={[
            { rotulo: t("Turnos"), valor: String(dados.tracos.length) },
            { rotulo: t("Falharam"), valor: String(nFalhas) },
          ]}
          busca={{ placeholder: t("Buscar por código, modelo ou ferramenta") }}
          pilulas={[
            { id: "todos", rotulo: t("Todos"), contagem: dados.tracos.length },
            // Mesmo rótulo de Execuções: "completo" em minúscula destoava das irmãs, e a
            // pílula também conta o turno adiado (só `failed` é falha).
            { id: "ok", rotulo: t("Deu certo"), contagem: dados.tracos.length - nFalhas },
            { id: "erro", rotulo: t("Falhou"), contagem: nFalhas },
          ]}
          colunas={[
            {
              id: "codigo",
              titulo: t("Turno"),
              celula: (traco) => {
                const codigo = codigoDoTurno(traco);
                return (
                  <span className="font-mono rd-fs-13" data-testid="codigo-do-turno">
                    {codigo === null ? t("sem identificador") : `#${codigo}`}
                  </span>
                );
              },
            },
            {
              id: "status",
              titulo: t("Resultado"),
              celula: (traco) => (
                <SeloDeStatus tom={traco.status === "completed" ? "ok" : traco.status === "aborted" ? "atencao" : "erro"}>
                  {t(ROTULO_DO_STATUS[traco.status] ?? "desconhecido")}
                </SeloDeStatus>
              ),
            },
            {
              id: "modelo",
              titulo: t("Modelo"),
              celula: (traco) => (
                <span className="block max-w-[260px] truncate rd-fs-13 text-[var(--color-text-muted)]">
                  {traco.provider ?? "—"} · {traco.model ?? "—"}
                </span>
              ),
              ocultarComPainel: true,
            },
            {
              id: "ferramentas",
              titulo: t("Ferramentas"),
              celula: (traco) => {
                const resumo = resumoDasFerramentas(traco.ferramentas);
                return (
                  <span className="tabular-nums">
                    {resumo.total}
                    {resumo.falharam > 0 ? ` · ${contagem(resumo.falharam, t("falhou"), t("falharam"))}` : ""}
                    {resumo.bloqueadas > 0 ? ` · ${contagem(resumo.bloqueadas, t("bloqueada"), t("bloqueadas"))}` : ""}
                  </span>
                );
              },
            },
            {
              id: "tokens",
              titulo: t("Tokens"),
              alinhar: "direita",
              celula: (traco) => <span className="tabular-nums">{tokensDoTurno(traco) ?? "—"}</span>,
              ocultarComPainel: true,
            },
            {
              id: "latencia",
              titulo: t("Duração"),
              alinhar: "direita",
              celula: (traco) => (
                <span className="tabular-nums">{traco.latency_ms !== null ? `${traco.latency_ms} ms` : "—"}</span>
              ),
              ocultarComPainel: true,
            },
            {
              id: "quando",
              titulo: t("Quando"),
              celula: (traco) => (
                <span className="whitespace-nowrap">{new Date(traco.created_at).toLocaleString(tagDoIdioma)}</span>
              ),
            },
          ]}
          linhas={dados.tracos}
          chave={(traco) => traco.id}
          filtrar={(traco, { busca, pilula }) =>
            (pilula === "todos" || comFalha(traco) === (pilula === "erro")) &&
            `${codigoDoTurno(traco) ?? ""} ${traco.provider ?? ""} ${traco.model ?? ""} ${traco.ferramentas
              .map((f) => f.nome ?? "")
              .join(" ")}`
              .toLowerCase()
              .includes(busca.trim().toLowerCase())
          }
          filtrosExtras={avisoDeCorte ?? undefined}
          tituloDoPainel={(traco) => {
            const codigo = codigoDoTurno(traco);
            return codigo === null ? t("Traço do turno") : `${t("Turno")} #${codigo}`;
          }}
          painel={(traco) => <Rastro traco={traco} />}
          vazio={<span data-testid="tracos-vazios">{textoDoVazio}</span>}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl p-6" data-testid="tracos-do-turno">
      <Cabecalho />

      {dados.tracos.length === 0 ? (
        <Card className="p-6 text-sm text-muted-foreground" data-testid="tracos-vazios">
          {textoDoVazio}
        </Card>
      ) : (
        <div className="space-y-2">
          {/* A rota ainda não tem cursor: no teto, a tela avisa em vez de cortar calada. */}
          {avisoDeCorte}
          {dados.tracos.map((traco) => {
            const resumo = resumoDasFerramentas(traco.ferramentas);
            const codigo = codigoDoTurno(traco);
            const tokens = tokensDoTurno(traco);
            const expandido = aberto === traco.id;
            return (
              <Card key={traco.id} className="p-4" data-testid={`traco-${traco.id}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm" data-testid="codigo-do-turno">
                      {codigo === null ? t("sem identificador") : `#${codigo}`}
                    </span>
                    <Badge
                      variant={traco.status === "completed" ? "default" : "destructive"}
                      className="text-xs"
                    >
                      {t(ROTULO_DO_STATUS[traco.status] ?? "desconhecido")}
                    </Badge>
                    {traco.is_dry_run && (
                      <Badge variant="outline" className="text-xs">
                        {t("prévia")}
                      </Badge>
                    )}
                  </div>
                  <span className="font-mono text-xs text-muted-foreground">
                    {traco.provider ?? "—"} · {traco.model ?? "—"}
                  </span>
                </div>

                <p className="mt-2 text-xs text-muted-foreground">
                  {new Date(traco.created_at).toLocaleString(tagDoIdioma)}
                  {` · ${contagem(resumo.total, t("ferramenta"), t("ferramentas"))}`}
                  {resumo.falharam > 0 ? ` · ${contagem(resumo.falharam, t("falhou"), t("falharam"))}` : ""}
                  {resumo.bloqueadas > 0 ? ` · ${contagem(resumo.bloqueadas, t("bloqueada"), t("bloqueadas"))}` : ""}
                  {tokens !== null ? ` · ${tokens} ${t("tokens")}` : ""}
                  {traco.latency_ms !== null ? ` · ${traco.latency_ms} ms` : ""}
                </p>

                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  aria-expanded={expandido}
                  onClick={() => setAberto(expandido ? null : traco.id)}
                  data-testid={`abrir-rastro-${traco.id}`}
                >
                  {expandido ? t("Ocultar o rastro") : t("Ver o rastro")}
                </Button>

                {expandido && <Rastro traco={traco} />}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Cabecalho() {
  const t = useT();
  const rd = useMarcaDasAutomacoes();
  return (
    <header className="mb-6" data-rd-automacoes={rd("cabecalho")}>
      <h1 className="text-2xl font-semibold tracking-tight" data-rd-automacoes={rd("titulo")}>
        {t("Traço do turno")}
      </h1>
      <AbasDasExecucoes atual="Traço do turno" />
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground" data-rd-automacoes={rd("descricao")}>
        {t(
          "O que o agente fez em cada turno, passo a passo: as ferramentas que chamou, as habilidades que carregou, as fontes ligadas e como terminou. Só identificadores técnicos — nenhum telefone, e-mail ou texto de conversa.",
        )}
      </p>
    </header>
  );
}

/**
 * O rastro encadeado do turno. Só as ferramentas levam número: elas vêm na
 * sequência em que foram chamadas. As habilidades são gravadas por nome e as
 * fontes são as LIGADAS ao agente no turno — nenhuma das duas listas é ordem de
 * tempo, e um número ali prometeria uma sequência que o traço não guarda.
 */
function Rastro({ traco }: { traco: ReciboDoTraco }) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const rd = useMarcaDasAutomacoes();
  const passos = passosDoRastro(traco);
  const ferramentas = passos.filter((passo) => passo.tipo === "ferramenta");

  return (
    <div className="mt-4 border-t pt-3" data-testid={`detalhe-${traco.id}`} data-rd-automacoes={rd("rastro")}>
      {ferramentas.length === 0 && (
        <p className="text-sm text-muted-foreground" data-testid="sem-ferramenta">
          {t("Este turno não chamou nenhuma ferramenta.")}
        </p>
      )}
      {passos.length > 0 && (
        <ol className="space-y-1 text-sm">
          {passos.map((passo, indice) => {
            if (passo.tipo === "ferramenta") {
              return (
                <li
                  key={`ferramenta-${passo.ordem}`}
                  className="flex flex-wrap items-baseline gap-2"
                  data-testid={`passo-ferramenta-${passo.ordem}`}
                >
                  <span className="font-mono text-xs text-muted-foreground">{passo.ordem}.</span>
                  <span className="font-medium">{passo.nome ?? t("ferramenta não reconhecida")}</span>
                  <Badge variant={passo.estado === "ok" ? "secondary" : "destructive"} className="text-xs">
                    {t(ROTULO_DO_ESTADO[passo.estado ?? ""] ?? "desconhecido")}
                  </Badge>
                  {passo.erro !== null && <span className="font-mono text-xs text-destructive">{passo.erro}</span>}
                  {passo.duracao_ms !== null && (
                    <span className="text-xs text-muted-foreground">{passo.duracao_ms} ms</span>
                  )}
                </li>
              );
            }
            if (passo.tipo === "skill") {
              return (
                <li key={`skill-${indice}`} className="flex flex-wrap items-baseline gap-2">
                  <span>{t("habilidade carregada")}</span>
                  <span className="font-mono text-xs">{codigoCurto(passo.versao_id) ?? t("sem identificador")}</span>
                </li>
              );
            }
            return (
              <li key={`fonte-${indice}`} className="flex flex-wrap items-baseline gap-2">
                <span>{t("fonte de conhecimento ligada ao agente")}</span>
                <span className="font-mono text-xs">{codigoCurto(passo.id) ?? t("sem identificador")}</span>
                {passo.hashCurto !== null && (
                  <span className="font-mono text-xs text-muted-foreground">#{passo.hashCurto}</span>
                )}
                <span className="text-xs text-muted-foreground">
                  {passo.ligada === false ? t("desligada") : t("ativa")}
                </span>
              </li>
            );
          })}
        </ol>
      )}

      {houveCorte(traco) && (
        <p className="mt-2 text-xs text-muted-foreground">{t("A lista de ferramentas foi cortada no limite do traço.")}</p>
      )}

      <p className="mt-2 text-xs text-muted-foreground">
        {`${t("Desfecho")}: ${t(ROTULO_DO_STATUS[traco.status] ?? "desconhecido")}`}
        {traco.abort_reason !== null ? ` · ${t("motivo")}: ${traco.abort_reason}` : ""}
        {traco.error_code !== null ? ` · ${t("código")}: ${traco.error_code}` : ""}
        {traco.messages_sent !== null ? ` · ${traco.messages_sent} ${t("mensagens enviadas")}` : ""}
        {` · ${new Date(traco.created_at).toLocaleString(tagDoIdioma)}`}
      </p>
    </div>
  );
}
