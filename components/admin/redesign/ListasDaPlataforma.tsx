"use client";
/**
 * AS CINCO LISTAS DE `/admin` NO PADRÃO V49 (onda 7, E — "listas1").
 *
 * Painel, Incidentes, Empresas, Usuários e Admins da plataforma. Só são
 * montadas com a chave ligada: cada `_client.tsx` busca os dados como sempre e,
 * ligada, entrega o resultado a estas peças; desligada, devolve o JSX de antes.
 *
 * Só dado que a tela já carrega: contagens e pílulas saem das linhas já
 * carregadas (a busca e os filtros de servidor da tela de antes continuam
 * valendo — a pílula refina o que veio). Coluna sem dado no banco não existe
 * aqui; a lista do que ficou de fora está no relatório da onda.
 */
import { formatDistanceStrict, formatDistanceToNow } from "date-fns";
import Link from "next/link";
import { useCallback, useMemo, useState, type ReactNode } from "react";

import { AlertsBanner } from "@/components/admin/dashboard/AlertsBanner";
import { KPICards } from "@/components/admin/dashboard/KPICards";
import { DBAOnlyNotice } from "@/components/admin/platform-admins/DBAOnlyNotice";
import {
  NomeComAvatar,
  SeloDeEstado,
  useBuscaComPausa,
  type TomDoSelo,
} from "@/components/admin/redesign/PartesDaLista";
import { ExcluirOrganizacaoDialog } from "@/components/admin/tenants/ExcluirOrganizacaoDialog";
import { TenantRowActions } from "@/components/admin/tenants/TenantRowActions";
import { ResumoDoPainel, SaudacaoDoPainel } from "@/components/admin/redesign/ResumoDoPainel";
import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { rotuloDoContratoNaLista, tomDoContratoNaLista } from "@/lib/cobranca/rotulo-do-contrato";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useLocaleDeData, useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import type { DashboardKPIs } from "@/app/api/v1/admin/dashboard/kpis/route";
import type { AdminIncidentRow, IncidentSeverity, IncidentStatus } from "@/hooks/useAdminIncidents";
import type { PlatformAdminEntry } from "@/hooks/useAdminPlatformAdmins";
import type { AdminTenantRow } from "@/hooks/useAdminTenants";
import type { AdminUserRow } from "@/hooks/useAdminUsers";
import { Plus } from "@/lib/ui/icons";

const MUDO = "text-[var(--color-text-muted)]";

function minusculas(s: string | null | undefined): string {
  return (s ?? "").toLowerCase();
}

function contar<T>(linhas: T[], pred: (l: T) => boolean): number {
  return linhas.reduce((n, l) => (pred(l) ? n + 1 : n), 0);
}

function substituir(modelo: string, n: number, total: number): string {
  return modelo.replace("{n}", String(n)).replace("{total}", String(total));
}

interface PaginacaoProps {
  carregando: boolean;
  temMais: boolean;
  buscandoMais: boolean;
  aoCarregarMais: () => void;
}

function useVazio(carregando: boolean, mensagem: string, erro?: string | null): ReactNode {
  const t = useT();
  if (carregando) return t("Carregando...");
  return erro ?? mensagem;
}

