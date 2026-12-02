import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { temPonteiroCanonico } from "@/lib/ai/skills/ponteiro-canonico";
import { temVersaoNovaNoCatalogo } from "@/lib/ai/skills/versao-nova-catalogo";
import { compararSkill, type ComparativoEntrada } from "@/lib/ai/skills/comparativo";
import { extrasDaLinha, lerExtrasDasAcoes } from "@/lib/ai/skills/extras-das-acoes";
import { lerFerramentasDaTela } from "@/lib/ai/confirmacao/tela";
import type { SkillsState } from "@/hooks/ai/useSkills";
import { traduzir } from "@/lib/i18n/dicionario";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { SkillsClient } from "./_client";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";

export const dynamic = "force-dynamic";

export default async function SkillsPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  if (!(user.is_platform_admin && !user.support) && ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect(await urlSemAcesso());
  }

  const admin = createAdminClient();

  const [{ data: orgPointers }, { data: platformPointers }] = await Promise.all([
    admin.from("skill_pointers").select("name, version_id, updated_at").eq("organization_id", activeOrg.orgId),
    admin.from("skill_pointers").select("name, version_id").is("organization_id", null),
  ]);

  const orgRows = (orgPointers ?? []).filter(temPonteiroCanonico);
  const platformRows = (platformPointers ?? []).filter(temPonteiroCanonico);
  const versionIds = [...new Set([...orgRows, ...platformRows].map((p) => p.version_id))];

  const { data: versionsRaw } =
    versionIds.length > 0
      ? await admin
          .from("skill_versions")
          .select("id, description, body, matcher, forked_from_version_id")
          .in("id", versionIds)
      : { data: [] };
  const versionById = new Map((versionsRaw ?? []).map((v) => [v.id, v]));

  // Mesmo montador do GET /api/v1/ai/skills: agentes, usos no mês e chave liga/desliga.
  const extras = await lerExtrasDasAcoes(admin, activeOrg.orgId, activeOrg.timezone);

  // Mesma régua do GET /api/v1/ai/skills (temVersaoNovaNoCatalogo), por name,
  // para o aviso de versão nova vir pronto no primeiro paint (SSR) — não só
  // depois do refetch da rota.
  const platformVersionByName = new Map(platformRows.map((p) => [p.name, p.version_id]));

  const installed: SkillsState["installed"] = orgRows.map((p) => {
    const v = versionById.get(p.version_id);
    const forked = v?.forked_from_version_id;
    const plataforma = platformVersionByName.get(p.name);
    const versaoNova = temVersaoNovaNoCatalogo(forked, plataforma);
    // Comparativo (o que mudou) entre a cópia da org e a versão atual do catálogo —
    // mesma régua do GET /api/v1/ai/skills, para vir pronto no primeiro paint (SSR).
    const versaoCatalogo = plataforma ? versionById.get(plataforma) : undefined;
    let comparativo: ReturnType<typeof compararSkill> | null = null;
    if (versaoNova && v && versaoCatalogo && v.matcher && versaoCatalogo.matcher) {
      const orgEntrada: ComparativoEntrada = {
        description: v.description,
        body: v.body ?? "",
        matcher: v.matcher,
      };
      const catalogoEntrada: ComparativoEntrada = {
        description: versaoCatalogo.description,
        body: versaoCatalogo.body ?? "",
        matcher: versaoCatalogo.matcher,
      };
      comparativo = compararSkill(orgEntrada, catalogoEntrada);
    }
    return {
      name: p.name,
      description: v?.description ?? "",
      version_id: p.version_id,
      source: (forked ? "catalog" : "manual") as "catalog" | "manual",
      versao_nova_catalogo: versaoNova,
      comparativo,
      updated_at: p.updated_at,
      ...extrasDaLinha(extras, p.name),
    };
  });

  const installedNames = new Set(installed.map((i) => i.name));
  const catalog: SkillsState["catalog"] = platformRows
    .filter((p) => !installedNames.has(p.name))
    .map((p) => ({
      name: p.name,
      description: versionById.get(p.version_id)?.description ?? "",
      ...extrasDaLinha(extras, p.name),
    }));

  const initialState: SkillsState = { installed, catalog };
  const idioma = user.idioma;

  // Com o redesign, o cabeçalho é da própria lista (ListaPadrao), que traz também as ferramentas
  // com efeito e a confirmação de cada uma (Leva 4) — mesmo montador do GET da rota.
  if (await redesignNaRequisicao()) {
    const ferramentas = await lerFerramentasDaTela(admin, activeOrg.orgId, activeOrg.timezone);
    return (
      <div className="flex h-full min-h-0 flex-col">
        <SkillsClient initialState={initialState} ferramentasIniciais={ferramentas} />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{traduzir("Ações da IA", idioma)}</h1>
        <p className="text-sm text-muted-foreground">
          {traduzir(
            "Habilidades especializadas que seus agentes carregam só quando a conversa pede — instale prontas do catálogo ou envie a sua.",
            idioma,
          )}
        </p>
      </header>
      <SkillsClient initialState={initialState} />
    </div>
  );
}
