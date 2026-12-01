"use client";
/**
 * WEBHOOKS E REGRAS ANTIGAS NO REDESIGN (v49, `WebhooksRegras.dc.html`).
 *
 * Só é montada com a chave ligada. Resume numa tabela única o que as quatro abas
 * guardam: regras antigas, entradas de leads (fontes) e o registro do que rodou.
 * Os dados vêm dos MESMOS hooks das abas; nada é inventado: o que não tem fonte
 * (vezes de uma regra sem contador) aparece como traço. A entrada de leads mostra as chamadas
 * dos últimos 30 dias e o último erro (só se a chamada mais recente foi recusada).
 *
 * As quatro abas continuam inteiras logo abaixo ("Ver em detalhe"): é lá que se
 * edita regra, cria fonte, reenvia execução. Nada deixa de ser alcançável.
 */
import Link from "next/link";
import { useMemo } from "react";

import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { SeloDeStatus, type TomDoSelo } from "@/components/redesign/SeloDeStatus";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useAutomationRules, useAutomationRuns } from "@/hooks/webhooks/useAutomationRules";
import { useWebhookSources } from "@/hooks/webhooks/useWebhookSources";
import { Info } from "@/lib/ui/icons";

type Tipo = "regra" | "entrada" | "registro";

interface Linha {
  id: string;
  tipo: Tipo;
  nome: string;
  apoio: string | null;
  /** Último erro da entrada (frase pronta), ou `null`. */
  erro?: string | null;
  ultima: string | null;
  vezes: number | null;
  situacao: { tom: TomDoSelo; rotulo: string };
}

