/**
 * Resolução de identidade para rotas que atendem NAVEGADOR e SERVIDOR.
 *
 * Dois modos, uma fonte de verdade cada:
 *
 *  a) Sessão de navegador (cookie) → `requireRole(...)`, o MESMO gate do resto
 *     de `/api/v1/*` (rank efetivo do banco + MFA de sessão).
 *  b) `Authorization: Bearer dsk_…` → `validateBearerToken()` (`lib/mcp/auth.ts`),
 *     o autenticador de `api_tokens` que o MCP server já usa. `organization_id`
 *     vem da LINHA DO TOKEN no banco, nunca de query ou body do cliente, então
 *     não existe caminho para um Bearer de uma org escrever noutra.
 *
 * Erro de token (ausente, inválido, revogado, expirado) fecha em 401; token
 * válido de organização cujo plano não inclui a API fecha em 402
 * `plano_sem_api` (D-227, `lib/api/plano-da-api.ts`); token válido sem o
 * scope exigido, ou com role abaixo do mínimo, fecha em 403.
 * Nenhum dos dois ramos loga o header nem o plaintext do token.
 *
 * ⚠️ NÃO BASTA chamar isto na rota: o `proxy.ts` global roda ANTES de qualquer
 * route handler e só reconhece cookie de sessão. Sem uma entrada em
 * `lib/auth/public-paths.ts` para o caminho, todo Bearer recebe 401 do proxy
 * antes de chegar ao handler. "Público" ali quer dizer "o proxy não decide",
 * nunca "sem autenticação".
 *
 * Este módulo nasceu de `app/api/v1/contacts/route.ts`, que implementou o
 * padrão inline primeiro. A lógica é a mesma; o que muda por rota é o scope e
 * o rank mínimo, que viram parâmetro em vez de cópia.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { type NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import type { Actor } from "@/lib/api/handlers/types";
import { recusaDoPlanoSemApi } from "@/lib/api/plano-da-api";
import { recusaDeRecursoPessoal } from "@/lib/api/recurso-pessoal";
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { ROLE_RANK, type Role } from "@/lib/auth/types";
import type { Idioma } from "@/lib/i18n/idiomas";
import {
  McpAuthError,
  ensureRole,
  ensureScope,
  extractBearer,
  validateBearerToken,
} from "@/lib/mcp/auth";
import { exigirVisibilidadeDoToken } from "@/lib/mcp/visibilidade-do-token";
import { pisoDaPermissao, type ChaveDePermissao } from "@/lib/permissoes/catalogo";
import { exigirPermissao } from "@/lib/permissoes/servidor";
import { JANELA_SEGUNDOS, TETO_DE_ESCRITA, TETO_POR_ORGANIZACAO } from "@/lib/mcp/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type AuthDual =
  | {
      ok: true;
      organizationId: string;
      actor: Actor;
      supabase: SupabaseClient;
      idioma?: Idioma;
      /** Por onde a identidade entrou. Útil para audit e para decidir texto de erro. */
      via: "session" | "token";
      /**
       * Escopos do Bearer (`api_tokens.scopes`), só no modo token (#1613).
       *
       * É onde mora o gate de um escopo EXTRA da rota — `messages:on_behalf`,
       * por exemplo. A sessão de navegador não tem escopos e este campo fica
       * `undefined`, então um campo condicionado a escopo é recusado para quem
       * entra pela tela: o caminho que não pode existir é a tela gravar "em
       * nome de" sem que ninguém tenha concedido nada.
       */
      scopes?: string[];
      /** Id da linha do token (`api_tokens.id`) — o `actor_api_token_id` do audit. */
      apiTokenId?: string;
      /**
       * Quem criou o token (`api_tokens.created_by`), só no modo token. Serve às
       * colunas com FK para `auth.users` que uma rota de administração grava
       * (`invited_by`, `revoked_by`); NÃO é identidade de quem chama — o ator é
       * o token e o audit leva `actor_api_token_id`.
       */
      donoDoToken?: string;
    }
  | { ok: false; response: Response };

