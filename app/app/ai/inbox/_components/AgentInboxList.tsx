"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { formatDistanceToNowStrict } from "date-fns";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useAgentInbox,
  useResolveAllInboxItems,
  useUpdateInboxItem,
  type AgentInboxItem,
} from "@/hooks/ai/useAgentInbox";
import { kindLabel, SEVERITY_LABEL, type AgentInboxSeverity } from "@/lib/ai/agent-inbox-copy";
import { linkDePagamentoSeguro } from "@/lib/cobranca/link";
import { Bell, Check } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { useRedesign } from "@/lib/redesign/contexto";
import { ApiError } from "@/lib/api/types";

const SEVERITY_VARIANT: Record<AgentInboxSeverity, "info" | "warning" | "error"> = {
  info: "info",
  warn: "warning",
  critical: "error",
};

export function AgentInboxList({ canResolve, lembrete }: { canResolve: boolean; lembrete?: ReactNode }) {
  const t = useT();
  const ligado = useRedesign();
  const localeDaData = useLocaleDeData();
  const [tab, setTab] = useState<"open" | "resolved">("open");
  const { data: cachedData, error, isLoading, isError, refetch, isFetching, podeConsultar } = useAgentInbox(tab);
  const acessoNegado = error instanceof ApiError && (error.status === 401 || error.status === 403);
  const data = acessoNegado ? undefined : cachedData;
  const update = useUpdateInboxItem();
  const resolveAll = useResolveAllInboxItems();

  /*
   * QUEM NÃO ALCANÇA A CENTRAL NÃO LÊ "NENHUM AVISO EM ABERTO" (issue #3147).
   *
   * A Central exige o papel `agent` (PAPEL_MINIMO_DA_CENTRAL, o mesmo que as três
   * rotas passam a `requireRole`). Para um `viewer` a consulta fica DESABILITADA
   * (`enabled`) e a API responderia 403 — então a tela não tinha dado nenhum e
   * caía no estado vazio, imprimindo uma frase FALSA: existem avisos abertos, o
   * papel é que não os alcança. A segurança estava certa; a frase é que mentia.
   *
   * O gate é `podeConsultar` — o MESMO booleano que desabilita a consulta, vindo
   * do hook —, e não uma segunda leitura de papel: duas fontes poderiam discordar
   * e a discordância recria o defeito. Ele é equivalente a PAPEL_MINIMO_DA_CENTRAL
   * porque `ai.inbox.view` mapeia para `agent` (ACTION_MIN_ROLE, AuthProvider).
   *
   * Sem as abas junto: as duas mostrariam a mesma frase (não há lista a alternar,
   * a leitura está desabilitada) e um controle que não controla nada é a mesma
   * família do defeito — a tela oferecendo o que ela não faz.
   */
  if (!podeConsultar) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 py-16 text-center">
        <Bell size={28} className="text-muted-foreground" aria-hidden />
        <p className="text-sm font-medium">{t("A Central de avisos é para quem atende")}</p>
        <p className="text-xs text-muted-foreground">
          {t(
            "Os avisos são pedidos do assistente para as pessoas que atendem. Se precisar deles, peça a quem administra para revisar seu acesso.",
          )}
        </p>
      </div>
    );
  }

  if (ligado) {
    const itens = data?.items ?? [];
    const quandoDe = (iso: string) =>
      formatDistanceToNowStrict(new Date(iso), { addSuffix: true, locale: localeDaData });
    const rotuloDaGravidade: Record<AgentInboxSeverity, string> = {
      critical: t("Crítico"),
      warn: t("Atenção"),
      info: t("Informativo"),
    };
    const contar = (g: AgentInboxSeverity) => itens.filter((i) => i.severity === g).length;
    return (
      <ListaPadrao<AgentInboxItem>
        pontaAPonta
        rotulo={t("Alertas")}
        descricao={t(
          "O que o assistente precisou escalar para o time: conexões caídas, tarefas que falharam, atendimentos passados a humanos.",
        )}
        resumoNoCabecalho
        resumo={
          data
            ? [
                { rotulo: t("Alertas abertos"), valor: String(data.open_count) },
                ...(tab === "open" ? [{ rotulo: t("Gravidade crítica"), valor: String(contar("critical")) }] : []),
                // Idade do aviso aberto mais velho da empresa (o servidor já aplica a visibilidade de
                // quem pergunta). Sem aviso aberto não há idade: "—", nunca "0".
                ...(data.oldest_open_at !== undefined
                  ? [
                      {
                        rotulo: t("Mais antigo sem decisão"),
                        valor: data.oldest_open_at
                          ? formatDistanceToNowStrict(new Date(data.oldest_open_at), { locale: localeDaData })
                          : "—",
                      },
                    ]
                  : []),
              ]
            : []
        }
        acoes={
          canResolve && tab === "open" && itens.length > 0 ? (
            <Button variant="outline" disabled={resolveAll.isPending} onClick={() => resolveAll.mutate()}>
              <Check size={14} aria-hidden />
              {t("Marcar todos resolvidos")}
            </Button>
          ) : undefined
        }
        busca={{ placeholder: t("Buscar por alerta") }}
        pilulas={[
          { id: "todos", rotulo: t("Todos"), contagem: itens.length },
          { id: "critical", rotulo: rotuloDaGravidade.critical, contagem: contar("critical") },
          { id: "warn", rotulo: rotuloDaGravidade.warn, contagem: contar("warn") },
          { id: "info", rotulo: rotuloDaGravidade.info, contagem: contar("info") },
        ]}
        contador={(n, total) =>
          t("{n} de {total} alertas").replace("{n}", String(n)).replace("{total}", String(total))
        }
        filtrosExtras={
          <>
            <div role="tablist" aria-label={t("Situação")} className="flex gap-2">
              {(["open", "resolved"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="tab"
                  aria-selected={tab === v}
                  onClick={() => setTab(v)}
                  className={`min-h-[30px] rounded-md border px-3 text-sm ${
                    tab === v
                      ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent)]"
                      : "border-[var(--color-border)] text-[var(--color-text-muted)]"
                  }`}
                >
                  {v === "open" ? `${t("Abertos")}${data ? ` (${data.open_count})` : ""}` : t("Resolvidos")}
                </button>
              ))}
            </div>
            {isError ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
                <p className="m-0">{t(acessoNegado ? "Seu acesso aos avisos não está disponível. Confira sua sessão e tente novamente." : data ? "Não foi possível atualizar os avisos. A lista abaixo pode estar desatualizada." : "Não foi possível carregar os avisos. Tente novamente.")}</p>
                <Button variant="outline" size="sm" disabled={isFetching} onClick={() => void refetch()}>{t("Tentar novamente")}</Button>
              </div>
            ) : null}
            {update.isError ? <p role="alert" className="m-0 text-sm text-destructive">{t("Não foi possível atualizar este aviso. Tente novamente.")}</p> : null}
            {resolveAll.isError ? <p role="alert" className="m-0 text-sm text-destructive">{t("Não foi possível resolver todos os avisos. Confira a lista e tente novamente.")}</p> : null}
          </>
        }
        colunas={[
          {
            id: "alerta",
            titulo: t("Alerta"),
            celula: (item) => (
              <span className="flex min-w-0 flex-col gap-0.5" data-testid="inbox-item">
                <span className="font-semibold">{item.title}</span>
                <span className="text-xs text-[var(--color-text-muted)]">{kindLabel(item.kind, t)}</span>
                {item.body ? <span className="line-clamp-2 text-xs text-[var(--color-text-muted)]">{item.body}</span> : null}
                <NegociosDoAviso item={item} />
                {item.destination.orientacao ? (
                  <span className="text-xs text-[var(--color-text-muted)]">{t(item.destination.orientacao)}</span>
                ) : null}
              </span>
            ),
          },
          {
            id: "agente",
            titulo: t("Agente"),
            celula: (item) => (
              <span className="text-[var(--color-text-muted)]" data-testid="inbox-agente">
                {item.agent_name ?? "—"}
              </span>
            ),
          },
          {
            id: "contato",
            titulo: t("Contato"),
            celula: (item) =>
              item.contact_id && item.contact_name ? (
                <Link href={`/app/contacts/${item.contact_id}`} className="hover:underline" data-testid="inbox-contato">
                  {item.contact_name}
                </Link>
              ) : (
                <span className="text-[var(--color-text-muted)]" data-testid="inbox-contato">
                  —
                </span>
              ),
          },
          {
            id: "gravidade",
            titulo: t("Gravidade"),
            celula: (item) => <Badge variant={SEVERITY_VARIANT[item.severity]}>{rotuloDaGravidade[item.severity]}</Badge>,
          },
          {
            id: "quando",
            titulo: t("Quando"),
            celula: (item) => <span className="whitespace-nowrap text-[var(--color-text-muted)]">{quandoDe(item.created_at)}</span>,
          },
          {
            id: "acoes",
            titulo: t("Ações"),
            celula: (item) => (
              <span className="flex flex-wrap items-center gap-2">
                {item.destination.estado === "disponivel" ? (
                  <Button asChild size="sm" variant="link" className="h-auto whitespace-normal px-0 text-left">
                    <Link href={item.destination.href}>{t(item.destination.rotulo)}</Link>
                  </Button>
                ) : null}
                {linkDePagamentoSeguro(item.link_de_pagamento) ? (
                  <Button asChild size="sm">
                    <a href={linkDePagamentoSeguro(item.link_de_pagamento) ?? undefined} target="_blank" rel="noopener noreferrer">
                      {t("Pagar agora")}
                    </a>
                  </Button>
                ) : null}
                {canResolve ? (
                  item.status === "resolved" ? (
                    <Button size="sm" variant="ghost" disabled={update.isPending} onClick={() => update.mutate({ id: item.id, status: "open" })}>
                      {t("Reabrir")}
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => update.mutate({ id: item.id, status: "resolved" })}>
                      <Check size={14} aria-hidden />
                      {t("Marcar resolvido")}
                    </Button>
                  )
                ) : null}
              </span>
            ),
          },
        ]}
        linhas={itens}
        chave={(item) => item.id}
        filtrar={(item, { busca, pilula }) =>
          (pilula === "todos" || item.severity === pilula) &&
          `${item.title} ${item.body ?? ""}`.toLowerCase().includes(busca.trim().toLowerCase())
        }
        rodape={
          lembrete ? (
            <details className="w-full max-w-3xl">
              <summary className="cursor-pointer text-xs font-medium text-[var(--color-text-muted)]">
                {t("Mais opções")}
              </summary>
              <div className="mt-3">{lembrete}</div>
            </details>
          ) : undefined
        }
        vazio={
          isLoading ? (
            <Skeleton className="mx-auto h-10 w-full" />
          ) : tab === "open" ? (
            t("Nenhum aviso em aberto")
          ) : (
            t("Nenhum aviso resolvido")
          )
        }
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs value={tab} onValueChange={(v) => setTab(v as "open" | "resolved")}>
          <TabsList>
            <TabsTrigger value="open">
              {t("Abertos")}{data ? ` (${data.open_count})` : ""}
            </TabsTrigger>
            <TabsTrigger value="resolved">{t("Resolvidos")}</TabsTrigger>
          </TabsList>
        </Tabs>
        {canResolve && tab === "open" && data && data.items.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            disabled={resolveAll.isPending}
            onClick={() => resolveAll.mutate()}
          >
            <Check size={14} aria-hidden />
            {t("Marcar todos resolvidos")}
          </Button>
        ) : null}
      </div>

      {isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-4 text-sm">
          <p className="min-w-0 flex-1">{t(acessoNegado ? "Seu acesso aos avisos não está disponível. Confira sua sessão e tente novamente." : data ? "Não foi possível atualizar os avisos. A lista abaixo pode estar desatualizada." : "Não foi possível carregar os avisos. Tente novamente.")}</p>
          <Button variant="outline" size="sm" disabled={isFetching} onClick={() => void refetch()}>{t("Tentar novamente")}</Button>
        </div>
      ) : null}
      {update.isError ? <p role="alert" className="text-sm text-destructive">{t("Não foi possível atualizar este aviso. Tente novamente.")}</p> : null}
      {/* O lote pode falhar depois de resolver PARTE dos avisos: a mensagem manda
          conferir a lista em vez de afirmar que nada mudou. Sem isto o clique em
          "Marcar todos resolvidos" não deixaria rastro nenhum quando errasse. */}
      {resolveAll.isError ? <p role="alert" className="text-sm text-destructive">{t("Não foi possível resolver todos os avisos. Confira a lista e tente novamente.")}</p> : null}

      {isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : isError && !data ? null : !data || data.items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center">
          <Bell size={28} className="text-muted-foreground" aria-hidden />
          <p className="text-sm font-medium">
            {tab === "open" ? t("Nenhum aviso em aberto") : t("Nenhum aviso resolvido")}
          </p>
          <p className="text-xs text-muted-foreground">
            {tab === "open"
              ? t("Quando o assistente precisar de você, o aviso aparece aqui.")
              : t("Avisos que você marcar como resolvidos ficam aqui.")}
          </p>
        </div>
      ) : (
        <>
        {tab === "open" ? (
          <p className="-mb-2 text-xs text-muted-foreground">
            {t("Os mais graves primeiro; entre iguais, os mais recentes.")}
          </p>
        ) : null}
        <ul className="divide-y divide-border rounded-lg border border-border">
          {data.items.map((item) => (
            <InboxRow
              key={item.id}
              item={item}
              canResolve={canResolve}
              pending={update.isPending}
              onToggle={(status) => update.mutate({ id: item.id, status })}
            />
          ))}
        </ul>
        </>
      )}
    </div>
  );
}

