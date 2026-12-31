"use client";

/**
 * ABA "PESSOAS" DA EQUIPE NO REDESIGN (protótipo v49, `Equipe.dc.html`).
 *
 * Só é montada com a chave ligada. Junta numa tabela o que antes vivia em duas
 * abas: quem é a pessoa e o papel (`/api/v1/team`) e a capacidade, a carga e o
 * status de plantão (`/api/v1/attendants/availability`). Nenhuma permissão nem
 * ação muda: o papel passa por `useChangeRole`, revogar e devolver acesso pelos
 * mesmos hooks, a capacidade pelo mesmo PATCH de disponibilidade, e a Interface
 * da pessoa segue no menu da linha ("Interface…").
 *
 * "Ausente" é MANUAL e reaproveita `attendant_availability.is_available = false`
 * (a mesma chave que a distribuição lê em `lib/routing/eligibles.ts`): a pessoa
 * (ou um gerente) marca, e enquanto estiver ausente não recebe conversa nova
 * pela distribuição automática. Quem pode: a própria pessoa sempre; gerente em
 * diante para as outras — a rota `PATCH /attendants/availability/[user_id]`
 * impõe a mesma regra e a RLS é o backstop.
 */
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { MemberInterfaceDialog } from "@/components/team/MemberInterfaceDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useT } from "@/hooks/i18n/useT";
import { useChangeRole } from "@/hooks/team/useChangeRole";
import { useReactivateMember } from "@/hooks/team/useReactivateMember";
import { useRevokeMember } from "@/hooks/team/useRevokeMember";
import { useAttendants, useUpdateAvailability } from "@/hooks/team/useAttendants";
import { useSectors } from "@/hooks/team/useSectors";
import { useTeamMembers, type TeamMember } from "@/hooks/team/useTeamMembers";
import { rotuloDoPapel } from "@/lib/auth/types";
import { ROLES, type Role } from "@/lib/schemas/team";
import { estaDePlantao } from "@/lib/routing/eligibility";
import { DotsThree } from "@/lib/ui/icons";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";
import { CampoDeCapacidade } from "./CampoDeCapacidade";
import { AJUDA_RECEBE_ATENDIMENTO, InterruptorRecebeAtendimento } from "./InterruptorRecebeAtendimento";

interface Props {
  currentUserId: string;
  canManage: boolean;
  setoresLigado: boolean;
  /** Vagas de membros do plano; `null` = sem teto. */
  limiteDoPlano: number | null;
  /** Gerente em diante: pode marcar/desmarcar "Ausente" de qualquer pessoa. */
  podeMarcarAusencia?: boolean;
}

/** O que cada papel pode, como o cartão do rodapé do protótipo. */
const PAPEIS_INFO: { papel: Role; desc: string }[] = [
  { papel: "viewer", desc: "só olha: vê conversas e números, sem responder nem mudar nada." },
  { papel: "agent", desc: "atende as conversas dele e mexe nos negócios que são dele." },
  { papel: "manager", desc: "vê a equipe toda e mexe em funis e distribuição." },
  { papel: "admin", desc: "configura tudo: equipe, canais, plano e segurança." },
];

function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "?";
  const a = partes[0]![0] ?? "";
  const b = partes.length > 1 ? (partes[partes.length - 1]![0] ?? "") : "";
  return (a + b).toUpperCase();
}