export function ListaUnicaDeWebhooks({ detalhe }: { detalhe: React.ReactNode }) {
  const t = useT();
  const tag = useTagDeIdioma();
  const regras = useAutomationRules();
  const fontes = useWebhookSources();
  const execucoes = useAutomationRuns();
  const carregando = regras.isLoading || fontes.isLoading || execucoes.isLoading;

  const linhas = useMemo<Linha[]>(() => {
    const mesAno = (iso: string) =>
      new Date(iso).toLocaleDateString(tag, { month: "2-digit", year: "numeric" });
    const doRegras: Linha[] = (regras.data?.data ?? []).map((r) => ({
      id: `r-${r.id}`,
      tipo: "regra",
      nome: r.name,
      apoio: t("Criada em {data}").replace("{data}", mesAno(r.created_at)),
      ultima: r.last_run_at,
      vezes: r.run_count,
      situacao: r.is_active ? { tom: "ok", rotulo: t("Ligada") } : { tom: "atencao", rotulo: t("Pausada") },
    }));
    const doFontes: Linha[] = (fontes.data?.data ?? []).map((f) => ({
      id: `f-${f.id}`,
      tipo: "entrada",
      nome: f.name,
      // null/ausente = a contagem falhou ou a API é antiga: a linha some, não vira "0".
      apoio:
        typeof f.calls_30d === "number"
          ? (f.calls_30d === 1
              ? t("1 chamada recebida nos últimos 30 dias")
              : t("{n} chamadas recebidas nos últimos 30 dias")
            ).replace("{n}", String(f.calls_30d))
          : null,
      erro: f.last_error
        ? t("Último erro: {frase} ({quando})")
            .replace("{frase}", f.last_error.message)
            .replace(
              "{quando}",
              new Date(f.last_error.at).toLocaleString(tag, { dateStyle: "short", timeStyle: "short" }),
            )
        : null,
      ultima: f.last_received_at,
      vezes: null,
      situacao: f.is_active ? { tom: "ok", rotulo: t("Recebendo") } : { tom: "atencao", rotulo: t("Pausada") },
    }));
    const doRegistro: Linha[] = (execucoes.data?.data ?? []).map((e) => ({
      id: `e-${e.id}`,
      tipo: "registro",
      nome: e.automation_rules?.name ?? t("Automação removida"),
      apoio: null,
      ultima: e.created_at,
      vezes: 1,
      situacao:
        e.status === "success"
          ? { tom: "ok", rotulo: t("Sucesso") }
          : e.status === "failed"
            ? { tom: "erro", rotulo: t("Falhou") }
            : e.status === "adiado"
              ? { tom: "neutro", rotulo: t("Aguardando envio") }
              : { tom: "atencao", rotulo: t("Parcial") },
    }));
    return [...doRegras, ...doFontes, ...doRegistro];
  }, [regras.data, fontes.data, execucoes.data, t, tag]);

  const rotuloDoTipo: Record<Tipo, string> = {
    regra: t("Regra"),
    entrada: t("Entradas de leads"),
    registro: t("Registro"),
  };
  const conta = (tipo: Tipo) => linhas.filter((l) => l.tipo === tipo).length;
  const quando = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString(tag, { dateStyle: "short", timeStyle: "short" }) : "—";

  return (
    <ListaPadrao<Linha>
      pontaAPonta
      faixa={
        <div
          role="note"
          data-rd-webhooks="faixa-aviso"
          className="flex items-center gap-2.5 border-b border-[var(--color-border)] bg-[var(--color-accent-soft)] px-7 py-2.5 text-sm"
        >
          <Info size={16} aria-hidden className="text-[var(--color-accent)]" />
          <span>{t("Tela antiga. Para regras novas, use Automações.")}</span>
          <Link href="/app/automacoes" className="ml-auto font-medium text-[var(--color-accent)] hover:underline">
            {t("Ir para Automações")}
          </Link>
        </div>
      }
      rotulo={t("Webhooks e regras antigas")}
      descricao={t(
        "Regras que agem sozinhas, entrada de leads de sites e formulários, e o registro do que chegou e do que rodou.",
      )}
      resumo={[]}
      busca={{ placeholder: t("Buscar por nome") }}
      pilulas={[
        { id: "todos", rotulo: t("Todos"), contagem: linhas.length },
        { id: "regra", rotulo: rotuloDoTipo.regra, contagem: conta("regra") },
        { id: "entrada", rotulo: rotuloDoTipo.entrada, contagem: conta("entrada") },
        { id: "registro", rotulo: rotuloDoTipo.registro, contagem: conta("registro") },
      ]}
      contador={(n, total) => t("{n} de {total} itens").replace("{n}", String(n)).replace("{total}", String(total))}
      colunas={[
        {
          id: "nome",
          titulo: t("Nome"),
          celula: (l) => (
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate font-semibold">{l.nome}</span>
              {l.apoio ? <span className="truncate text-xs text-[var(--color-text-muted)]">{l.apoio}</span> : null}
              {l.erro ? (
                <span data-rd-webhooks="ultimo-erro" className="text-xs text-[var(--color-error-fg)]">
                  {l.erro}
                </span>
              ) : null}
            </span>
          ),
        },
        { id: "tipo", titulo: t("Tipo"), celula: (l) => rotuloDoTipo[l.tipo] },
        { id: "ultima", titulo: t("Última atividade"), celula: (l) => quando(l.ultima) },
        {
          id: "vezes",
          titulo: t("Vezes"),
          celula: (l) => <span className="font-semibold tabular-nums">{l.vezes ?? "—"}</span>,
        },
        {
          id: "situacao",
          titulo: t("Situação"),
          celula: (l) => <SeloDeStatus tom={l.situacao.tom}>{l.situacao.rotulo}</SeloDeStatus>,
        },
      ]}
      linhas={linhas}
      chave={(l) => l.id}
      filtrar={(l, { busca, pilula }) =>
        (pilula === "todos" || l.tipo === pilula) && l.nome.toLowerCase().includes(busca.trim().toLowerCase())
      }
      vazio={carregando ? t("Carregando…") : t("Nada por aqui ainda.")}
      rodape={
        <details className="w-full" data-rd-webhooks="detalhe">
          <summary className="cursor-pointer text-sm font-medium text-[var(--color-accent)]">
            {t("Ver em detalhe (regras, fontes, leads e registro)")}
          </summary>
          <div className="mt-4">{detalhe}</div>
        </details>
      }
    />
  );
}
