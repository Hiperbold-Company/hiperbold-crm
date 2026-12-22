import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { loadOnboardingState } from "@/app/actions/onboarding/_shared";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { ROLE_RANK } from "@/lib/auth/types";
import { escolherPacotePorTexto } from "@/lib/onboarding/sugerir-funil";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { TemplatesClient } from "./_components/TemplatesClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Respostas rápidas" };

export default async function TemplatesPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app/inbox");
  const canShare = ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;
  // `t` local em vez do hook: esta página é componente de SERVIDOR, e lá o
  // idioma vem resolvido em `user.idioma` (a cadeia pessoa → organização →
  // padrão vive em `lib/auth/server.ts`), sem reler o `locale` cru.
  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);
  // O convite das respostas prontas, só para quem pode criá-las para a empresa. Sem saber o ramo, "Outro".
  const prontas = canShare
    ? {
        tipo: await loadOnboardingState(activeOrg.orgId)
          .then(({ state }) => escolherPacotePorTexto(`${activeOrg.name} ${state.welcome?.o_que_faz ?? ""}`).id)
          .catch(() => "generico"),
        idioma,
      }
    : undefined;
  // Onda 7: com a chave ligada o cliente desenha título, subtítulo e o botão
  // "Nova resposta" na mesma faixa, como o protótipo v49. Desligada, o de sempre.
  const ligado = await redesignNaRequisicao();

  if (ligado) {
    return (
      <div className="flex h-full flex-col gap-6 p-6" data-rd-respostas="pagina">
        <TemplatesClient canShare={canShare} currentUserId={user.id} prontas={prontas} />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <header>
        {/* "Respostas rápidas", não "Templates": estes são scripts do atendente,
            consumidos pelo composer do inbox. O nome "Templates" pertence aos da
            Meta (HSM), em Canais, onde é o termo técnico correto. Duas telas com
            o mesmo nome e propósitos opostos confundiam. A URL não muda. */}
        <h1 className="text-2xl font-semibold tracking-tight">{t("Respostas rápidas")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("Scripts salvos para responder mais rápido; pessoais ou compartilhados com a equipe.")}
        </p>
      </header>
      <TemplatesClient canShare={canShare} currentUserId={user.id} prontas={prontas} />
    </div>
  );
}