function RodapeCarregarMais({ temMais, buscandoMais, aoCarregarMais }: Omit<PaginacaoProps, "carregando">) {
  const t = useT();
  if (!temMais) return undefined;
  return (
    <Button variant="outline" size="sm" onClick={aoCarregarMais} disabled={buscandoMais}>
      {buscandoMais ? t("Carregando...") : t("Carregar mais")}
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Painel
// ---------------------------------------------------------------------------

export function PainelLigado({ kpis, nome = null }: { kpis: DashboardKPIs | undefined; nome?: string | null }) {
  const t = useT();
  const alertas = kpis?.alerts.length ?? 0;
  return (
    <div data-rd-faixa="tela" data-rd-plataforma-lista="painel">
      <header data-rd-faixa="cabecalho">
        <div className="flex flex-wrap items-start justify-between gap-3.5">
          <div>
            <h1 className="m-0 font-semibold tracking-tight">{t("Painel")}</h1>
            <p className="mt-1 text-base font-medium" data-rd-plataforma="saudacao">
              <SaudacaoDoPainel nome={nome} />
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("Visão cross-tenant — atualiza a cada 30 segundos.")}
            </p>
          </div>
          {alertas > 0 ? (
            <SeloDeEstado tom="alerta">
              {alertas} {alertas === 1 ? t("alerta") : t("alertas")}
            </SeloDeEstado>
          ) : null}
        </div>
      </header>
      <div className="space-y-6 pt-5">
        {kpis ? (
          <>
            <KPICards kpis={kpis} />
            <AlertsBanner alerts={kpis.alerts} />
          </>
        ) : (
          <Skeleton className="h-32 w-full" />
        )}
        <ResumoDoPainel />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Incidentes
// ---------------------------------------------------------------------------

const TOM_DA_STATUS: Record<IncidentStatus, TomDoSelo> = { open: "alerta", acknowledged: "info", resolved: "sucesso" };
const ROTULO_DO_STATUS: Record<IncidentStatus, string> = {
  open: "Aberto",
  acknowledged: "Reconhecido",
  resolved: "Resolvido",
};
const TOM_DA_GRAVIDADE: Record<IncidentSeverity, TomDoSelo> = { critical: "erro", warning: "alerta", info: "info" };
const ROTULO_DA_GRAVIDADE: Record<IncidentSeverity, string> = {
  critical: "Crítico",
  warning: "Atenção",
  info: "Info",
};

function dataValida(iso: string | null): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Tempo médio entre a abertura e a resolução, em milissegundos, das linhas JÁ
 * carregadas que têm os dois instantes (`created_at` e `resolved_at`). `null`
 * quando nenhuma tem: a tela mostra "—" em vez de inventar um zero.
 */
export function tempoMedioDeResolucaoMs(linhas: Pick<AdminIncidentRow, "created_at" | "resolved_at">[]): number | null {
  const duracoes: number[] = [];
  for (const l of linhas) {
    const ini = dataValida(l.created_at);
    const fim = dataValida(l.resolved_at);
    if (ini && fim && fim.getTime() >= ini.getTime()) duracoes.push(fim.getTime() - ini.getTime());
  }
  if (duracoes.length === 0) return null;
  return duracoes.reduce((soma, d) => soma + d, 0) / duracoes.length;
}

export function IncidentesLigado({
  linhas,
  filtroDeServidor,
  ...pag
}: PaginacaoProps & { linhas: AdminIncidentRow[]; filtroDeServidor: ReactNode }) {
  const t = useT();
  const locale = useLocaleDeData();
  const vazio = useVazio(pag.carregando, t("Nenhum incidente encontrado"));
  const mais = pag.temMais ? "+" : "";
  const criticos = contar(linhas, (l) => l.severity === "critical");
  const mediaMs = tempoMedioDeResolucaoMs(linhas);

  const duracao = (l: AdminIncidentRow): string => {
    const ini = dataValida(l.created_at);
    const fim = dataValida(l.resolved_at);
    if (!ini || !fim) return "—";
    return formatDistanceStrict(ini, fim, { locale });
  };

  return (
    <ListaPadrao<AdminIncidentRow>
      pontaAPonta
      resumoNoCabecalho
      rotulo={t("Incidentes")}
      descricao={t("O que deu errado nos serviços e como foi resolvido.")}
      resumo={[
        { rotulo: t("Incidentes"), valor: `${linhas.length}${mais}` },
        { rotulo: t("Críticos"), valor: String(criticos) },
        {
          rotulo: t("Tempo médio para resolver"),
          valor: mediaMs === null ? "—" : formatDistanceStrict(0, mediaMs, { locale }),
        },
      ]}
      busca={{ placeholder: t("Buscar por tipo ou empresa") }}
      pilulas={[
        { id: "todos", rotulo: t("Todos"), contagem: linhas.length },
        ...(["critical", "warning", "info"] as const).map((s) => ({
          id: s,
          rotulo: t(ROTULO_DA_GRAVIDADE[s]),
          contagem: contar(linhas, (l) => l.severity === s),
        })),
      ]}
      filtrosExtras={filtroDeServidor}
      colunas={[
        {
          id: "tipo",
          titulo: t("Incidente"),
          celula: (l) => <span className="font-mono text-xs font-semibold">{l.type}</span>,
        },
        {
          id: "empresa",
          titulo: t("Empresa"),
          celula: (l) => (l.tenant_name ? l.tenant_name : <span className={MUDO}>—</span>),
        },
        {
          id: "gravidade",
          titulo: t("Gravidade"),
          celula: (l) => (
            <SeloDeEstado tom={TOM_DA_GRAVIDADE[l.severity] ?? "neutro"}>
              {t(ROTULO_DA_GRAVIDADE[l.severity] ?? l.severity)}
            </SeloDeEstado>
          ),
        },
        {
          id: "inicio",
          titulo: t("Início"),
          celula: (l) => {
            const d = dataValida(l.created_at);
            return (
              <span className={`whitespace-nowrap ${MUDO}`}>
                {d ? formatDistanceToNow(d, { addSuffix: true, locale }) : "—"}
              </span>
            );
          },
        },
        { id: "duracao", titulo: t("Duração"), celula: (l) => <span className={MUDO}>{duracao(l)}</span> },
        {
          id: "status",
          titulo: t("Status"),
          celula: (l) => (
            <SeloDeEstado tom={TOM_DA_STATUS[l.status] ?? "neutro"}>
              {t(ROTULO_DO_STATUS[l.status] ?? l.status)}
            </SeloDeEstado>
          ),
        },
        {
          id: "ver",
          titulo: "",
          celula: (l) => (
            <Link href={`/admin/incidents/${l.id}`} className="text-xs font-medium text-accent hover:underline">
              {t("Ver")}
            </Link>
          ),
        },
      ]}
      linhas={linhas}
      chave={(l) => l.id}
      filtrar={(l, { busca, pilula }) =>
        (pilula === "todos" || l.severity === pilula) &&
        (minusculas(l.type).includes(minusculas(busca)) || minusculas(l.tenant_name).includes(minusculas(busca)))
      }
      contador={(n, total) => `${substituir(t("{n} de {total} incidentes"), n, total)}${mais}`}
      vazio={vazio}
      rodape={<RodapeCarregarMais {...pag} aoCarregarMais={pag.aoCarregarMais} />}
    />
  );
}

// ---------------------------------------------------------------------------
// Empresas
// ---------------------------------------------------------------------------

type EstadoDaEmpresa = "active" | "onboarding" | "suspended" | "redacted";

/** 'onboarding' não existe no banco: é ativo sem onboarding concluído (como na tabela de antes). */
function estadoDaEmpresa(l: AdminTenantRow): EstadoDaEmpresa | string {
  return l.status === "active" && !l.onboarded_at ? "onboarding" : l.status;
}

const TOM_DA_EMPRESA: Record<string, TomDoSelo> = {
  active: "sucesso",
  onboarding: "info",
  suspended: "alerta",
  redacted: "erro",
};
const ROTULO_DA_EMPRESA: Record<string, string> = {
  active: "Ativo",
  onboarding: "Onboarding",
  suspended: "Suspenso",
  redacted: "Redigido",
};

function contagemDe(arr: Array<{ count: number }> | null | undefined): number {
  return arr?.[0]?.count ?? 0;
}

export function EmpresasLigado({
  linhas,
  aoBuscar,
  ...pag
}: PaginacaoProps & { linhas: AdminTenantRow[]; aoBuscar: (texto: string) => void }) {
  const t = useT();
  const tag = useTagDeIdioma();
  const [paraExcluir, setParaExcluir] = useState<AdminTenantRow | null>(null);
  const vazio = useVazio(pag.carregando, t("Nenhum tenant encontrado"));
  const mais = pag.temMais ? "+" : "";
  const busca = useBuscaComPausa(aoBuscar);
  const estados = ["active", "onboarding", "suspended", "redacted"] as const;

  return (
    <>
      <ListaPadrao<AdminTenantRow>
        pontaAPonta
        resumoNoCabecalho
        rotulo={t("Empresas")}
        descricao={t("Todas as empresas que usam esta instalação.")}
        acoes={
          <Button asChild size="sm" className="shrink-0" data-rd-plataforma="criar">
            <Link href="/admin/tenants/new">
              <Plus size={16} aria-hidden />
              {t("Novo tenant")}
            </Link>
          </Button>
        }
        resumo={[
          { rotulo: t("Empresas"), valor: `${linhas.length}${mais}` },
          { rotulo: t("Onboarding"), valor: String(contar(linhas, (l) => estadoDaEmpresa(l) === "onboarding")) },
          { rotulo: t("Suspenso"), valor: String(contar(linhas, (l) => l.status === "suspended")) },
        ]}
        busca={{ placeholder: t("Buscar por nome, slug ou CNPJ...") }}
        aoBuscar={busca}
        pilulas={[
          { id: "todos", rotulo: t("Todos"), contagem: linhas.length },
          ...estados.map((e) => ({
            id: e,
            rotulo: t(ROTULO_DA_EMPRESA[e] ?? e),
            contagem: contar(linhas, (l) => estadoDaEmpresa(l) === e),
          })),
        ]}
        colunas={[
          {
            id: "empresa",
            titulo: t("Empresa"),
            celula: (l) => <NomeComAvatar nome={l.display_name} apoio={l.slug} />,
          },
          {
            id: "status",
            titulo: t("Status"),
            celula: (l) => {
              const e = estadoDaEmpresa(l);
              return <SeloDeEstado tom={TOM_DA_EMPRESA[e] ?? "neutro"}>{t(ROTULO_DA_EMPRESA[e] ?? e)}</SeloDeEstado>;
            },
          },
          {
            id: "plano",
            titulo: t("Plano"),
            celula: (l) =>
              l.plan_name ? <SeloDeEstado tom="neutro">{l.plan_name}</SeloDeEstado> : <span className={MUDO}>—</span>,
          },
          {
            id: "assinatura",
            titulo: t("Assinatura"),
            celula: (l) =>
              l.assinatura_estado ? (
                <span title={l.assinatura_plano ? `${t("Plano")}: ${l.assinatura_plano}` : undefined}>
                  <SeloDeEstado tom={tomDoContratoNaLista(l.assinatura_estado)}>{t(rotuloDoContratoNaLista(l.assinatura_estado))}</SeloDeEstado>
                </span>
              ) : (
                <span className={MUDO}>—</span>
              ),
          },
          {
            id: "conexoes",
            titulo: t("Conexões"),
            celula: (l) =>
              l.connections_count === undefined ? (
                <span className={MUDO}>—</span>
              ) : (
                <span className="font-semibold tabular-nums">{l.connections_count}</span>
              ),
          },
          {
            id: "users",
            titulo: t("Users"),
            celula: (l) => <span className="font-semibold tabular-nums">{contagemDe(l.user_count)}</span>,
          },
          {
            id: "conversas",
            titulo: t("Conversas"),
            celula: (l) => <span className="font-semibold tabular-nums">{contagemDe(l.conversations_count)}</span>,
          },
          {
            id: "criada",
            titulo: t("Criado em"),
            celula: (l) => (
              <span className="whitespace-nowrap tabular-nums">
                {new Intl.DateTimeFormat(tag, { day: "2-digit", month: "2-digit", year: "numeric" }).format(
                  new Date(l.created_at),
                )}
              </span>
            ),
          },
          {
            id: "acoes",
            titulo: t("Ações"),
            celula: (l) => (
              <div className="flex items-center gap-3">
                <TenantRowActions row={l} />
                {l.status === "suspended" ? (
                  <button
                    type="button"
                    className="text-xs font-medium text-error hover:underline"
                    onClick={() => setParaExcluir(l)}
                    data-testid={`excluir-organizacao-${l.id}`}
                  >
                    {t("Excluir organização")}
                  </button>
                ) : null}
              </div>
            ),
          },
        ]}
        linhas={linhas}
        chave={(l) => l.id}
        // A busca é do servidor (nome, slug e CNPJ): localmente só a pílula refina.
        filtrar={(l, { pilula }) => pilula === "todos" || estadoDaEmpresa(l) === pilula}
        contador={(n, total) => `${substituir(t("{n} de {total} tenants"), n, total)}${mais}`}
        vazio={vazio}
        rodape={<RodapeCarregarMais {...pag} aoCarregarMais={pag.aoCarregarMais} />}
      />
      {paraExcluir ? (
        <ExcluirOrganizacaoDialog
          open
          onClose={() => setParaExcluir(null)}
          organizacao={{ id: paraExcluir.id, slug: paraExcluir.slug, displayName: paraExcluir.display_name }}
        />
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Usuários
// ---------------------------------------------------------------------------

type EstadoDoUsuario = "ativo" | "convite" | "revogado";

function estadoDoUsuario(l: AdminUserRow): EstadoDoUsuario {
  if (l.revoked_at) return "revogado";
  return l.accepted_at ? "ativo" : "convite";
}

const TOM_DO_USUARIO: Record<EstadoDoUsuario, TomDoSelo> = { ativo: "sucesso", convite: "alerta", revogado: "erro" };
const ROTULO_DO_USUARIO: Record<EstadoDoUsuario, string> = {
  ativo: "Ativo",
  convite: "Convite pendente",
  revogado: "Revogado",
};
const ROTULO_DA_FUNCAO: Record<string, string> = {
  admin: "Admin",
  manager: "Manager",
  agent: "Agente",
  viewer: "Viewer",
};

export function UsuariosLigado({
  linhas,
  aoBuscar,
  filtroDeServidor,
  ...pag
}: PaginacaoProps & {
  linhas: AdminUserRow[];
  aoBuscar: (texto: string) => void;
  filtroDeServidor: ReactNode;
}) {
  const t = useT();
  const locale = useLocaleDeData();
  const vazio = useVazio(pag.carregando, t("Nenhum usuário encontrado"));
  const mais = pag.temMais ? "+" : "";
  const busca = useBuscaComPausa(aoBuscar);
  const estados = ["ativo", "convite", "revogado"] as const;

  return (
    <ListaPadrao<AdminUserRow>
      pontaAPonta
      resumoNoCabecalho
      rotulo={t("Usuários")}
      descricao={t("As pessoas de todas as empresas da instalação.")}
      resumo={[
        { rotulo: t("Pessoas"), valor: `${linhas.length}${mais}` },
        { rotulo: t("Convite pendente"), valor: String(contar(linhas, (l) => estadoDoUsuario(l) === "convite")) },
      ]}
      busca={{ placeholder: t("Buscar por email ou nome...") }}
      aoBuscar={busca}
      pilulas={[
        { id: "todos", rotulo: t("Todos"), contagem: linhas.length },
        ...estados.map((e) => ({
          id: e,
          rotulo: t(ROTULO_DO_USUARIO[e]),
          contagem: contar(linhas, (l) => estadoDoUsuario(l) === e),
        })),
      ]}
      filtrosExtras={filtroDeServidor}
      colunas={[
        {
          id: "pessoa",
          titulo: t("Pessoa"),
          celula: (l) => <NomeComAvatar nome={l.full_name ?? l.email ?? "—"} />,
        },
        { id: "email", titulo: "Email", celula: (l) => <span className="text-sm">{l.email ?? "—"}</span> },
        {
          id: "empresa",
          titulo: t("Empresa"),
          celula: (l) => (
            <span className="flex flex-col">
              <span>{l.tenant_name}</span>
              <span className={`font-mono text-xs ${MUDO}`}>{l.tenant_slug}</span>
            </span>
          ),
        },
        {
          id: "funcao",
          titulo: t("Função"),
          celula: (l) => <SeloDeEstado tom="neutro">{t(ROTULO_DA_FUNCAO[l.role] ?? l.role)}</SeloDeEstado>,
        },
        {
          id: "acesso",
          titulo: t("Último acesso"),
          celula: (l) => {
            const d = dataValida(l.last_sign_in_at);
            return (
              <span className={`whitespace-nowrap ${MUDO}`}>
                {d ? formatDistanceToNow(d, { addSuffix: true, locale }) : "—"}
              </span>
            );
          },
        },
        {
          id: "mfa",
          titulo: t("2 etapas"),
          celula: (l) => (
            <SeloDeEstado tom={l.has_mfa ? "sucesso" : "neutro"}>{l.has_mfa ? t("Sim") : t("Não")}</SeloDeEstado>
          ),
        },
        {
          id: "status",
          titulo: t("Status"),
          celula: (l) => {
            const e = estadoDoUsuario(l);
            return <SeloDeEstado tom={TOM_DO_USUARIO[e]}>{t(ROTULO_DO_USUARIO[e])}</SeloDeEstado>;
          },
        },
        {
          id: "ver",
          titulo: "",
          celula: (l) => (
            <Link href={`/admin/users/${l.user_id}`} className="text-xs font-medium text-accent hover:underline">
              {t("Ver")}
            </Link>
          ),
        },
      ]}
      linhas={linhas}
      chave={(l) => `${l.user_id}:${l.organization_id}`}
      // A busca é do servidor (e-mail e nome): localmente só a pílula refina.
      filtrar={(l, { pilula }) => pilula === "todos" || estadoDoUsuario(l) === pilula}
      contador={(n, total) => `${substituir(t("{n} de {total} pessoas"), n, total)}${mais}`}
      vazio={vazio}
      rodape={<RodapeCarregarMais {...pag} aoCarregarMais={pag.aoCarregarMais} />}
    />
  );
}

// ---------------------------------------------------------------------------
// Admins da plataforma (só leitura)
// ---------------------------------------------------------------------------

export function AdminsDaPlataformaLigado({
  linhas,
  carregando,
  erro,
}: {
  linhas: PlatformAdminEntry[];
  carregando: boolean;
  erro: boolean;
}) {
  const t = useT();
  const locale = useLocaleDeData();
  const vazio = useVazio(
    carregando,
    t("Nenhum platform admin encontrado"),
    erro ? t("Erro ao carregar platform admins. Tente recarregar.") : null,
  );
  const ativo = useCallback((l: PlatformAdminEntry) => !l.revoked_at, []);
  const nomeDe = (l: PlatformAdminEntry) => l.user_name ?? l.user_email ?? l.user_id.slice(0, 8);
  const resumo = useMemo(
    () => [
      { rotulo: t("Admins"), valor: String(linhas.length) },
      { rotulo: t("Ativo"), valor: String(contar(linhas, ativo)) },
      { rotulo: t("Exige 2 etapas"), valor: String(contar(linhas, (l) => l.mfa_required)) },
    ],
    [linhas, ativo, t],
  );

  return (
    <ListaPadrao<PlatformAdminEntry>
      pontaAPonta
      resumoNoCabecalho
      faixa={
        <div data-rd-plataforma="faixa-info">
          <DBAOnlyNotice />
        </div>
      }
      rotulo={t("Admins da plataforma")}
      descricao={t("Administradores com acesso privilegiado à plataforma")}
      resumo={resumo}
      busca={{ placeholder: t("Buscar por nome ou e-mail") }}
      pilulas={[
        { id: "todos", rotulo: t("Todos"), contagem: linhas.length },
        { id: "ativos", rotulo: t("Ativo"), contagem: contar(linhas, ativo) },
        { id: "revogados", rotulo: t("Revogado"), contagem: contar(linhas, (l) => !ativo(l)) },
      ]}
      colunas={[
        {
          id: "nome",
          titulo: t("Usuário"),
          celula: (l) => <NomeComAvatar nome={nomeDe(l)} apoio={l.user_name ? l.user_email : null} />,
        },
        {
          id: "concedido",
          titulo: t("Concedido em"),
          celula: (l) => {
            const d = dataValida(l.granted_at);
            return (
              <span className={`whitespace-nowrap ${MUDO}`}>
                {d ? formatDistanceToNow(d, { addSuffix: true, locale }) : "—"}
              </span>
            );
          },
        },
        {
          id: "por",
          titulo: t("Concedido por"),
          celula: (l) => <span className={MUDO}>{l.granted_by_email ?? "—"}</span>,
        },
        {
          id: "escopo",
          titulo: t("Escopo"),
          celula: (l) => <span className="font-mono text-xs">{l.scope ?? "platform"}</span>,
        },
        {
          id: "mfa-ativo",
          titulo: t("2 etapas"),
          celula: (l) => (
            <SeloDeEstado tom={l.has_mfa ? "sucesso" : "neutro"}>{l.has_mfa ? t("Sim") : t("Não")}</SeloDeEstado>
          ),
        },
        {
          id: "ultimo-acesso",
          titulo: t("Último acesso"),
          celula: (l) => {
            const d = dataValida(l.last_sign_in_at);
            return (
              <span className={`whitespace-nowrap ${MUDO}`}>
                {d ? formatDistanceToNow(d, { addSuffix: true, locale }) : "—"}
              </span>
            );
          },
        },
        {
          id: "mfa",
          titulo: t("Exige 2 etapas"),
          celula: (l) => (
            <SeloDeEstado tom={l.mfa_required ? "sucesso" : "neutro"}>{l.mfa_required ? t("Sim") : t("Não")}</SeloDeEstado>
          ),
        },
        {
          id: "status",
          titulo: t("Status"),
          celula: (l) => (
            <SeloDeEstado tom={ativo(l) ? "sucesso" : "erro"}>{ativo(l) ? t("Ativo") : t("Revogado")}</SeloDeEstado>
          ),
        },
        { id: "motivo", titulo: t("Motivo"), celula: (l) => <span className="text-xs">{l.reason ?? "—"}</span> },
      ]}
      linhas={linhas}
      chave={(l) => l.id}
      filtrar={(l, { busca, pilula }) =>
        (pilula === "todos" || (pilula === "ativos") === ativo(l)) &&
        (minusculas(l.user_email).includes(minusculas(busca)) || minusculas(l.user_name).includes(minusculas(busca)))
      }
      contador={(n, total) => substituir(t("{n} de {total} admins"), n, total)}
      vazio={vazio}
    />
  );
}
