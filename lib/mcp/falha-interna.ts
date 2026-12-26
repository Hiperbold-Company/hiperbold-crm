/**
 * O ERRO DE STATUS 500 OU MAIOR que uma ferramenta captura e responde sem lançar.
 *
 * Sem isto a falha some: a resposta só diz "não consegui agora", e a mensagem do
 * erro não aparece em lugar nenhum. Aqui ela vai ao log do servidor, com o nome
 * da ferramenta e o `request_id`.
 *
 * Devolve o que somar ao FIM da `mensagem`: a integração externa recebe o
 * `request_id` para informar a quem administra a instalação. Para o agente de IA
 * volta vazio, porque o modelo fala com o CLIENTE e repetiria o código para ele.
 * Abaixo de 500 nada é registrado nem acrescentado.
 */
import { ApiError } from "@/lib/api/types";
import { logger } from "@/lib/logger";

import type { McpContext } from "./types";

export function caudaDaFalhaInterna(
  ctx: Pick<McpContext, "organizationId" | "requestId" | "actor" | "contatoDoTurno">,
  ferramenta: string,
  erro: ApiError,
): string {
  if (erro.status < 500) return "";
  registrar(ctx, ferramenta, erro.message, erro.code);
  if (ctx.actor.type === "ai_agent" || ctx.contatoDoTurno) return "";
  return (
    ` Para investigar, informe o request_id ${ctx.requestId} a quem administra a instalação ` +
    `(o detalhe fica no log do servidor).`
  );
}

function registrar(
  ctx: Pick<McpContext, "organizationId" | "requestId">,
  ferramenta: string,
  detalhe: string,
  code?: string,
): void {
  logger.error("[mcp] a ferramenta não concluiu", {
    onde: ferramenta,
    organization_id: ctx.organizationId,
    request_id: ctx.requestId,
    ...(code ? { code } : {}),
    error: detalhe.slice(0, 500),
  });
}

/**
 * A leitura ou gravação que o BANCO recusou, lançada por uma ferramenta. A
 * mensagem continua sendo a técnica (vai ao audit e ao log); a classe é o que
 * diz que ela não é recusa de negócio e não pode chegar ao modelo.
 */
export class FalhaInternaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FalhaInternaError";
  }
}

/** O texto que o Postgres, o PostgREST e a rede escrevem; nenhuma recusa nossa fala assim. */
const TEXTO_DO_BANCO =
  /duplicate key value|violates [\w -]+ (constraint|policy)|(relation|column|function|schema) .+ does not exist|schema cache|permission denied for|invalid input syntax|syntax error at or near|canceling statement|deadlock detected|JWT (expired|invalid)|fetch failed|ECONN(REFUSED|RESET)|connection (terminated|timeout)|^[a-z0-9_]+_failed: /i;

/**
 * O que o modelo lê quando a ferramenta quebrou por dentro, ou `null` quando o
 * erro é uma recusa de negócio: essa ensina o modelo e segue como está.
 *
 * `throw new Error(...)` serve às duas coisas neste repositório, então o erro
 * comum só é interno quando se identifica: pela classe, ou pelo texto do banco.
 */
export function falhaInternaParaOModelo(
  ctx: Pick<McpContext, "organizationId" | "requestId">,
  ferramenta: string,
  erro: unknown,
): string | null {
  const interna =
    erro instanceof ApiError
      ? erro.status >= 500 && (erro.code === "internal_error" || TEXTO_DO_BANCO.test(erro.message))
      : erro instanceof FalhaInternaError ||
        erro instanceof TypeError ||
        erro instanceof RangeError ||
        (erro instanceof Error && TEXTO_DO_BANCO.test(erro.message));
  if (!interna) return null;
  registrar(ctx, ferramenta, (erro as Error).message, erro instanceof ApiError ? erro.code : undefined);
  return (
    "o sistema falhou por dentro e esta ação não foi confirmada. Não diga que deu certo e não repita a " +
    "tentativa: siga sem esse dado ou avise que alguém da equipe vai conferir."
  );
}
