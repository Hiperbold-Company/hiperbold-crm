import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import Link from "next/link";
import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { bloqueioDoBotao, estadoDoBloqueio } from "@/lib/billing/planos/estado-do-bloqueio";
import { InboxLayout } from "@/components/inbox/InboxLayout";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { lerRascunho, type AvisoDeRascunho } from "@/lib/inbox/rascunho-sugerido";
import { configAssinatura } from "@/lib/messaging/assinatura";
import { carregarModulosDaLateral } from "@/app/actions/inbox/modulosDaLateral";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Chat" };

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; rascunho?: string }>;
}) {
  const user = await loadAuthUser();
  if (!user) redirect("/login");
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) {
    const idioma = user.idioma;
    // As duas saídas que a frase anterior oferecia — "aceite um convite" e
    // "contate o admin" — não existem para quem INSTALOU o sistema: não há
    // convite e o admin é ele. Este é o estado terminal do primeiro acesso que
    // falhou, e o link é a única porta para fora dele.
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground">
        <p>
          {traduzir(
            "Você não tem nenhuma organização ativa. Configure sua organização ou aceite um convite.",
            idioma,
          )}
        </p>
        <Link className="text-primary underline underline-offset-4" href="/get-started">
          {traduzir("Configurar minha organização", idioma)}
        </Link>
      </div>
    );
  }
  const { id, rascunho } = await searchParams;
  // Fase F3, tarefa 9: item "leads" para o "Novo Lead" do painel lateral.
  const estado = await estadoDoBloqueio(createAdminClient(), activeOrg.orgId, {}, logger);
  const bloqueio = bloqueioDoBotao(estado, "leads");
  // A preferência do painel do contato recolhido é lida AQUI, no servidor, pelo
  // mesmo motivo do `sidebar_collapsed` (`app/app/layout.tsx`): sem isto o
  // primeiro render traz o painel aberto e a grade só se ajusta depois da
  // hidratação — a conversa nasce estreita e pula para larga.
  const painelRecolhido = (await cookies()).get("inbox_painel_recolhido")?.value === "1";
  // A LATERAL DESTA PESSOA (#3008): quais módulos e em que ordem. Vem do
  // metadata da própria pessoa, lido no servidor pela mesma razão do recolhido
  // acima — a lateral não pode nascer completa e "pular" para a escolhida
  // depois da hidratação. Sem preferência gravada (o caso comum), devolve o
  // padrão do produto, que é exatamente a lateral de hoje.
  const { modulos: modulosDaLateral } = await carregarModulosDaLateral();
  // ?rascunho= é a ponta da caixa de entrada da issue #1611: o texto mora no
  // servidor, e a URL só carrega o ID. Aqui a leitura acontece com a SESSÃO do
  // atendente (RLS), então um rascunho de outra organização vira
  // "não encontrado" por construção. Os três recusos (outra conversa, já usado,
  // vencido) viram aviso — a issue pede a conversa abrindo "sem texto e com
  // aviso", e silenciar faria o atendente achar que o texto nunca existiu.
  let avisoDeRascunho: AvisoDeRascunho | null = null;
  if (rascunho && id) {
    const db = await createClient();
    avisoDeRascunho = {
      conversationId: id,
      leitura: await lerRascunho(db, {
        organizationId: activeOrg.orgId,
        conversationId: id,
        draftId: rascunho,
      }),
    };
  }
  // A organização assina as mensagens dos atendentes? Só então o compositor
  // oferece "Enviar sem assinatura". Lido com a SESSÃO (RLS); sem linha ou com
  // erro, a opção não aparece.
  const { data: org } = await (await createClient())
    .from("organizations")
    .select("settings")
    .eq("id", activeOrg.orgId)
    .maybeSingle();
  // O instante do SERVIDOR vai por prop para o primeiro render da Inbox ser
  // idêntico ao HTML; o relógio de quem lê só decide depois de hidratar.
  const agoraInicial = new Date().toISOString();
  return (
    <InboxLayout
      agoraInicial={agoraInicial}
      initialSelectedId={id ?? null}
      bloqueio={bloqueio}
      rascunho={avisoDeRascunho}
      painelRecolhidoInicial={painelRecolhido}
      modulosDaLateral={modulosDaLateral}
      assinaHumanos={configAssinatura(org?.settings).humanos}
    />
  );
}
