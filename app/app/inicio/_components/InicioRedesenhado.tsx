"use client";

/**
 * O Início com a chave do redesign LIGADA, no desenho do protótipo v49 (`Inicio.dc.html`):
 * saudação com a data, "Esconder checklist" e "Novo negócio" no topo; "Pede atenção hoje" (três
 * cartões), "Seus números" (seis indicadores com Hoje / 7 dias / 30 dias) e os primeiros passos
 * numa barra lateral.
 *
 * Só monta com a chave ligada (a página escolhe), então desligada nenhuma destas consultas sai e o
 * DOM é o de antes. Nenhuma rota nova: cada bloco lê uma rota que já existe.
 * - Conversas sem resposta: a lista das conversas em andamento (`/api/v1/conversations`), recortada
 *   no navegador às que têm cliente esperando (`awaiting_since`). Não há filtro de servidor para
 *   isso, então o total é o da página lida, com "+" quando há mais páginas.
 * - Tarefas atrasadas: `/api/v1/tasks?vencidas=true` (da equipe; o Início é tela de administrador).
 * - Negócios parados: o radar de risco com `min_hours=168` (7 dias).
 * - Seus números: as rotas da tela Desempenho (atendimento e negócios) no período escolhido. Os
 *   gráficos e as Origens continuam em "Ver todas as métricas".
 *
 * A saudação e a data dependem do relógio de quem olha: saem depois de montar, para o HTML do
 * servidor não divergir do navegador.
 */
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { dinheiro } from "@/app/app/metrics/_components/paineis-compartilhados";
import { LinkDeAjudaDaTela } from "@/components/ajuda/LinkDeAjudaDaTela";
import { NewLeadDialog } from "@/components/kanban/NewLeadDialog";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useAtRiskLeads } from "@/hooks/leads/useAtRiskLeads";
import { useDesempenhoAtendimento, useDesempenhoNegocios } from "@/hooks/metrics/useDesempenho";
import { useDefaultPipeline } from "@/hooks/pipelines/useDefaultPipeline";
import { apiClient } from "@/lib/api/client";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { esperaDaConversa } from "@/lib/inbox/comando-da-conversa";
import type { ContagemDosPassos, PassoDoInicio } from "@/lib/inicio/primeiros-passos";
import { type FiltrosDaTela, filtrosParaUrl, formatarDuracao, queryDaApi } from "@/lib/metrics/desempenho";
import { useMarcaDoInicio } from "@/lib/redesign/inicio";
import type { TarefaComNegocio } from "@/lib/tarefas/tipos";
import { Plus, X } from "@/lib/ui/icons";

import { ChecklistDoInicio } from "./ChecklistDoInicio";

const CHAVE = "inicio-checklist-escondido";
const ITENS_POR_CARTAO = 4;

type Periodo = "hoje" | "7d" | "30d";
const PERIODOS: Array<{ id: Periodo; nome: string }> = [
  { id: "hoje", nome: "Hoje" },
  { id: "7d", nome: "7 dias" },
  { id: "30d", nome: "30 dias" },
];

function lerEscondido(): boolean {
  try {
    return window.localStorage.getItem(CHAVE) === "1";
  } catch {
    return false;
  }
}

function gravarEscondido(escondido: boolean) {
  try {
    if (escondido) window.localStorage.setItem(CHAVE, "1");
    else window.localStorage.removeItem(CHAVE);
  } catch {
    // Sem armazenamento a escolha vale só nesta visita.
  }
}

/** "40 min", "2 h", "1 dia", "21 dias": quanto tempo desde um instante. */
export function tempoDesde(desdeMs: number, agoraMs: number, t: (s: string) => string): string {
  const minutos = Math.max(0, Math.floor((agoraMs - desdeMs) / 60_000));
  if (minutos < 60) return `${minutos} ${t("min")}`;
  const horas = Math.floor(minutos / 60);
  if (horas < 24) return `${horas} h`;
  const dias = Math.floor(horas / 24);
  return `${dias} ${dias === 1 ? t("dia") : t("dias")}`;
}

/** "Bom dia" até 12h, "Boa tarde" até 18h, "Boa noite" depois. */
export function saudacaoDaHora(hora: number): "Bom dia" | "Boa tarde" | "Boa noite" {
  if (hora >= 5 && hora < 12) return "Bom dia";
  if (hora >= 12 && hora < 18) return "Boa tarde";
  return "Boa noite";
}

