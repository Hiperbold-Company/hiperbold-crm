/**
 * MCP server endpoint (Spec 11 §2 + §5.4).
 *
 * Streamable HTTP transport via `WebStandardStreamableHTTPServerTransport`
 * (Next.js App Router recebe Web `Request`). Stateless: cada request abre
 * um transport+server fresh. Auth via Bearer (`api_tokens`).
 *
 * NUNCA logamos plaintext do bearer. Em erro retornamos JSON-RPC 2.0
 * envelope com `error.code` MCP (-32001/-32002/etc).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { createMcpServer } from "@/lib/mcp/server";
import { McpAuthError, validateBearerToken } from "@/lib/mcp/auth";
import { exigirMcpNoPlano } from "@/lib/mcp/plano-do-mcp";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { chaveDaRequisicao } from "@/lib/api/idempotency";
import { MAX_MEDIA_BASE64_CHARS } from "@/lib/messaging/media/upload-da-conversa";
import { z } from "zod";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Teto do corpo JSON-RPC que o transporte aceita (#5836).
 *
 * O SDK recusa com 413 qualquer corpo acima de 4 MiB por padrão — antes de
 * qualquer ferramenta rodar. Com `crm_upload_conversation_media`, o corpo
 * carrega o arquivo em base64: 10 MB de arquivo são ~13,3 MB de string, e o
 * padrão recusaria todo arquivo acima de ~3 MB com uma mensagem genérica. O
 * teto é o base64 do maior arquivo aceito mais 1 MiB para o envelope e para
 * base64 quebrado em linhas de 76 colunas (o `\r\n` escapado soma ~5%).
 * Só se chega aqui com bearer válido; a rota REST irmã já aceita 51 MB do
 * mesmo token.
 */
const TETO_DO_CORPO_JSON_RPC = MAX_MEDIA_BASE64_CHARS + 1024 * 1024;

function jsonRpcError(code: number, message: string, status: number, codigo?: string): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      // `data.code`: o nome próprio da recusa (ex.: `plano_sem_mcp`), para o
      // cliente distinguir "o plano não inclui" de "token inválido".
      error: { code, message, ...(codigo ? { data: { code: codigo } } : {}) },
      id: null,
    }),
    {
      status,
      headers: { "content-type": "application/json" },
    },
  );
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  let auth;
  try {
    // Empresa suspensa entra marcada: o servidor só deixa a privacidade
    // responder (LGPD nunca é bloqueada — decisão do dono, 30/09).
    auth = await validateBearerToken(req.headers.get("authorization"), { permiteOrgSuspensa: true });
    // Plano (D-227): sem MCP no plano, ou leitura do plano falhando, recusa
    // aqui; com MCP, o teto por minuto do plano viaja no `auth` até
    // `verificarTetoMcp`. Depois do token: a organização vem da linha dele.
    const tetoDoPlano = await exigirMcpNoPlano(createAdminClient(), auth.organizationId);
    if (tetoDoPlano !== null) auth = { ...auth, mcpReqMinDoPlano: tetoDoPlano };
  } catch (err) {
    if (err instanceof McpAuthError) {
      return jsonRpcError(err.mcpCode, err.message, err.httpStatus, err.codigo);
    }
    const msg = err instanceof Error ? err.message : "auth_failed";
    return jsonRpcError(-32603, msg, 500);
  }

  const idempotencyKey = chaveDaRequisicao(req);
  if (idempotencyKey !== null && !z.string().uuid().safeParse(idempotencyKey).success) {
    return jsonRpcError(-32602, "Idempotency-Key deve ser UUID", 400);
  }

  const transport = new WebStandardStreamableHTTPServerTransport({ maxRequestBodySize: TETO_DO_CORPO_JSON_RPC });
  const admin = createAdminClient();
  const server = createMcpServer(
    auth,
    requestId,
    await modulosLigados(admin),
    await capacidadesDaOrganizacao(admin, auth.organizationId),
    idempotencyKey ?? undefined,
  );

  try {
    await server.connect(transport);
    const response = await transport.handleRequest(req as unknown as Request);
    response.headers.set("X-Request-Id", requestId);
    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "transport_error";
    return jsonRpcError(-32603, msg, 500);
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function DELETE(req: NextRequest): Promise<Response> {
  return handle(req);
}
