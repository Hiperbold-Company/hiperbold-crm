import "server-only";

import { headers } from "next/headers";
import { cache } from "react";

import { isPublicPath } from "@/lib/auth/public-paths";
import { loadAuthUser, orgAtivaSemPortao } from "@/lib/auth/server";
import { env } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O redesign exclusivo da Hiperbold está ligado NESTA requisição?
 *
 * Regra: chave geral da instalação (`REDESIGN_HIPERBOLD=ligado`) OU
 * a empresa ativa de quem está logado não ter `settings.redesign.ligado === false`
 * (o novo visual é o padrão; ver `redesignDaEmpresa`), da empresa ativa de quem
 * está logado (fase 1: só o admin da plataforma liga, empresa por empresa).
 *
 * Só o SERVIDOR lê: o layout e as páginas decidem e passam o resultado por
 * prop/atributo. Nunca vira `NEXT_PUBLIC_*`, e nunca lança — sem sessão, sem
 * empresa ou qualquer falha é desligado, porque a raiz (`app/layout.tsx`)
 * depende dela em todas as telas. O `cache` do React dá UMA resposta por
 * requisição: a raiz, os `ProvedorDoRedesign` e cada tela leem a mesma.
 */
export const redesignNaRequisicao = cache(async (): Promise<boolean> => {
  try {
    if (valorLiga(env.REDESIGN_HIPERBOLD)) return true;

    // Só onde o proxy JÁ renovou a sessão. Nas telas públicas (`isPublicPath`)
    // o proxy segue direto, e ler a sessão aqui — num Server Component, que não
    // consegue gravar cookie — poderia girar o refresh token sem salvar o novo e
    // deslogar a pessoa depois. Nelas vale só a chave geral. Sem o cabeçalho do
    // proxy (`x-pathname`, sempre gravado por ele), não dá para saber: desligado.
    const caminho = (await headers()).get("x-pathname");
    if (!caminho) return false;
    // Só as telas do CRM (/app) seguem a opção por empresa. Todo o resto — a
    // área da Plataforma (/admin, só do dono da instalação), login, cadastro,
    // esqueci a senha, pagamento e as páginas públicas — fica SEMPRE no novo
    // visual (decisão do dono do produto, 30/11/2026).
    if (!dentroDoCrm(caminho)) return true;
    if (isPublicPath(caminho)) return false;

    const user = await loadAuthUser();
    if (!user) return false;

    // A empresa vem da sessão (fonte confiável), nunca de input.
    const org = await orgAtivaSemPortao(user);
    if (!org) return false;

    const { data, error } = await createAdminClient()
      .from("organizations")
      .select("settings")
      .eq("id", org.orgId)
      .maybeSingle();
    if (error) return false;
    return redesignDaEmpresa((data as { settings?: unknown } | null)?.settings);
  } catch {
    // Inclui o redirect do Next (NEXT_REDIRECT) lançado por `orgAtivaSemPortao`
    // numa sessão de suporte encerrada: a própria página fará o redirect.
    return false;
  }
});

/** /app e tudo abaixo dele: as telas do CRM (não confunde com /aplicativo). */
export function dentroDoCrm(caminho: string): boolean {
  return caminho === "/app" || caminho.startsWith("/app/");
}

/**
 * A regra pura da empresa: o novo visual é o PADRÃO (decisão do dono do
 * produto, 17/12/2026, com o App Review da Meta aprovado). Toda empresa,
 * existente ou nova, nasce nele; só `settings.redesign.ligado === false`
 * (o admin da plataforma desligou aquela empresa) volta ao visual antigo.
 */
export function redesignDaEmpresa(settings: unknown): boolean {
  if (!settings || typeof settings !== "object") return true;
  const redesign = (settings as { redesign?: unknown }).redesign;
  if (!redesign || typeof redesign !== "object") return true;
  return (redesign as { ligado?: unknown }).ligado !== false;
}

/**
 * Só a chave geral da instalação. Interna a este módulo e ao teste dele: fora
 * daqui toda tela usa `redesignNaRequisicao()` (cerca em
 * `tests/unit/redesign-uma-resposta-por-requisicao.test.ts`).
 */
export function redesignLigado(): boolean {
  try {
    return valorLiga(env.REDESIGN_HIPERBOLD);
  } catch {
    return false;
  }
}

/** A regra pura: só a grafia exata `ligado` liga. */
export function valorLiga(valor: unknown): boolean {
  return valor === "ligado";
}
