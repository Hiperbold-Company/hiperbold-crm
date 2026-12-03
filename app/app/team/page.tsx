import type { Metadata } from "next";
import Link from "next/link";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { ROLE_RANK } from "@/lib/auth/types";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TeamMembersClient } from "./_components/TeamMembersClient";
import { TeamInvitesClient } from "./_components/TeamInvitesClient";
import { AttendantsClient } from "./_components/AttendantsClient";
import { PermissoesPorPerfilClient } from "./_components/PermissoesPorPerfilClient";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import { LinkDeAjudaDaTela } from "@/components/ajuda/LinkDeAjudaDaTela";
import { SectorsClient } from "./_components/SectorsClient";
import { SetoresEmCartoes } from "./_components/SetoresEmCartoes";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { marcaDosAjustes } from "@/lib/redesign/ajustes";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { planoDaOrganizacao } from "@/lib/billing/planos/plano-da-organizacao";
import { logger } from "@/lib/logger";
import { PessoasDaEquipeClient } from "./_components/PessoasDaEquipeClient";
import { RotuloDeConvites } from "./_components/RotuloDeConvites";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Equipe" };

/**
 * As abas são endereçáveis, e isso não é conveniência.
 *
 * O editor de jornada — "meus horários de atendimento" — mora na aba
 * "Atendimento", atrás de um botão só de ícone. Quem abre a Agenda numa
 * instalação nova encontra o aviso "você ainda não publicou seus horários", e
 * antes deste parâmetro esse aviso não tinha para onde apontar: mandar o usuário
 * para `/app/team` o deixaria na aba de Membros, procurando.
 *
 * `aba` em português porque é o que aparece na barra de endereço de quem usa o
 * produto; os valores internos das abas seguem os do componente.
 */
