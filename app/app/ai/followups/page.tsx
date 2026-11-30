import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { marcaDasAutomacoes } from "@/lib/redesign/automacoes";
import { ROLE_RANK } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";
import type { FollowupFlowPointerRow } from "@/hooks/followup/useFollowupFlows";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { carregarResumoDasReguas, contarFilaPendente } from "@/lib/followup/resumo-das-reguas";
import { FlowsList } from "./_components/FlowsList";
import { NovaReguaRd } from "./_components/NovaReguaRd";
import { QueueTab } from "./_components/QueueTab";

export const dynamic = "force-dynamic";

const FLOW_COLUMNS = "id, name, status, active_version_id, handoff_policy, updated_at";

export default async function FollowupFlowsPage() {
  const user = await requireAuth();
  // `t` local em vez do hook: esta página é componente de SERVIDOR, e lá o
  // idioma vem resolvido em `user.idioma` (a cadeia pessoa → organização →
  // padrão vive em `lib/auth/server.ts`).
  const t = (texto: string) => traduzir(texto, user.idioma);
  const rd = marcaDasAutomacoes(await redesignNaRequisicao());
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  // Fluxos (edição) segue exigindo manager+; a Fila (leitura) é de qualquer
  // member — o gate por tela fica dentro das abas (canWrite), não na rota.

  const supabase = await createClient();
  const { data } = await supabase
    .from("followup_flow_pointers")
    .select(FLOW_COLUMNS)
    .eq("organization_id", activeOrg.orgId)
    // Roteiro de atendimento não é follow-up (prova do #1130): tem tela própria.
    // Automação (0986) também: tem a tela /app/automacoes.
    .not("surface", "in", "(atendimento,automacao)")
    .order("updated_at", { ascending: false });

  const flows = (data ?? []) as unknown as FollowupFlowPointerRow[];
  const canWrite = ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;
  const redesign = rd("pagina") !== undefined;
  // Só no redesign: gatilho, tentativas, agente e contagens por régua + itens da fila.
  // Desligado, nenhuma consulta a mais e o DOM sai como era.
  let resumos: Awaited<ReturnType<typeof carregarResumoDasReguas>> | undefined;
  let filaPendente: number | undefined;
  if (redesign) {
    const { data: gatilhos } = await supabase
      .from("followup_flow_pointers")
      .select("id, trigger_config")
      .eq("organization_id", activeOrg.orgId)
      .in("id", flows.map((f) => f.id));
    const gatilhoDoId = new Map((gatilhos ?? []).map((g) => [g.id, g.trigger_config as unknown]));
    [resumos, filaPendente] = await Promise.all([
      carregarResumoDasReguas(
        supabase,
        activeOrg.orgId,
        flows.map((f) => ({
          id: f.id,
          active_version_id: f.active_version_id,
          trigger_config: gatilhoDoId.get(f.id) ?? null,
        })),
        t,
      ),
      contarFilaPendente(supabase, activeOrg.orgId),
    ]);
  }
  const reguasLigadas = flows.filter((f) => f.status === "active").length;
  const listaDeAbas = (
    <TabsList data-rd-automacoes={rd("abas")}>
      {redesign ? (
        <TabsTrigger value="fluxos">{t("Réguas")}</TabsTrigger>
      ) : (
        <TabsTrigger value="fluxos">{t("Fluxos")}</TabsTrigger>
      )}
      <TabsTrigger value="fila">
        {t("Fila")}
        {filaPendente !== undefined ? (
          <span data-rd-ia="contador-fila" className="ml-1.5 text-xs text-text-muted">
            {filaPendente}
          </span>
        ) : null}
      </TabsTrigger>
    </TabsList>
  );

  const linhaDeAbas = (
    <div className="flex flex-wrap items-center gap-3.5">
      {listaDeAbas}
      <span data-rd-ia="resumo-reguas" className="text-sm text-text-muted">
        {`${flows.length} ${flows.length === 1 ? t("régua") : t("réguas")} · ${reguasLigadas} ${reguasLigadas === 1 ? t("ligada") : t("ligadas")}`}
      </span>
    </div>
  );
  const conteudoDasAbas = (
    <>
      <TabsContent value="fluxos">
        <FlowsList initialData={flows} canWrite={canWrite} resumos={resumos} />
      </TabsContent>
      <TabsContent value="fila">
        <QueueTab canWrite={canWrite} />
      </TabsContent>
    </>
  );
  const textoDoCabecalho = (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight" data-rd-automacoes={rd("titulo")}>Follow-ups</h1>
      <p className="text-sm text-text-muted" data-rd-automacoes={rd("descricao")}>
        {redesign
          ? t("Como o agente retoma uma conversa que esfriou, para nenhuma morrer no silêncio.")
          : t("Fluxos automáticos de reengajamento — silêncio, etapa, webhook ou resposta do contato, sem intervenção em cada mensagem.")}
      </p>
    </div>
  );

  // Redesign: as abas (Réguas/Fila) e o resumo moram DENTRO da faixa branca do topo, como no v49.
  // O <Tabs> passa a abraçar a faixa, porque a lista de abas precisa estar dentro dele.
  if (redesign) {
    return (
      <div className="flex h-full flex-col gap-6 p-6" data-rd-automacoes={rd("pagina")} data-rd-faixa="tela">
        <Tabs defaultValue="fluxos" className="flex flex-1 flex-col gap-6">
          <header className="flex flex-col gap-4" data-rd-automacoes={rd("cabecalho")} data-rd-faixa="cabecalho">
            <div className="flex flex-wrap items-center justify-between gap-2" data-rd-ia="faixa-topo">
              {textoDoCabecalho}
              {canWrite ? <NovaReguaRd /> : null}
            </div>
            {linhaDeAbas}
          </header>
          {conteudoDasAbas}
        </Tabs>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-6 p-6" data-rd-automacoes={rd("pagina")} data-rd-faixa={rd("pagina") ? "tela" : undefined}>
      <header className="flex flex-wrap items-end justify-between gap-2" data-rd-automacoes={rd("cabecalho")} data-rd-faixa={rd("cabecalho") ? "cabecalho" : undefined}>
        {textoDoCabecalho}
      </header>
      <Tabs defaultValue="fluxos" className="flex flex-1 flex-col">
        {listaDeAbas}
        {conteudoDasAbas}
      </Tabs>
    </div>
  );
}