export function PessoasDaEquipeClient({
  currentUserId,
  canManage,
  setoresLigado,
  limiteDoPlano,
  podeMarcarAusencia = false,
}: Props) {
  const t = useT();
  const membros = useTeamMembers();
  const atendentes = useAttendants();
  const setores = useSectors(setoresLigado);
  const changeRole = useChangeRole();
  const revoke = useRevokeMember();
  const reativar = useReactivateMember();
  const capacidade = useUpdateAvailability();

  const [busca, setBusca] = useState("");
  const [interfaceMember, setInterfaceMember] = useState<TeamMember | null>(null);
  const [revokeDialog, setRevokeDialog] = useState<TeamMember | null>(null);

  const lista = useMemo(() => membros.data?.data ?? [], [membros.data]);
  const filtrados = useMemo(() => {
    const q = busca.trim().toLowerCase();
    if (!q) return lista;
    return lista.filter((m) =>
      `${m.full_name ?? ""} ${m.email ?? ""}`.toLowerCase().includes(q),
    );
  }, [lista, busca]);
  const atendentePorId = useMemo(
    () => new Map((atendentes.data?.data ?? []).map((a) => [a.user_id, a])),
    [atendentes.data],
  );
  const setorPorId = useMemo(
    () => new Map((setores.data?.data ?? []).map((s) => [s.id, s.name])),
    [setores.data],
  );

  if (membros.isLoading) {
    return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;
  }
  if (membros.isError) {
    return <p className="text-sm text-destructive">{t("Erro ao carregar membros.")}</p>;
  }
  if (lista.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("Nenhum membro ativo.")}</p>;
  }

  const comAcesso = lista.filter((m) => !m.revoked_at && !m.membro_da_agencia).length;
  const resumo =
    limiteDoPlano === null
      ? `${comAcesso} ${comAcesso === 1 ? t("pessoa com acesso") : t("pessoas com acesso")}`
      : `${comAcesso} ${comAcesso === 1 ? t("pessoa com acesso") : t("pessoas com acesso")} ${t("de")} ${limiteDoPlano} ${t("do plano")}`;
  const agora = new Date();

  return (
    <div data-rd-ajustes="pessoas" className="flex flex-col gap-4">
      <div data-rd-ajustes="pessoas-barra">
        <span data-rd-lupa="campo" className="relative inline-flex max-w-full">
          <svg
            className="pointer-events-none absolute left-3 top-1/2 text-[var(--color-text-muted)]"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <input
            type="search"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            aria-label={t("Buscar pessoa")}
            placeholder={t("Buscar por nome ou e-mail")}
            data-rd-ajustes="pessoas-busca"
          />
        </span>
        <span data-rd-ajustes="pessoas-resumo" className="rd-fs-13">
          {resumo}
        </span>
      </div>
      {podeMarcarAusencia ? (
        <p className="rd-fs-13 text-muted-foreground">
          <strong>{t("Recebe atendimento")}</strong>: {t(AJUDA_RECEBE_ATENDIMENTO)}
        </p>
      ) : null}

      <div data-rd-ajustes="pessoas-tabela" role="table" aria-label={t("Pessoas")}>
        <div role="row" data-rd-ajustes="pessoas-cabeca">
          <span role="columnheader" data-col="pessoa">{t("Pessoa")}</span>
          <span role="columnheader" data-col="papel">{t("Papel")}</span>
          {setoresLigado ? <span role="columnheader" data-col="setores">{t("Setores")}</span> : null}
          <span role="columnheader" data-col="status">{t("Status")}</span>
          <span role="columnheader" data-col="capacidade">{t("Capacidade")}</span>
          <span role="columnheader" data-col="carga">{t("Carga agora")}</span>
          <span role="columnheader" data-col="menu" />
        </div>
        {filtrados.map((m) => {
          const nome = rotuloDoMembro(m, t);
          const a = atendentePorId.get(m.user_id);
          const ehVoce = m.user_id === currentUserId;
          const podeMexer = canManage && !ehVoce && !m.membro_da_agencia;
          const atende = m.role !== "viewer";
          const recebe = m.recebe_atendimento !== false;
          const capacity = a?.capacity ?? 5;
          const load = a?.current_load ?? 0;
          const plantao = a
            ? estaDePlantao({ isAvailable: !!a.is_available, schedule: a.schedule }, agora)
            : false;
          const ligado = !!a?.is_available;
          const status = !a
            ? null
            : !recebe
              ? { texto: t("Não recebe"), tom: "off" }
            : plantao
              ? { texto: t("De plantão"), tom: "ok" }
              : ligado
                ? { texto: t("Fora do horário"), tom: "aviso" }
                : { texto: t("Ausente"), tom: "off" };
          const podeAlternarAusencia = !!a && atende && recebe && (ehVoce || podeMarcarAusencia);
          const setoresDaPessoa = (a?.sector_ids ?? [])
            .map((id) => setorPorId.get(id))
            .filter((n): n is string => !!n);
          const pct = Math.min(100, Math.round((load / Math.max(1, capacity)) * 100));

          return (
            <div
              role="row"
              key={m.user_id}
              data-rd-ajustes="pessoas-linha"
              data-revogado={m.revoked_at ? "sim" : undefined}
            >
              <div role="cell" data-col="pessoa" data-rd-ajustes="pessoa">
                <span aria-hidden="true" data-rd-ajustes="avatar">{iniciais(nome)}</span>
                <div>
                  <span className="rd-fs-13" data-rd-ajustes="pessoa-nome">{nome}</span>
                  {m.email ? <span data-rd-ajustes="pessoa-email">{m.email}</span> : null}
                  {ehVoce ? <span data-rd-ajustes="pessoa-email">{t("você")}</span> : null}
                  {m.membro_da_agencia ? (
                    <span data-rd-ajustes="pessoa-email">
                      {t("Acesso da agência que opera o seu CRM. Não ocupa vaga do plano.")}
                    </span>
                  ) : null}
                  {podeMarcarAusencia && atende && !m.revoked_at ? (
                    <InterruptorRecebeAtendimento userId={m.user_id} nome={nome} recebe={recebe} comRotulo />
                  ) : null}
                </div>
              </div>

              {m.revoked_at ? (
                <>
                  <div role="cell" data-col="papel">
                    <span data-rd-ajustes="selo-sem-acesso">{t("Revogado")}</span>
                  </div>
                  <div role="cell" data-col="resto" data-rd-ajustes="pessoa-resto" />
                </>
              ) : (
                <>
                  <div role="cell" data-col="papel">
                    {podeMexer ? (
                      <select
                        data-rd-ajustes="seletor"
                        value={m.role}
                        aria-label={`${t("Papel de")} ${nome}`}
                        onChange={(e) =>
                          changeRole.mutate({ userId: m.user_id, role: e.target.value as Role })
                        }
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {t(rotuloDoPapel(r))}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span data-rd-ajustes="selo-papel">{t(rotuloDoPapel(m.role))}</span>
                    )}
                  </div>
                  {setoresLigado ? (
                    <div role="cell" data-col="setores" data-rd-ajustes="setores-da-pessoa">
                      {setoresDaPessoa.map((n) => (
                        <span key={n} data-rd-ajustes="pilula">{n}</span>
                      ))}
                    </div>
                  ) : null}
                  <div role="cell" data-col="status">
                    {status ? (
                      <span data-rd-ajustes="status" data-tom={status.tom} className="rd-fs-13">
                        <span aria-hidden="true" data-rd-ajustes="ponto" />
                        {status.texto}
                      </span>
                    ) : (
                      <span className="rd-fs-13" data-rd-ajustes="mudo">—</span>
                    )}
                    {podeAlternarAusencia ? (
                      <button
                        type="button"
                        data-rd-ajustes="ausencia-botao"
                        disabled={capacidade.isPending}
                        aria-label={`${ligado ? t("Marcar como ausente") : t("Voltar ao atendimento")}: ${nome}`}
                        onClick={() =>
                          capacidade.mutate({ userId: m.user_id, patch: { is_available: !ligado } })
                        }
                        className="rd-fs-13 text-muted-foreground underline-offset-2 hover:underline"
                      >
                        {ligado ? t("Ficar ausente") : t("Voltar")}
                      </button>
                    ) : null}
                  </div>
                  <div role="cell" data-col="capacidade" data-rd-ajustes="capacidade">
                    {atende && a && !recebe ? (
                      <span>{t("Não recebe atendimento")}</span>
                    ) : atende && a ? (
                      <>
                        <span>{t("até")}</span>
                        {canManage ? (
                          <CampoDeCapacidade
                            valor={capacity}
                            rotulo={`${t("Capacidade de")} ${nome}`}
                            desligado={false}
                            marca="capacidade-campo"
                            onSalvar={(capacity) => capacidade.mutate({ userId: m.user_id, patch: { capacity } })}
                          />
                        ) : (
                          <strong>{capacity}</strong>
                        )}
                        <span>{t("conversas ao mesmo tempo")}</span>
                      </>
                    ) : !atende ? (
                      <span>{t("Só olha, não atende")}</span>
                    ) : (
                      <span>—</span>
                    )}
                  </div>
                  <div role="cell" data-col="carga" data-rd-ajustes="carga">
                    {atende && a ? (
                      <>
                        <span className="rd-fs-13" data-rd-ajustes="carga-texto">
                          {load} {t("de")} {capacity}
                        </span>
                        <span data-rd-ajustes="carga-trilho" aria-hidden="true">
                          <span
                            data-rd-ajustes="carga-barra"
                            data-cheia={load >= capacity ? "sim" : undefined}
                            style={{ width: `${pct}%` }}
                          />
                        </span>
                      </>
                    ) : (
                      <span className="rd-fs-13" data-rd-ajustes="mudo">—</span>
                    )}
                  </div>
                </>
              )}

              <div role="cell" data-col="menu">
                {canManage && !m.membro_da_agencia ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" aria-label={`${t("Ações")} ${nome}`}>
                        <DotsThree size={20} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {!m.revoked_at ? (
                        <DropdownMenuItem onClick={() => setInterfaceMember(m)}>
                          {t("Interface…")}
                        </DropdownMenuItem>
                      ) : null}
                      {ehVoce ? null : m.revoked_at ? (
                        <DropdownMenuItem
                          disabled={reativar.isPending}
                          onClick={() => void reativar.mutateAsync(m.user_id)}
                        >
                          {t("Devolver acesso")}
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onClick={() => setRevokeDialog(m)}
                        >
                          {t("Revogar acesso")}
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            </div>
          );
        })}
        {filtrados.length === 0 ? (
          <div data-rd-ajustes="pessoas-vazio" className="rd-fs-13">
            {t("Ninguém encontrado com essa busca.")}
          </div>
        ) : null}
      </div>

      <section data-rd-ajustes="papeis" aria-label={t("Papéis")}>
        <h2 className="rd-fs-13">{t("Administrador sempre pode tudo.")}</h2>
        <div data-rd-ajustes="papeis-grade">
          {PAPEIS_INFO.map((p) => (
            <p key={p.papel} className="rd-fs-13">
              <strong>{t(rotuloDoPapel(p.papel))}</strong> — {t(p.desc)}
            </p>
          ))}
        </div>
      </section>

      {interfaceMember && (
        <MemberInterfaceDialog
          key={interfaceMember.user_id}
          member={interfaceMember}
          onClose={() => setInterfaceMember(null)}
        />
      )}
      <Dialog open={!!revokeDialog} onOpenChange={(o) => !o && setRevokeDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Revogar acesso")}</DialogTitle>
            <DialogDescription>
              {revokeDialog?.email ?? revokeDialog?.user_id}{" "}
              {t("perderá acesso ao tenant. Esta ação pode ser desfeita reconvidando o membro.")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRevokeDialog(null)}>
              {t("Cancelar")}
            </Button>
            <Button
              variant="destructive"
              disabled={revoke.isPending}
              onClick={async () => {
                if (!revokeDialog) return;
                try {
                  await revoke.mutateAsync(revokeDialog.user_id);
                  toast.success(t("Acesso revogado."));
                  setRevokeDialog(null);
                } catch {
                  /* showApiError already triggered by the hook */
                }
              }}
            >
              {t("Revogar")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