export interface AuthDualOptions {
  /** Correlaciona a resposta com o audit log. */
  requestId: string;
  /** `resource_type` gravado no audit `authz.denied` (ex.: "messages"). */
  resource: string;
  /** Rank mínimo exigido nos DOIS modos (salvo `tokenRole`). */
  role: Role;
  /**
   * Scope exigido do token. Rotas de escrita usam `mcp:write`. Uma LISTA quer dizer "qualquer um destes":
   * a configuração da IA aceita o escopo próprio do upstream (`config:*`) e o `mcp:*` que os tokens da
   * Hiperbold já emitidos carregam (decisão do merge de 04/11/2026).
   */
  scope: string | readonly string[];
  /**
   * Rank mínimo do TOKEN, quando a tool MCP da mesma escrita exige mais que a
   * sessão. Sem isto a rota REST vira atalho: o token que leva 403 pela tool
   * passa pela rota, porque as duas chamam o mesmo handler.
   */
  tokenRole?: Role;
  /**
   * A rota lê ou escreve dado com DONO por atendente (negócio, conversa,
   * mensagem). No caminho do token, com a empresa em visibilidade `own`, a chave
   * de papel abaixo de gerente é recusada (D-148): o cliente admin do token não
   * passa pela RLS que aplicaria o "só os meus". Ver `lib/mcp/visibilidade-do-token.ts`.
   */
  comDono?: boolean;
  /**
   * Capacidade de PERMISSÕES POR PERFIL (`lib/permissoes/catalogo.ts`) que a
   * rota exige. Vale SÓ no caminho de sessão: ali `exigirPermissao` toma o
   * lugar de `requireRole` (mesmo piso, mais a escolha da organização). O
   * caminho do token segue como era — o token tem o próprio teto
   * (`role:<papel>` + escopo) e não é uma pessoa com perfil na organização.
   */
  permissao?: ChaveDePermissao;
  /**
   * Teto de LEITURA por chave (`tetoDeLeituraDoToken`). Padrão: ligado quando o
   * método é `GET` ou `HEAD`, só no caminho do token — rota nova que aceita
   * chave em leitura já nasce contada. Passe `false` só quando a MESMA
   * requisição já é contada por outro teto (o `autorizarAdministracao`, que
   * conta depois de recusar o token de agente; o GET do avatar, que conta no
   * teto de escrita), senão ela gasta a cota duas vezes. A dispensa é cobrada
   * por `tests/unit/rotas-bearer-aplicam-teto-de-leitura.test.ts`.
   */
  tetoDeLeitura?: boolean;
}

/**
 * Aceita sessão OU token de servidor, devolvendo sempre a mesma forma para o
 * handler. O chamador não precisa saber por onde a identidade entrou.
 */
export async function resolveAuthDual(
  req: NextRequest,
  { requestId, resource, role, scope, tokenRole, comDono, permissao, tetoDeLeitura }: AuthDualOptions,
): Promise<AuthDual> {
  // `role` é o piso do TOKEN e era o da sessão; com `permissao`, o da sessão
  // passa a ser o piso da chave. Uma rota que declarasse `role` ACIMA desse piso
  // rebaixaria a sessão sem ninguém perceber — em dev e teste isso explode na
  // primeira chamada; em produção o portão segue (nunca 500 por configuração).
  if (permissao && process.env.NODE_ENV !== "production" && ROLE_RANK[role] > ROLE_RANK[pisoDaPermissao(permissao)]) {
    throw new Error(
      `[auth-dual] role "${role}" acima do piso de "${permissao}" (${pisoDaPermissao(permissao)}): a sessão seria rebaixada.`,
    );
  }
  const authHeader = req.headers.get("authorization");

  if (extractBearer(authHeader)) {
    let auth;
    try {
      auth = await validateBearerToken(authHeader);
    } catch (err) {
      if (err instanceof McpAuthError) {
        return {
          ok: false,
          response: fail(
            err.codigo ?? (err.httpStatus === 401 ? "unauthenticated" : "forbidden"),
            err.message,
            err.httpStatus,
            { requestId },
          ),
        };
      }
      throw err;
    }

    try {
      const aceitos = typeof scope === "string" ? [scope] : scope;
      const atendido = aceitos.find((s) => auth.scopes.includes(s));
      ensureScope(auth.scopes, atendido ?? aceitos[0] ?? "");
      ensureRole(auth.role, tokenRole ?? role);
    } catch (err) {
      if (err instanceof McpAuthError) {
        return {
          ok: false,
          response: fail("forbidden_role", err.message, err.httpStatus, { requestId }),
        };
      }
      throw err;
    }

    // Plano sem API (D-227): só aqui, no ramo REST do bearer — o `/api/mcp`
    // não passa por este helper e tem a trava própria. Depois de escopo e
    // papel: a recusa que não precisa de banco sai antes da que precisa.
    const semApi = await recusaDoPlanoSemApi(auth.organizationId, requestId);
    if (semApi) return { ok: false, response: semApi };

    const supabaseDoToken = createAdminClient();
    if (comDono) {
      try {
        await exigirVisibilidadeDoToken(supabaseDoToken, auth.organizationId, auth.role);
      } catch (err) {
        if (err instanceof McpAuthError) {
          return {
            ok: false,
            response: fail("forbidden_role", err.message, err.httpStatus, { requestId }),
          };
        }
        throw err;
      }
    }

    // Por último: o 401/402/403 da AUTENTICAÇÃO não gasta cota, e só o token que
    // passaria lê. (Recusa da própria rota, depois daqui, gasta a cota da empresa dona da chave.)
    const contaLeitura = tetoDeLeitura ?? (req.method === "GET" || req.method === "HEAD");
    if (contaLeitura) {
      const teto = await tetoDeLeituraDoToken(
        { apiTokenId: auth.apiTokenId, organizationId: auth.organizationId },
        requestId,
      );
      if (teto) return { ok: false, response: teto };
    }

    // Contato pessoal está fora da operação: o token não o lê nem o altera pelo endereço.
    const recusaDoPessoal = await recusaDeRecursoPessoal(supabaseDoToken, {
      caminho: req.nextUrl.pathname,
      organizationId: auth.organizationId,
      requestId,
    });
    if (recusaDoPessoal) return { ok: false, response: recusaDoPessoal };

    // organization_id vem do TOKEN (fonte confiável), nunca do cliente.
    return {
      ok: true,
      organizationId: auth.organizationId,
      actor: auth.actor,
      // Leitura sem contato pessoal; a escrita segue com o cliente comum, que precisa enxergar a ficha pessoal
      // para não criar outra igual.
      supabase: req.method === "GET" || req.method === "HEAD" ? createAdminClient({ semPessoal: true }) : supabaseDoToken,
      via: "token",
      scopes: auth.scopes,
      apiTokenId: auth.apiTokenId,
      donoDoToken: auth.createdBy,
    };
  }

  const authz = permissao
    ? await exigirPermissao(permissao, { requestId, resource })
    : await requireRole(role, { requestId, resource });
  if (!authz.ok) return { ok: false, response: authz.response };
  return {
    ok: true,
    organizationId: authz.org.orgId,
    // O papel viaja no ator: o handler decide o que exige gerente (D-148).
    actor: { type: "user", id: authz.user.id, role: authz.org.role },
    supabase: await createClient(),
    idioma: authz.user.idioma,
    via: "session",
  };
}

