import "server-only";

/**
 * Acesso antecipado às funções ocultas, POR EMPRESA. Só no servidor: a lista tem
 * ids de empresas, e `lib/hiperbold/funcoes-ocultas.ts` é importado por componentes
 * "use client" — morando lá, os ids iam no pacote do navegador. Quem decide chama
 * `funcaoVisivel` no servidor (página ou rota) e passa só o booleano à tela.
 * Cerca: `tests/unit/acesso-antecipado-so-no-servidor.test.ts`.
 */
import { funcaoOculta, type FuncaoId } from "@/lib/hiperbold/funcoes-ocultas";

const ACESSO_ANTECIPADO: Partial<Record<FuncaoId, readonly string[]>> = {
  // 03/11/2026 · análise do app na Meta: o revisor precisa ver Conexões ›
  // Redes sociais (hiperbold/analise-do-app-meta.md). Hiperbold Company e o
  // tenant "Meta Developers" (conta do revisor, criado em 04/11/2026). Sai
  // quando a função for liberada.
  "conexao-redes-sociais": [
    "d500642e-ccde-46e6-90bd-94868f35c11a",
    "06718d56-c02b-40d9-bbdc-1811aad652a2",
  ],
  // Chamada de voz pelo WhatsApp (opt-in em Segurança e pareamento por QR em
  // Conexões). Vazia: nenhuma empresa vê. Para testar numa empresa, ponha o id
  // dela aqui. As rotas de voz seguem exigindo papel e o opt-in da empresa.
  "voz-whatsapp": [],
};

/** A organização vê a função oculta antes dos outros. */
export function acessoAntecipado(id: FuncaoId, organizationId: string | null | undefined): boolean {
  return Boolean(organizationId && ACESSO_ANTECIPADO[id]?.includes(organizationId));
}

/**
 * A organização vê o bloco desta função: liberada para todos ou em acesso antecipado.
 * Só para blocos dentro de telas visíveis; rota oculta segue redirecionada no `next.config.ts`.
 * Chamada no SERVIDOR, que passa o resultado à tela.
 */
export function funcaoVisivel(id: FuncaoId, organizationId: string | null | undefined): boolean {
  return !funcaoOculta(id) || acessoAntecipado(id, organizationId);
}
