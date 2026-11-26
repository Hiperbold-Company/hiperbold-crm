import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { marcaDaAgenda } from "@/lib/redesign/agenda";
import { RadarRedesenhado } from "./_components/RadarRedesenhado";
import { RiskRadarList } from "./_components/RiskRadarList";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Radar" };

export default async function RadarPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  // `t` local em vez do hook: esta página é componente de SERVIDOR, e lá o
  // idioma vem resolvido em `user.idioma` (a cadeia pessoa → organização →
  // padrão vive em `lib/auth/server.ts`), sem reler o `locale` cru.
  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);
  const ligado = await redesignNaRequisicao();
  const rd = marcaDaAgenda(ligado);

  // Chave ligada: o Radar do protótipo v49 (título curto, filtros, resumo e
  // cartões). Desligada: a tela de sempre, sem uma requisição a mais.
  if (ligado) {
    return (
      <div className="flex h-full flex-col gap-3.5 md:p-6" data-rd-agenda={rd("radar-tela")}>
        <header data-rd-agenda={rd("radar-cabecalho")}>
          <h1 className="text-2xl font-semibold tracking-tight">{t("Radar")}</h1>
          <p className="text-sm text-muted-foreground">
            {t("Quem esfriou e ainda está aberto — o que corre risco de morrer sem resposta.")}
          </p>
        </header>
        <RadarRedesenhado />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-6 md:p-6" data-rd-agenda={rd("radar-tela")}>
      <header data-rd-agenda={rd("radar-cabecalho")}>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Radar de risco")}</h1>
        <p className="text-sm text-muted-foreground">
          {t(
            "Demandas abertas que esfriaram e precisam de você. Se o assistente já agendou um retorno, aparece como “em voo”; sem próximo passo, é risco de perder o cliente.",
          )}
        </p>
      </header>
      <RiskRadarList />
    </div>
  );
}