/**
 * Teto de escrita POR TOKEN e agregado POR ORGANIZAÇÃO — os mesmos números de
 * `/api/v1/messages` e do MCP (`lib/mcp/rate-limit.ts`, #1491).
 *
 * Toda rota que aceita Bearer está em `PUBLIC_PATHS`, e isso quer dizer que não
 * há estrangulamento a montante: o que não for contado na rota não é contado em
 * lugar nenhum. Pela sessão não há teto — quem digita é uma pessoa — e por isso
 * a sessão devolve `null` sem tocar no contador.
 *
 * `recurso` separa os baldes por rota (`leads:tok:…`, `agenda:tok:…`): uma
 * integração em laço numa rota não come a cota da outra.
 */
export async function tetoDeEscritaDoToken(
  authz: Extract<AuthDual, { ok: true }>,
  recurso: string,
  requestId: string,
): Promise<Response | null> {
  if (authz.via !== "token") return null;
  const { actor, organizationId } = authz;
  const tokenId = actor.type === "ai_agent" ? (actor.api_token_id ?? actor.id) : actor.id;

  // Sequencial de propósito: `checkRateLimit` INCREMENTA ao consultar, e a
  // chamada já recusada pelo teto do token não deve gastar a cota da org.
  const teto = await checkRateLimit(`${recurso}:tok:${tokenId}`, TETO_DE_ESCRITA, JANELA_SEGUNDOS);
  if (!teto.allowed) {
    return fail("rate_limited", "Too many requests.", 429, {
      requestId,
      headers: { "Retry-After": String(JANELA_SEGUNDOS) },
    });
  }
  const tetoOrg = await checkRateLimit(
    `${recurso}:org:${organizationId}`,
    TETO_POR_ORGANIZACAO,
    JANELA_SEGUNDOS,
  );
  if (!tetoOrg.allowed) {
    return fail("rate_limited", "Too many requests for organization.", 429, {
      requestId,
      headers: { "Retry-After": String(JANELA_SEGUNDOS) },
    });
  }
  return null;
}

/**
 * Teto de LEITURA por chave da API REST — maior que o do MCP, para proteger o
 * servidor sem travar a integração que lê contatos em volume (n8n e afins).
 * Decisão do dono do produto em 02/12/2026. Não dependem de `mcp_req_min`: o
 * plano limita o MCP, não a leitura REST (o plano sem API já é recusado antes).
 */
