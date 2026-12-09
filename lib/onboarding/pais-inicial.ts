import { paisesOferecidos } from "@/lib/legal/perfil-do-pais";

/**
 * O país que o campo "País" do onboarding mostra marcado: o da empresa (o palpite
 * que o cadastro gravou; vazio é Brasil). País fora de `paisesOferecidos` devolve
 * vazio: o campo fica sem seleção e a pessoa escolhe, em vez de receber o Brasil
 * em silêncio (o que trocaria a moeda dela sem ela ter escolhido).
 */
export function paisInicialDoOnboarding(paisDaOrg: string | null | undefined): string {
  const codigo = (paisDaOrg ?? "").trim().toUpperCase() || "BR";
  return paisesOferecidos().some((p) => p.codigo === codigo) ? codigo : "";
}