function iniciais(nome: string): string {
  return nome
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

interface ConversaDaLista {
  id: string;
  awaiting_since?: string | null;
  last_inbound_at?: string | null;
  created_at?: string | null;
  last_message_preview: string | null;
  contacts?: {
    display_name?: string | null;
    name?: string | null;
    address_book_name?: string | null;
    phone_number?: string | null;
  } | null;
}

function useConversasSemResposta() {
  return useQuery({
    queryKey: ["inicio", "conversas-sem-resposta"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const r = await apiClient.get<{ data: ConversaDaLista[]; meta?: { has_more?: boolean } }>(
        "/api/v1/conversations?exclude_finished=true&is_group=false&limit=100",
      );
      const esperando = (r.data ?? []).filter((c) => !!c.awaiting_since);
      esperando.sort((a, b) => (esperaDaConversa(a) ?? "").localeCompare(esperaDaConversa(b) ?? ""));
      return { itens: esperando, maisPaginas: r.meta?.has_more === true };
    },
  });
}

function useTarefasAtrasadas() {
  return useQuery({
    queryKey: ["crm_tasks", "inicio-atrasadas"],
    refetchInterval: 60_000,
    queryFn: async (): Promise<TarefaComNegocio[]> => {
      const r = await apiClient.get<{ data: { tasks: TarefaComNegocio[] } }>(
        "/api/v1/tasks?vencidas=true&com_negocio=true",
      );
      return r.data.tasks;
    },
  });
}

interface LinhaDeAtencao {
  id: string;
  href: string;
  nome: string;
  detalhe: string;
  tempo: string;
}

function CartaoDeAtencao({
  id,
  titulo,
  apoio,
  icone,
  total,
  linhas,
  carregando,
  erro,
  botao,
  href,
}: {
  id: string;
  titulo: string;
  apoio: string;
  icone: React.ReactNode;
  total: string;
  linhas: LinhaDeAtencao[];
  carregando: boolean;
  erro: boolean;
  botao: string;
  href: string;
}) {
  const t = useT();
  const rd = useMarcaDoInicio();
  return (
    <div className="flex min-w-0 flex-col gap-3 border p-4" data-rd-inicio={rd("cartao")} data-tipo={id} data-testid={`inicio-atencao-${id}`}>
      <div className="flex items-center gap-2.5">
        <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center" data-rd-inicio={rd("atencao-icone")}>
          {icone}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="m-0" data-rd-inicio={rd("atencao-titulo")}>{titulo}</h3>
          <span data-rd-inicio={rd("apoio")}>{apoio}</span>
        </div>
        <span data-rd-inicio={rd("atencao-total")} data-testid={`inicio-atencao-${id}-total`}>
          {carregando || erro ? "—" : total}
        </span>
      </div>
      {carregando ? <p data-rd-inicio={rd("apoio")}>{t("Carregando…")}</p> : null}
      {erro ? <p className="text-destructive">{t("Não foi possível carregar.")}</p> : null}
      {!carregando && !erro && linhas.length === 0 ? <p data-rd-inicio={rd("apoio")}>{t("Nada esperando por você.")}</p> : null}
      {linhas.length > 0 ? (
        <ul className="-mx-1 flex flex-col gap-0.5">
          {linhas.map((l) => (
            <li key={l.id}>
              <Link href={l.href} className="flex items-center gap-2.5 px-1 py-1.5" data-rd-inicio={rd("linha")}>
                <span aria-hidden="true" className="inline-flex size-7 shrink-0 items-center justify-center" data-rd-inicio={rd("avatar")}>
                  {iniciais(l.nome)}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-semibold">{l.nome}</span>
                  <span className="truncate" data-rd-inicio={rd("apoio")}>{l.detalhe}</span>
                </span>
                <span className="shrink-0" data-rd-inicio={rd("tempo")}>{l.tempo}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-auto">
        <Button asChild variant="outline" size="sm">
          <Link href={href}>{botao}</Link>
        </Button>
      </div>
    </div>
  );
}

function PedeAtencao({ agora: relogio }: { agora: number | null }) {
  const t = useT();
  const agora = relogio ?? 0;
  const desde = (ms: number) => (relogio === null ? "" : tempoDesde(ms, agora, t));
  const rd = useMarcaDoInicio();
  const conversas = useConversasSemResposta();
  const tarefas = useTarefasAtrasadas();
  const parados = useAtRiskLeads(168);

  const linhasConversas: LinhaDeAtencao[] = (conversas.data?.itens ?? []).slice(0, ITENS_POR_CARTAO).map((c) => {
    const espera = esperaDaConversa(c);
    return {
      id: c.id,
      href: `/app/inbox/${c.id}`,
      nome: nomeDoContato(c.contacts ?? null) ?? c.contacts?.phone_number ?? t("Contato"),
      detalhe: c.last_message_preview ?? "",
      tempo: espera ? desde(new Date(espera).getTime()) : "",
    };
  });
  const nConversas = conversas.data?.itens.length ?? 0;
  const totalConversas = `${nConversas}${conversas.data?.maisPaginas ? "+" : ""}`;

  const linhasTarefas: LinhaDeAtencao[] = (tarefas.data ?? []).slice(0, ITENS_POR_CARTAO).map((ta) => ({
    id: ta.id,
    href: ta.lead_id ? `/app/leads/${ta.lead_id}` : "/app/tasks",
    nome: ta.title,
    detalhe: ta.lead?.title ?? "",
    tempo: ta.due_date ? desde(new Date(ta.due_date).getTime()) : "",
  }));

  const radar = parados.data;
  const linhasParados: LinhaDeAtencao[] = (radar?.items ?? []).slice(0, ITENS_POR_CARTAO).map((l) => ({
    id: l.id,
    href: `/app/leads/${l.id}`,
    nome: l.contact_name ?? l.title,
    detalhe: [l.contact_name ? l.title : null, l.value_cents != null && l.currency ? dinheiro(l.value_cents, l.currency, true) : null]
      .filter(Boolean)
      .join(" · "),
    tempo: relogio === null ? "" : tempoDesde(agora - l.hours_since_activity * 3_600_000, agora, t),
  }));

  const somaPronta = conversas.data && tarefas.data && radar;
  const soma = somaPronta ? nConversas + tarefas.data!.length + radar!.total : null;

  return (
    <section aria-labelledby="inicio-t-atencao" className="flex flex-col gap-3" data-testid="inicio-atencao">
      <div className="flex items-baseline gap-2.5">
        <h2 id="inicio-t-atencao" className="m-0" data-rd-inicio={rd("bloco-titulo")}>
          {t("Pede atenção hoje")}
        </h2>
        {soma !== null ? (
          <span data-rd-inicio={rd("apoio")}>
            {soma}
            {conversas.data?.maisPaginas ? "+" : ""} {t("itens esperando por você")}
          </span>
        ) : null}
      </div>
      <div className="grid gap-3.5 md:grid-cols-3">
        <CartaoDeAtencao
          id="conversas"
          titulo={t("Conversas sem resposta")}
          apoio={t("O cliente falou por último")}
          icone={<IconeSvg d="M4 5h16v11H8l-4 4z" />}
          total={totalConversas}
          linhas={linhasConversas}
          carregando={conversas.isLoading}
          erro={conversas.isError}
          botao={t("Ver todas as conversas")}
          href="/app/inbox"
        />
        <CartaoDeAtencao
          id="tarefas"
          titulo={t("Tarefas atrasadas")}
          apoio={t("Já passaram do prazo")}
          icone={<IconeSvg d="M5 12.5l4.5 4.5L19 7" />}
          total={String(tarefas.data?.length ?? 0)}
          linhas={linhasTarefas}
          carregando={tarefas.isLoading}
          erro={tarefas.isError}
          botao={t("Ver todas as tarefas")}
          href="/app/tasks"
        />
        <CartaoDeAtencao
          id="parados"
          titulo={t("Negócios parados")}
          apoio={t("Sem andamento há mais de 7 dias")}
          icone={<IconeSvg d="M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />}
          total={String(radar?.total ?? 0)}
          linhas={linhasParados}
          carregando={parados.isLoading}
          erro={parados.isError}
          botao={t("Ver no funil")}
          href="/app/kanban"
        />
      </div>
    </section>
  );
}

function IconeSvg({ d }: { d: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function SeusNumeros() {
  const t = useT();
  const rd = useMarcaDoInicio();
  const [periodo, setPeriodo] = useState<Periodo>("hoje");
  const filtros: FiltrosDaTela = { aba: "negocios", atalho: periodo, de: null, ate: null, funil: null, atendente: null };
  const chave = filtrosParaUrl(filtros);
  // A query tem instantes de `new Date()`: sem memo, cada render pediria de novo.
  const query = useMemo(
    () => queryDaApi(filtros),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chave],
  );
  const at = useDesempenhoAtendimento(query);
  const ng = useDesempenhoNegocios(query);
  const a = at.data?.data;
  const n = ng.data?.data;

  const numeros: Array<{ id: string; titulo: string; valor: string | null; detalhe: string; tom: string }> = [
    { id: "atendimentos", titulo: t("Atendimentos"), valor: a ? a.cartoes.atendimentos.toLocaleString() : null, detalhe: t("Conversas com movimento no período"), tom: "texto" },
    { id: "aguardando", titulo: t("Aguardando resposta"), valor: a ? a.cartoes.aguardando.toLocaleString() : null, detalhe: t("O cliente falou por último"), tom: "perda" },
    { id: "primeira", titulo: t("1ª resposta (média)"), valor: a ? formatarDuracao(a.tempos.primeira_resposta_seg) : null, detalhe: t("Tempo até responder o cliente"), tom: "destaque" },
    { id: "criados", titulo: t("Negócios criados"), valor: n ? n.cartoes.criados.quantidade.toLocaleString() : null, detalhe: n ? `${dinheiro(n.cartoes.criados.valor_cents, n.moeda, true)} ${t("em oportunidades")}` : "", tom: "texto" },
    { id: "ganhos", titulo: t("Ganhos"), valor: n ? n.cartoes.ganhos.quantidade.toLocaleString() : null, detalhe: n ? `${dinheiro(n.cartoes.ganhos.valor_cents, n.moeda, true)} ${t("fechados")}` : "", tom: "ganho" },
    { id: "carteira", titulo: t("Carteira aberta"), valor: n ? n.cartoes.carteira.quantidade.toLocaleString() : null, detalhe: n ? `${dinheiro(n.cartoes.carteira.valor_cents, n.moeda, true)} ${t("em andamento")}` : "", tom: "texto" },
  ];

  return (
    <section aria-labelledby="inicio-t-numeros" className="flex flex-col gap-3" data-testid="inicio-numeros">
      <div className="flex items-center gap-3">
        <h2 id="inicio-t-numeros" className="m-0 flex-1" data-rd-inicio={rd("bloco-titulo")}>
          {t("Seus números")}
        </h2>
        <div role="group" aria-label={t("Período")} className="inline-flex" data-rd-inicio={rd("seg")}>
          {PERIODOS.map((p) => (
            <button key={p.id} type="button" aria-pressed={periodo === p.id} onClick={() => setPeriodo(p.id)}>
              {t(p.nome)}
            </button>
          ))}
        </div>
      </div>
      {at.isError || ng.isError ? <p className="text-destructive">{t("Erro ao carregar métricas.")}</p> : null}
      <div className="grid grid-cols-2 gap-3.5 md:grid-cols-3">
        {numeros.map((x) => (
          <div key={x.id} className="flex flex-col gap-1.5 border" data-rd-inicio={rd("numero")} data-tom={x.tom} data-testid={`inicio-numero-${x.id}`}>
            <span data-rd-inicio={rd("apoio")}>{x.titulo}</span>
            <span data-rd-inicio={rd("numero-valor")}>{x.valor ?? "—"}</span>
            <span data-rd-inicio={rd("apoio")}>{x.detalhe}</span>
          </div>
        ))}
      </div>
      <div>
        <Button asChild variant="outline" size="sm">
          <Link href={`/app/metrics${filtrosParaUrl({ ...filtros, aba: "atendimento" })}`} data-testid="inicio-ver-metricas">
            {t("Ver todas as métricas")}
          </Link>
        </Button>
      </div>
    </section>
  );
}

function NovoNegocio() {
  const t = useT();
  const [aberto, setAberto] = useState(false);
  const funil = useDefaultPipeline(true);
  const d = funil.data;
  if (!d) {
    // Sem o funil padrão carregado, o botão leva ao quadro, onde o "Novo negócio" também mora.
    return (
      <Button asChild size="sm">
        <Link href="/app/kanban">
          <Plus aria-hidden="true" />
          {t("Novo negócio")}
        </Link>
      </Button>
    );
  }
  return (
    <>
      <Button type="button" size="sm" onClick={() => setAberto(true)} data-testid="inicio-novo-negocio">
        <Plus aria-hidden="true" />
        {t("Novo negócio")}
      </Button>
      <NewLeadDialog
        open={aberto}
        onOpenChange={setAberto}
        pipelineId={d.pipeline.id}
        stages={d.stages}
        settings={d.pipeline.settings}
      />
    </>
  );
}

export function InicioRedesenhado({
  passos,
  contagem,
  primeiroNome,
}: {
  passos: PassoDoInicio[];
  contagem: ContagemDosPassos;
  primeiroNome: string | null;
}) {
  const t = useT();
  const rd = useMarcaDoInicio();
  const idioma = useTagDeIdioma();
  const [escondido, setEscondido] = useState(false);
  const [agora, setAgora] = useState<number | null>(null);

  // Depois de montar: o servidor não conhece o localStorage nem o relógio de quem olha.
  useEffect(() => {
    // Com obrigatório faltando, uma escolha antiga de esconder não pode sumir com o que falta fazer.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage e relógio só existem depois de montar
    setEscondido(contagem.obrigatoriosFaltando > 0 ? false : lerEscondido());
    setAgora(Date.now());
    const id = window.setInterval(() => setAgora(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [contagem.obrigatoriosFaltando]);

  const alternar = () => {
    const proximo = !escondido;
    setEscondido(proximo);
    gravarEscondido(proximo);
  };

  const data = agora === null ? null : new Date(agora);
  const saudacao = data ? t(saudacaoDaHora(data.getHours())) : t("Início");
  const titulo = data && primeiroNome ? `${saudacao}, ${primeiroNome}` : saudacao;
  const dataLonga = data
    ? new Intl.DateTimeFormat(idioma, { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(data)
    : "";
  const dataCapitalizada = dataLonga ? dataLonga.charAt(0).toLocaleUpperCase(idioma) + dataLonga.slice(1) : "";

  return (
    <div className="flex min-h-full w-full min-w-0 flex-col" data-rd-inicio={rd("painel")} data-testid="inicio-redesenhado">
      <header className="flex flex-wrap items-end gap-4 border-b px-4 py-5 sm:px-8" data-rd-inicio={rd("topo")}>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="m-0" data-testid="inicio-saudacao">{titulo}</h1>
          <p className="m-0" data-testid="inicio-data">
            {dataCapitalizada ? `${dataCapitalizada}. ` : ""}
            {t("Veja o que precisa de você hoje.")}
          </p>
          <LinkDeAjudaDaTela />
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={alternar}
          aria-expanded={!escondido}
          aria-controls="inicio-barra-lateral"
          data-testid="inicio-alternar-checklist"
        >
          {escondido ? t("Exibir checklist") : t("Esconder checklist")}
        </Button>
        <NovoNegocio />
      </header>

      <div className="flex min-w-0 flex-1 flex-col gap-6 px-4 py-6 sm:px-8 lg:flex-row lg:items-start">
        <main className="flex min-w-0 flex-1 flex-col gap-6">
          <PedeAtencao agora={agora} />
          <SeusNumeros />
        </main>

        {escondido ? null : (
          <aside
            id="inicio-barra-lateral"
            aria-label={t("Primeiros passos")}
            className="flex w-full shrink-0 flex-col gap-3.5 border p-4 lg:w-[340px]"
            data-rd-inicio={rd("lateral")}
            data-testid="inicio-barra-lateral"
          >
            <div className="flex items-center gap-2">
              <h2 className="m-0 flex-1" data-rd-inicio={rd("lateral-titulo")}>{t("Primeiros passos")}</h2>
              <Button type="button" variant="ghost" size="sm" aria-label={t("Esconder checklist")} title={t("Esconder checklist")} onClick={alternar}>
                <X aria-hidden="true" />
              </Button>
            </div>
            <ChecklistDoInicio passos={passos} contagem={contagem} />
          </aside>
        )}
      </div>
    </div>
  );
}
