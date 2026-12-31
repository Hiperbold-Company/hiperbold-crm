/**
 * Integrações › Calendly.
 *
 * Três estados, no molde da página da Nuvemshop:
 *   1. recurso desligado nesta empresa → botão "Ligar o Calendly";
 *   2. ligado e sem conexão → passo a passo do token + escolhas + Conectar;
 *   3. conectado → conta, quantas reuniões vieram, ajustes e Desconectar.
 *
 * Gerente para cima. O estado é lido com o admin client filtrado pela
 * organização da sessão; nenhum segredo sai desta página.
 */
import { redirect } from "next/navigation";

import { CalendarBlank } from "@/lib/ui/icons";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";
import { rotulosDosResponsaveisDaAgenda } from "@/lib/agenda/rotulos-dos-responsaveis";
import { calendlyLigadoNaEmpresa, lerConfiguracaoDoCalendly, PROVEDOR_CALENDLY } from "@/lib/calendly/configuracao";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";

import { PainelDoCalendly, type OpcoesDoCalendly } from "./_components/PainelDoCalendly";
import { quemPodeSerEscolhido } from "@/lib/team/recebe-atendimento";

export const dynamic = "force-dynamic";
export const metadata = { title: "Calendly" };

export default async function CalendlyPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  const dono = user.is_platform_admin && !user.support;
  if (!dono && ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) redirect(await urlSemAcesso());
  const idioma = user.idioma;
  const org = activeOrg.orgId;
  const admin = createAdminClient();

  const [{ data: organizacao }, { data: integracao }, { data: tipos }, { data: membros }, { data: funis }] = await Promise.all([
    admin.from("organizations").select("settings").eq("id", org).maybeSingle(),
    admin
      .from("tenant_integrations")
      .select("status, store_metadata")
      .eq("organization_id", org)
      .eq("provider", PROVEDOR_CALENDLY)
      .maybeSingle(),
    admin
      .from("calendar_event_types")
      .select("id, name, service_enabled")
      .eq("organization_id", org)
      .eq("is_active", true)
      .order("name"),
    admin.from("user_organizations").select("user_id, recebe_atendimento").eq("organization_id", org).is("revoked_at", null),
    admin
      .from("crm_pipelines")
      .select("id, name, crm_stages(id, name, position, is_archived)")
      .eq("organization_id", org)
      .eq("is_archived", false)
      .order("position"),
  ]);

  const config = integracao?.status === "healthy" ? lerConfiguracaoDoCalendly(integracao.store_metadata) : null;
  // Quem não recebe atendimento só aparece se já é o responsável gravado (migration 1322).
  const ids = quemPodeSerEscolhido(membros ?? [], config?.owner_user_id).map((m) => m.user_id);
  const rotulos = await rotulosDosResponsaveisDaAgenda(ids, (t) => traduzir(t, idioma));

  const opcoes: OpcoesDoCalendly = {
    tipos: ((tipos ?? []) as Array<{ id: string; name: string; service_enabled: boolean | null }>)
      .filter((t) => !t.service_enabled)
      .map((t) => ({ id: t.id, nome: t.name })),
    pessoas: ids.map((id) => ({ id, nome: rotulos.get(id)?.display_label ?? id })),
    etapas: ((funis ?? []) as Array<{
      id: string;
      name: string;
      crm_stages: Array<{ id: string; name: string; position: number; is_archived: boolean }> | null;
    }>).flatMap((f) =>
      (f.crm_stages ?? [])
        .filter((e) => !e.is_archived)
        .sort((a, b) => Number(a.position) - Number(b.position))
        .map((e) => ({ id: e.id, nome: `${f.name} › ${e.name}` })),
    ),
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <header className="flex items-start gap-4">
        <div className="rounded-md border border-border bg-surface p-3">
          <CalendarBlank size={28} weight="duotone" className="text-muted-foreground" aria-hidden />
        </div>
        <div>
          <h1 className="text-xl font-semibold">Calendly</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {traduzir(
              "A reunião que o cliente marca no Calendly aparece na Agenda, ligada ao contato e ao negócio. Cancelar e remarcar por lá também chega aqui.",
              idioma,
            )}
          </p>
        </div>
      </header>
      <PainelDoCalendly
        ligado={calendlyLigadoNaEmpresa((organizacao as { settings?: unknown } | null)?.settings)}
        conectado={
          config
            ? {
                email: config.calendly_email,
                importadas: config.importadas,
                event_type_id: config.event_type_id,
                owner_user_id: config.owner_user_id,
                etapa_ao_agendar_id: config.etapa_ao_agendar_id,
                etapa_ao_cancelar_id: config.etapa_ao_cancelar_id,
              }
            : null
        }
        opcoes={opcoes}
      />
    </div>
  );
}