/**
 * Os negócios de um aviso agrupado, cada nome com o próprio link e a etapa ao
 * lado. Com um só não aparece: ele já está no título e no botão "Abrir negócio".
 * Nome e etapa são dado cadastrado pela empresa: saem como vieram, nunca por t().
 */
function NegociosDoAviso({ item }: { item: AgentInboxItem }) {
  const negocios = item.destination.estado === "disponivel" ? (item.destination.negocios ?? []) : [];
  if (negocios.length < 2) return null;
  return (
    <ul className="mt-1 space-y-0.5" data-testid="aviso-negocios">
      {negocios.map((negocio) => (
        <li key={negocio.id} className="text-xs text-muted-foreground">
          <Link href={negocio.href} className="font-medium text-foreground underline-offset-2 hover:underline">
            {negocio.nome}
          </Link>
          {negocio.etapa ? <span> · {negocio.etapa}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function InboxRow({
  item,
  canResolve,
  pending,
  onToggle,
}: {
  item: AgentInboxItem;
  canResolve: boolean;
  pending: boolean;
  onToggle: (status: "open" | "resolved") => void;
}) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  const when = formatDistanceToNowStrict(new Date(item.created_at), {
    addSuffix: true,
    locale: localeDaData,
  });
  return (
    <li className="flex flex-wrap items-start gap-3 px-4 py-3" data-testid="inbox-item">
      <Badge variant={SEVERITY_VARIANT[item.severity]} className="mt-0.5 shrink-0">
        {t(SEVERITY_LABEL[item.severity])}
      </Badge>
      <div className="min-w-0 flex-1 basis-48 break-words">
        {/* TÍTULO E CORPO SAEM COMO VIERAM — nunca por t().
            São LINHAS de `agent_inbox_items`, escritas pelo runtime no momento do
            evento e recheadas com dado de gente: nome do cliente, número, motivo do
            handoff, o que o operador cadastrou. É a mesma regra que já vale para nome
            de funil, rótulo de etapa e conteúdo de mensagem — e a mesma que o PR #600
            aplicou à Agenda. Passar isso pelo dicionário não traduz nada (a chave é a
            frase inteira, que nunca casa) e, quando casa, troca a palavra que a pessoa
            cadastrou por outra que ela não sabe procurar.
            O que continua traduzido é o que é NOSSO: severidade, rótulo do kind,
            orientação e rótulo do destino. */}
        <p className="text-sm font-medium">{item.title}</p>
        <p className="text-xs text-muted-foreground">
          {kindLabel(item.kind, t)} · {when}
        </p>
        {item.body ? <p className="mt-1 text-xs text-muted-foreground">{item.body}</p> : null}
        <NegociosDoAviso item={item} />
        {item.destination.orientacao ? <p className="mt-2 text-xs text-muted-foreground">{t(item.destination.orientacao)}</p> : null}
        {item.destination.estado === "disponivel" ? (
          <Button asChild size="sm" variant="link" className="mt-1 h-auto whitespace-normal px-0 text-left max-md:min-h-11">
            <Link href={item.destination.href}>{t(item.destination.rotulo)}</Link>
          </Button>
        ) : null}
        {linkDePagamentoSeguro(item.link_de_pagamento) ? (
          <Button asChild size="sm" className="ml-3 mt-1">
            <a href={linkDePagamentoSeguro(item.link_de_pagamento) ?? undefined} target="_blank" rel="noopener noreferrer">
              {t("Pagar agora")}
            </a>
          </Button>
        ) : null}
      </div>
      {canResolve ? (
        item.status === "resolved" ? (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => onToggle("open")}>
            {t("Reabrir")}
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => onToggle("resolved")}>
            <Check size={14} aria-hidden />
            {t("Marcar resolvido")}
          </Button>
        )
      ) : null}
    </li>
  );
}
