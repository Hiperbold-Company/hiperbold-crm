import type { Metadata } from "next";
import { NavHub } from "@/components/shell/NavHub";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { temConexaoPropria } from "@/lib/channels/responsavel-da-conexao";
import { roleAtLeast } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { redesignNaRequisicao } from "@/lib/redesign/chave";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Configurações" };

/**
 * Hub de Organização.
 *
 * A lista de cards que vivia aqui era uma segunda navegação escrita à mão, e
 * divergia do sidebar — Funis, Conexões e Audit Log apareciam como se fossem
 * configuração, quando são CRM, Canais e Análise. Agora o conteúdo vem do
 * registro, e o que sobra aqui é o que de fato é organização: sua conta, sua
 * empresa, e quem tem acesso ao quê.
 *
 * O card-ponte para "Canal oficial (Meta) e templates" que a `main` manteve
 * aqui NÃO foi perdido no merge — ele foi promovido. A ponte existia porque
 * conectar canal tinha duas respostas dependendo do WhatsApp, e quem já sabia
 * procurar em Configurações precisava continuar achando. Com o registro, o
 * grupo CANAIS fica visível no sidebar para todo admin e o ⌘K acha "canal
 * oficial" por nome — a pergunta passa a ter um lugar só, que é o que a ponte
 * tentava ensinar apontando para outro.
 */
export default async function SettingsHubPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  const idioma = user.idioma;
  const v2 = await redesignNaRequisicao();
  const admin = createAdminClient();
  // No v2 o hub filtra também pela capacidade (Modelos de proposta), como a
  // coluna de Configurações já faz. O visual antigo segue sem esse filtro.
  const capacidades = v2 && activeOrg ? await capacidadesDaOrganizacao(admin, activeOrg.orgId) : undefined;
  // "Minha conexão" (Sua conta, no v2): só para quem não vê Conexões e é responsável por um número.
  const responsavelDeConexao =
    !!activeOrg && !roleAtLeast(activeOrg.role, "manager") && roleAtLeast(activeOrg.role, "agent")
      ? await temConexaoPropria(await createClient(), { organizationId: activeOrg.orgId, userId: user.id })
      : false;

  return (
    <NavHub
      group="organizacao"
      isPlatformAdmin={user.is_platform_admin && !user.support}
      role={activeOrg?.role ?? null}
      interfaceSettings={activeOrg?.interface_settings}
      // A porta do banco externo mora neste hub, e só existe com o módulo ligado.
      modulosLigados={await modulosLigados(admin)}
      capacidadesLigadas={capacidades}
      pessoa={{ responsavelDeConexao }}
      title={traduzir("Configurações", idioma)}
      subtitle={traduzir("Sua conta, os dados da empresa e quem tem acesso ao quê.", idioma)}
      locale={idioma}
      redesignConfiguracoes={v2}
    />
  );
}