const ABAS: Record<string, string> = { membros: "members", atendimento: "attendants", permissoes: "permissions" };
// Redesign: o protótipo tem Pessoas, Setores e Convites; Atendimento e Permissões seguem como abas.
const ABAS_NOVAS: Record<string, string> = { pessoas: "members", convites: "invites" };

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<{ aba?: string }>;
}) {
  const { aba } = await searchParams;
  const user = await requireAuth();
  // Setores são módulo opcional da instalação (doc 213): desligado, a aba, o
  // endereço `?aba=setores` e a coluna da aba Atendimento somem juntos.
  const setoresLigado = await moduloLigado(createAdminClient(), "setores");
  const ligado = await redesignNaRequisicao();
  const base = ligado ? { ...ABAS, ...ABAS_NOVAS } : ABAS;
  const abas = setoresLigado ? { ...base, setores: "sectors" } : base;
  // Valor desconhecido cai na aba padrão em vez de deixar as duas fechadas —
  // link velho ou digitado errado não pode devolver uma tela sem conteúdo.
  const abaInicial = abas[aba ?? ""] ?? "members";
  // `t` local em vez do hook: esta página é componente de SERVIDOR, e lá o
  // idioma vem resolvido em `user.idioma` (a cadeia pessoa → organização →
  // padrão vive em `lib/auth/server.ts`).
  const t = (texto: string) => traduzir(texto, user.idioma);
  const activeOrg = await resolveActiveOrg(user);
  const isAdmin = !!activeOrg && ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;
  const isManager = !!activeOrg && ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;

  const rd = marcaDosAjustes(ligado);
  // Vagas do plano para "N pessoas com acesso de M do plano" (só no redesign).
  const limiteDoPlano =
    ligado && activeOrg
      ? ((await planoDaOrganizacao(createAdminClient(), activeOrg.orgId, logger)).limites.membros ?? null)
      : null;

  return (
    <div data-rd-ajustes={rd("pagina")} data-rd-faixa={ligado ? "tela" : undefined} className="flex h-full flex-col gap-6 md:p-6">
      <header data-rd-ajustes={rd("cabecalho")} data-rd-faixa={ligado ? "cabecalho" : undefined} className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{t("Equipe")}</h1>
          <p className="text-sm text-muted-foreground">
            {ligado
              ? t("Quem trabalha aqui, com qual papel e quanta conversa cada um aguenta.")
              : t("Gestão de membros, roles e atendimento do tenant.")}
          </p>
          <LinkDeAjudaDaTela />
        </div>
        {isAdmin ? (
          <Button asChild className="shrink-0">
            <Link href="/app/team/invite">{ligado ? `+ ${t("Convidar pessoas")}` : t("Convidar membros")}</Link>
          </Button>
        ) : null}
      </header>

      <Tabs defaultValue={(abaInicial === "permissions" || abaInicial === "invites") && !isManager ? "members" : abaInicial} className="flex flex-1 flex-col">
        <TabsList data-rd-ajustes={rd("abas")}>
          <TabsTrigger value="members">{ligado ? t("Pessoas") : t("Membros")}</TabsTrigger>
          {ligado && setoresLigado ? <TabsTrigger value="sectors">{t("Setores")}</TabsTrigger> : null}
          {ligado && isManager ? (
            <TabsTrigger value="invites">
              <RotuloDeConvites />
            </TabsTrigger>
          ) : null}
          <TabsTrigger value="attendants">{t("Atendimento")}</TabsTrigger>
          {/* Permissões por perfil: gerente vê em modo leitura (sabe o que pode),
              só o administrador edita — a action confere de novo. */}
          {isManager ? <TabsTrigger value="permissions">{t("Permissões")}</TabsTrigger> : null}
          {!ligado && setoresLigado ? (
            <TabsTrigger value="sectors">{t("Setores")}</TabsTrigger>
          ) : null}
        </TabsList>
        <TabsContent value="members" className="mt-4 flex flex-col gap-8">
          {/*
            Ler a equipe é de gerente em diante (spec 13 §4; `GET /api/v1/team` faz
            `requireRole("manager")`). A página é aberta a todos — setores e a aba de
            atendimento valem para qualquer membro —, então quem atende ou só lê
            caía aqui num "Erro ao carregar membros." em vermelho. A recusa diz o
            que fazer, como a da aba de atendimento.
          */}
          {isManager && ligado ? (
            <PessoasDaEquipeClient
              currentUserId={user.id}
              canManage={isAdmin}
              setoresLigado={setoresLigado}
              limiteDoPlano={limiteDoPlano}
              podeMarcarAusencia={isManager}
            />
          ) : isManager ? (
            <TeamMembersClient currentUserId={user.id} canManage={isAdmin} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {t(
                "A lista de membros e os papéis ficam com gerentes e administradores. Para mudar o seu papel ou chamar alguém para a equipe, fale com quem administra a empresa.",
              )}
            </p>
          )}
          {/*
            Convites pendentes vivem AQUI, na mesma aba de quem já entrou —
            antes só apareciam numa lista efêmera dentro do modal "Convidar
            membros", que sumia ao fechar. Manager+ vê; só admin reenvia/revoga
            (as rotas são admin-only). Ver `docs/testing/user-journey-map.md`.
          */}
          {isManager && !ligado ? <TeamInvitesClient canManage={isAdmin} /> : null}
        </TabsContent>
        {ligado && isManager ? (
          <TabsContent value="invites" className="mt-4">
            <TeamInvitesClient canManage={isAdmin} />
          </TabsContent>
        ) : null}
        <TabsContent value="attendants" className="mt-4">
          {isManager ? (
            <AttendantsClient
              canManage={isManager}
              organizationTimezone={fusoUtilizavel(activeOrg?.timezone)}
              setoresLigado={setoresLigado}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {/*
                A recusa DIZ O QUE FAZER, e isso passou a importar porque a Agenda
                agora manda gente para cá: o aviso "você ainda não publicou seus
                horários" aponta para esta aba. Quem atende sem ser gerente chega
                aqui pelo link e, antes, só lia a regra — um beco novo, criado pelo
                próprio conserto do beco anterior.

                O buraco de VERDADE continua aberto e está escrito de propósito: a
                rota `PATCH /api/v1/attendants/availability/[user_id]` autoriza a
                pessoa a mudar a PRÓPRIA jornada (`isSelf`), e não há tela para
                isso. Enquanto não houver, pedir a um gerente é o caminho real.
              */}
              {t(
                "Só gerentes e administradores editam os horários de atendimento da equipe. Para publicar os seus, peça a um gerente que abra esta aba e use o botão “Editar horário” ao lado do seu nome.",
              )}
            </p>
          )}
        </TabsContent>
        {isManager ? (
          <TabsContent value="permissions" className="mt-4">
            <PermissoesPorPerfilClient podeEditar={isAdmin} />
          </TabsContent>
        ) : null}
        {setoresLigado ? (
          <TabsContent value="sectors" className="mt-4">
            {/* Qualquer membro lê os setores; só manager+ cadastra
                (as rotas de escrita exigem manager). */}
            {ligado ? (
              <SetoresEmCartoes canManage={isManager} setoresLigado={setoresLigado} />
            ) : (
              <SectorsClient canManage={isManager} setoresLigado={setoresLigado} />
            )}
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