export const TETO_DE_LEITURA_POR_CHAVE = 300;
export const TETO_DE_LEITURA_POR_EMPRESA = 1500;
/** Baldes próprios: a leitura REST não divide cota com o `/api/mcp` (`mcp:tok:`, `mcp:org:`). */
export const BALDE_DE_LEITURA_POR_CHAVE = "api:leitura:tok:";
export const BALDE_DE_LEITURA_POR_EMPRESA = "api:leitura:org:";
/**
 * Leitura CARA (varre a empresa inteira ou chama outro serviço por linha): teto
 * próprio e menor, somado ao geral. O banco e o serviço de autenticação são
 * divididos entre todas as empresas da instalação.
 */
export const TETO_DE_LEITURA_CARA_POR_CHAVE = 60;
export const TETO_DE_LEITURA_CARA_POR_EMPRESA = 600;
export const BALDE_DE_LEITURA_CARA_POR_CHAVE = "api:leitura:cara:tok:";
export const BALDE_DE_LEITURA_CARA_POR_EMPRESA = "api:leitura:cara:org:";

/**
 * Teto de LEITURA por chave: mesmo motor do `/api/mcp` (`checkRateLimit`), em
 * baldes próprios (`api:leitura:tok:`, `api:leitura:org:`) — ler pela API não
 * gasta a cota do MCP, nem o contrário. Por chave (300/min) e por empresa
 * (1500/min, que fecha o contorno de emitir mais chaves).
 *
 * Só para o caminho do TOKEN — quem chama já sabe que é token; a sessão por
 * cookie nunca conta. Recusa: `429` com `Retry-After` e `X-RateLimit-*`.
 *
 * Quem chama: `resolveAuthDual` (GET/HEAD por padrão), `autorizarAdministracao`
 * (leitura) e o GET inline de `app/api/v1/contacts/route.ts`.
 */
export async function tetoDeLeituraDoToken(
  chave: { apiTokenId: string; organizationId: string },
  requestId: string,
  opcoes: { cara?: boolean } = {},
): Promise<Response | null> {
  if (opcoes.cara) {
    const caraPorChave = await checkRateLimit(
      `${BALDE_DE_LEITURA_CARA_POR_CHAVE}${chave.apiTokenId}`,
      TETO_DE_LEITURA_CARA_POR_CHAVE,
      JANELA_SEGUNDOS,
    );
    if (!caraPorChave.allowed) {
      return recusaDeLeitura("Too many requests.", TETO_DE_LEITURA_CARA_POR_CHAVE, caraPorChave.count, requestId);
    }
    const caraPorEmpresa = await checkRateLimit(
      `${BALDE_DE_LEITURA_CARA_POR_EMPRESA}${chave.organizationId}`,
      TETO_DE_LEITURA_CARA_POR_EMPRESA,
      JANELA_SEGUNDOS,
    );
    if (!caraPorEmpresa.allowed) {
      return recusaDeLeitura(
        "Too many requests for organization.",
        TETO_DE_LEITURA_CARA_POR_EMPRESA,
        caraPorEmpresa.count,
        requestId,
      );
    }
  }
  // Sequencial de propósito: `checkRateLimit` INCREMENTA ao consultar, e a
  // chamada já recusada pelo teto da chave não deve gastar a cota da empresa.
  const porChave = await checkRateLimit(
    `${BALDE_DE_LEITURA_POR_CHAVE}${chave.apiTokenId}`,
    TETO_DE_LEITURA_POR_CHAVE,
    JANELA_SEGUNDOS,
  );
  if (!porChave.allowed) return recusaDeLeitura("Too many requests.", TETO_DE_LEITURA_POR_CHAVE, porChave.count, requestId);

  const porEmpresa = await checkRateLimit(
    `${BALDE_DE_LEITURA_POR_EMPRESA}${chave.organizationId}`,
    TETO_DE_LEITURA_POR_EMPRESA,
    JANELA_SEGUNDOS,
  );
  if (!porEmpresa.allowed) {
    return recusaDeLeitura("Too many requests for organization.", TETO_DE_LEITURA_POR_EMPRESA, porEmpresa.count, requestId);
  }
  return null;
}

function recusaDeLeitura(mensagem: string, limite: number, contagem: number | undefined, requestId: string): Response {
  return fail("rate_limited", mensagem, 429, {
    requestId,
    headers: {
      "Retry-After": String(JANELA_SEGUNDOS),
      "X-RateLimit-Limit": String(limite),
      "X-RateLimit-Remaining": String(Math.max(0, limite - (contagem ?? limite))),
    },
  });
}
