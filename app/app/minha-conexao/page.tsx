import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import { conexoesDoResponsavel } from "@/lib/channels/responsavel-da-conexao";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";
import { MinhaConexaoClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Minha conexão" };

/**
 * "Minha conexão": as conexões de WhatsApp de que a pessoa é RESPONSÁVEL (Configurações ›
 * Atendimento › responsáveis do canal), com nome, número, status e o Reconectar. Nada além.
 *
 * Quem administra continua em Conexões; esta tela existe para a atendente que tem o próprio número
 * e não vê Conexões (piso `manager`). A lista é lida com o cliente da SESSÃO e a organização da
 * sessão; a autorização de reconectar mora nas rotas (`requirePapelOuResponsavelDaConexao`).
 */
export default async function MinhaConexaoPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  const idioma = user.idioma;

  const r = await conexoesDoResponsavel(await createClient(), {
    organizationId: activeOrg.orgId,
    userId: user.id,
  });

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{traduzir("Minha conexão", idioma)}</h1>
        <p className="text-sm text-muted-foreground">
          {traduzir(
            "O WhatsApp ligado a você. Se ele cair, reconecte por aqui com o QR Code ou com o código no celular.",
            idioma,
          )}
        </p>
      </header>
      <MinhaConexaoClient
        conexoes={r.data}
        erro={r.error}
        // Leitor não reconecta (as rotas recusam abaixo de `agent`): não oferecer botão que dá 403.
        podeReconectar={user.is_platform_admin || roleAtLeast(activeOrg.role, "agent")}
      />
    </div>
  );
}
