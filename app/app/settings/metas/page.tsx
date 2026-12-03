/**
 * Configurações → Meta de vendas (issue #3025, fatia 1).
 *
 * ─── Por que a porta fica em Configurações, e não no Desempenho ─────────────
 * O Desempenho é onde se LÊ o progresso — a tela de uso diário, aberta por
 * ATTENDANT e manager. Definir o alvo é decisão de quem administra a empresa, e
 * ela se toma uma vez por mês. Mesma separação das vizinhas: o número se lê em
 * Análise, e se ajusta em Configurações.
 *
 * ─── `manager+`, e a tela diz por quê ───────────────────────────────────────
 * `definirMetaMensal` é quem autoriza na action; aqui o gate é a MESMA
 * régua (o dono da instalação entra), e quem estiver abaixo vai para /403 em vez
 * de ver um formulário que não salva. O ponto de leitura é o client de SESSÃO:
 * a RLS de `crm_metas` deixa qualquer membro LER a meta da empresa, então o
 * valor atual aparece sem client privilegiado nenhum.
 */
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK, escreveComoPlatformAdmin } from "@/lib/auth/types";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { traduzir } from "@/lib/i18n/dicionario";
import { mesLocal } from "@/lib/metas/periodo";
import { createClient } from "@/lib/supabase/server";

import { FormularioDaMeta, type MetaGravada } from "./_form";
import { marcaDosAjustes } from "@/lib/redesign/ajustes";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";

export const metadata = { title: "Meta de vendas" };
export const dynamic = "force-dynamic";

export default async function MetaDeVendasPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  // O dono da instalação (sem modo suporte) passa; o resto precisa de manager.
  if (!(escreveComoPlatformAdmin(user) && !user.support) && ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect(await urlSemAcesso());
  }

  const mes = mesLocal();
  const supabase = await createClient();
  // Todas as metas do MÊS sem funil — a da empresa e as dos vendedores (migration
  // 1052): o formulário mostra a que já existe para o dono escolhido.
  const { data } = await supabase
    .from("crm_metas")
    .select("indicador, vendedor_id, alvo, alvo_cents")
    .eq("organization_id", activeOrg.orgId)
    .is("pipeline_id", null)
    .eq("periodo", `${mes}-01`);
  const metas: MetaGravada[] = (
    (data ?? []) as Array<{
      indicador: string;
      vendedor_id: string | null;
      alvo: number | null;
      alvo_cents: number | string | null;
    }>
  )
    .filter((m) => m.indicador === "vendas_ganhas" || m.indicador === "receita_ganha")
    .map((m) => ({
      vendedor_id: m.vendedor_id ?? null,
      indicador: m.indicador as MetaGravada["indicador"],
      alvo: m.alvo == null ? null : Number(m.alvo),
      alvo_cents: m.alvo_cents == null ? null : Number(m.alvo_cents),
    }));
  const moeda = await moedaDaOrganizacao(supabase, activeOrg.orgId);

  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-6">
      <header data-rd-ajustes={marcaDosAjustes(await redesignNaRequisicao())("cabecalho")} className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t("Meta de vendas")}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t(
            "Quanto a empresa — ou um vendedor — quer vender neste mês. O Desempenho passa a mostrar o quanto já foi feito contra esse número: o realizado, o percentual, o quanto falta e a projeção até o fim do mês.",
          )}
        </p>
      </header>

      <FormularioDaMeta mes={mes} metas={metas} moeda={moeda} />

      <p className="max-w-2xl text-xs text-muted-foreground">
        {t(
          "A meta pode ser da EMPRESA inteira ou de um vendedor: a quantidade de vendas ganhas e, se quiser, a receita em dinheiro dos negócios ganhos no mês. O que conta é o negócio fechado como ganho dentro do mês; na meta do vendedor, só os negócios em que ele é o responsável. A meta de quem sai da equipe para de contar.",
        )}
      </p>
    </div>
  );
}
