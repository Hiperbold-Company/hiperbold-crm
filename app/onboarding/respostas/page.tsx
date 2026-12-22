import { redirect } from "next/navigation";

import { loadOnboardingState } from "@/app/actions/onboarding/_shared";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { idiomaDaTela } from "@/lib/i18n/idiomas";
import { exigirPlanoPagoParaSeguir } from "@/lib/onboarding/contexto";
import { convidarParaRespostas } from "@/lib/onboarding/respostas-prontas";
import { escolherPacotePorTexto } from "@/lib/onboarding/sugerir-funil";
import { RespostasClient } from "./_client";

export const dynamic = "force-dynamic";

/**
 * Respostas rápidas prontas, por tipo de negócio. É um convite da tela final, não um passo: fica fora
 * de `PASSOS`, não trava a saída e some depois de aplicado ou dispensado.
 */
export default async function RespostasPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/login");
  await exigirPlanoPagoParaSeguir(activeOrg.orgId);

  const { state } = await loadOnboardingState(activeOrg.orgId);
  if (activeOrg.role !== "admin" || !convidarParaRespostas(state)) redirect("/onboarding/done");

  const tipo = escolherPacotePorTexto(`${activeOrg.name} ${state.welcome?.o_que_faz ?? ""}`).id;
  return <RespostasClient tipoInicial={tipo} idioma={idiomaDaTela(user.idioma)} />;
}
