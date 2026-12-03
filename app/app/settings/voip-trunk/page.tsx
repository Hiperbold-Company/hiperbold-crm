import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";
import { TrunkSettingsClient, type TrunkSettingsRow } from "./_client";
import { marcaDosAjustes } from "@/lib/redesign/ajustes";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";

export const dynamic = "force-dynamic";

const SAFE_COLUMNS =
  "organization_id, host, port, username, password_last4, from_domain, endpoint_name, is_active, updated_by, created_at, updated_at";

export default async function TrunkSettingsPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect(await urlSemAcesso());
  }
  const idioma = user.idioma;

  const supabase = await createClient();
  const { data } = await supabase
    .from("voip_trunk_settings_safe")
    .select(SAFE_COLUMNS)
    .eq("organization_id", activeOrg.orgId)
    .maybeSingle();

  const canWrite = ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <header data-rd-ajustes={marcaDosAjustes(await redesignNaRequisicao())("cabecalho")}>
        <h1 className="text-2xl font-semibold tracking-tight">{traduzir("Linha telefônica (SIP)", idioma)}</h1>
        <p className="text-sm text-muted-foreground">
          {traduzir(
            "Credenciais de registro do seu provedor SIP (Asterisk/AudioSocket). Depois de salvar, aplique o bloco abaixo em",
            idioma,
          )}{" "}
          <code>asterisk/pjsip.conf</code>{" "}
          {traduzir("na VPS — a aplicação ainda é manual.", idioma)}
        </p>
      </header>
      <TrunkSettingsClient initialData={(data as TrunkSettingsRow | null) ?? null} canWrite={canWrite} />
    </div>
  );
}
