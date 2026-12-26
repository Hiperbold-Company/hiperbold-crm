/**
 * O ERRO DE STATUS 500 OU MAIOR que uma ferramenta captura e responde sem lançar.
 *
 * Sem isto a falha some: a resposta só diz "não consegui agora", e a mensagem do
 * erro não aparece em lugar nenhum. Aqui ela vai ao log do servidor, com o nome
 * da ferramenta e o `request_id`.
 *
 * Devolve o que somar ao FIM da `mensagem`: a integração externa recebe o
 * `request_id` para informar a quem administra a instalação. Para o agente de IA
 * volta vazio, porque o modelo fala com o CLIENTE e repetiria o código para ele. Abaixo de 500 nada é registrado nem acrescentado.
 */
import type { ApiError } from "@/lib/api/types";
import { logger } from "@/lib/logger";

import type { McpContext } from "./types";

export function caudaDaFalhaInterna(
  ctx: Pick<McpContext, "organizationId" | "requestId" | "actor" | "contatoDoTurno">,
  ferramenta: string,
  erro: ApiError,
): string {
  if (erro.status < 500) return "";
  logger.error("[mcp] a ferramenta não concluiu", {
    onde: ferramenta,
    organization_id: ctx.organizationId,
    request_id: ctx.requestId,
    code: erro.code,
    error: erro.message.slice(0, 500),
  });
  if (ctx.actor.type === "ai_agent" || ctx.contatoDoTurno) return "";
  return (
    ` Para investigar, informe o request_id ` +
    `${ctx.requestId} a quem administra a instalação (o detalhe fica no log do servidor).`
  );
}
