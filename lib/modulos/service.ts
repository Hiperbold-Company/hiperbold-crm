import "server-only";

import { z } from "zod";

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import { SQL_ERRORS } from "@/lib/extensions/erros-do-banco";
import { ExtensionServiceError } from "@/lib/extensions/http";

import { CATALOGO_DE_MODULOS, moduloDoCatalogo } from "./catalogo";

const operationRowSchema = z.object({
  id: z.string().uuid(),
  kind: z.string(),
  status: z.string(),
  actor_id: z.string().uuid().nullable(),
  name: z.string().nullable(),
  result: z.unknown(),
  created_at: z.string(),
  updated_at: z.string(),
});

const appliedSchema = z.object({ applied_now: z.boolean() });

/** Os estados de `modulos_instalados.estado` (CHECK da migration 1016). `desligado` é a escolha de
 * quem administra a instalação: telas e rotas somem, as tabelas e as linhas ficam. */
export const ESTADOS_DO_MODULO = ["ativo", "suspenso", "desligado"] as const;
export type EstadoDoModulo = (typeof ESTADOS_DO_MODULO)[number];

export interface ModuloInstaladoView {
  modulo: string;
  estado: EstadoDoModulo;
  instalado_em: string;
  reaplicado_em: string | null;
  motivo_suspensao: string | null;
}

export interface ModuloInstalarResultado {
  operationId: string;
  appliedNow: boolean;
}

/** Mesmo mapeamento de código de erro do banco → mensagem pública que as extensões usam: os dois
 * mecanismos passam pelo mesmo livro de recibos (`extension_operations`) e pelas mesmas funções
 * `fn_extensions_*` por baixo, então os códigos `extension_*` são os que `fn_modulo_instalar`
 * também levanta. */
function dbFailure(error: { code?: string; message?: string } | null): void {
  if (!error) return;
  // PT428 é o errcode próprio de "religar pede atualização antes" (migration 1016).
  const known =
    (error.code === "P0001" || error.code === "PT428") && error.message ? SQL_ERRORS[error.message] : undefined;
  if (known && error.message) {
    throw new ExtensionServiceError(error.message, known.message, known.status);
  }
  // Prazo do banco estourado (57014 statement_timeout, 55P03 lock_timeout): o Postgres cancelou o
  // comando e a transação inteira foi desfeita. Aqui o resultado É conhecido — nada mudou —, e dizer
  // "não foi possível confirmar" mandava a pessoa ao histórico atrás de algo que não aconteceu.
  if (error.code === "57014" || error.code === "55P03") {
    logger.warn("[modulos] prazo do banco estourado; operação desfeita", { db_code: error.code });
    throw new ExtensionServiceError(
      "upstream_unavailable",
      "O banco estava ocupado e a operação foi desfeita: nada mudou. Tente de novo em instantes.",
      503,
    );
  }
  logger.warn("[modulos] falha do banco sem código conhecido", {
    db_code: error.code ?? null,
    detail: (error.message ?? "").slice(0, 200),
  });
  throw new ExtensionServiceError(
    "upstream_unavailable",
    "Não foi possível confirmar o resultado. Consulte o histórico antes de repetir o pedido.",
    503,
  );
}

/** O catálogo (vitrine) cruzado com o que já está instalado nesta instância. */
export async function listarModulos(): Promise<{
  disponiveis: typeof CATALOGO_DE_MODULOS;
  instalados: ModuloInstaladoView[];
}> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("modulos_instalados")
    .select("modulo, estado, instalado_em, reaplicado_em, motivo_suspensao")
    .order("modulo", { ascending: true });
  dbFailure(error);
  return { disponiveis: CATALOGO_DE_MODULOS, instalados: (data ?? []) as ModuloInstaladoView[] };
}

/**
 * Instala um módulo NA INSTÂNCIA (ADR-0002, D3) — nunca numa organização. Idempotente pela
 * chave de operação: repetir com a mesma chave devolve o mesmo recibo sem reexecutar.
 */
export async function instalarModulo(
  actorId: string,
  operationId: string,
  modulo: string,
): Promise<ModuloInstalarResultado> {
  if (!moduloDoCatalogo(modulo)) {
    throw new ExtensionServiceError(
      "extension_module_unknown",
      SQL_ERRORS.extension_module_unknown!.message,
      SQL_ERRORS.extension_module_unknown!.status,
    );
  }

  const admin = createAdminClient();
  const resultado = await admin.rpc("fn_modulo_instalar", {
    p_actor: actorId,
    p_operation: operationId,
    p_modulo: modulo,
  });
  dbFailure(resultado.error);

  const receipt = operationRowSchema.parse(resultado.data);
  const applied = appliedSchema.parse(resultado.data).applied_now;

  if (applied) {
    await audit({
      action: "modulo.instalado",
      actorUserId: actorId,
      actingAsPlatformAdmin: true,
      resourceType: "modulos_instalados",
      resourceId: receipt.id,
      metadata: { modulo, operation_id: receipt.id },
    });
  }

  return { operationId: receipt.id, appliedNow: applied };
}

export interface ModuloEstadoResultado {
  operationId: string;
  appliedNow: boolean;
}

/**
 * Desliga (`ligar = false`) ou religa (`ligar = true`) um módulo de tabela NA INSTÂNCIA.
 *
 * Tirar é LÓGICO (doutrina de extensões): `fn_modulo_definir_estado` só troca
 * `modulos_instalados.estado` entre `ativo` e `desligado` — não roda a provisionadora, não apaga
 * tabela nem linha. Desligado, `moduloLigado` devolve `false` e as telas, rotas, a navegação e as
 * tools MCP do módulo somem; religado, voltam com os mesmos dados.
 *
 * `estadoVisto` é o estado que a tela mostrou: a troca só vale sobre ele (concorrência otimista),
 * e a chave de operação faz o pedido repetido devolver o mesmo recibo sem reexecutar.
 */
export async function definirEstadoDoModulo(
  actorId: string,
  operationId: string,
  modulo: string,
  ligar: boolean,
  estadoVisto: EstadoDoModulo,
): Promise<ModuloEstadoResultado> {
  if (!moduloDoCatalogo(modulo)) {
    throw new ExtensionServiceError(
      "extension_module_unknown",
      SQL_ERRORS.extension_module_unknown!.message,
      SQL_ERRORS.extension_module_unknown!.status,
    );
  }

  const admin = createAdminClient();
  const resultado = await admin.rpc("fn_modulo_definir_estado", {
    p_actor: actorId,
    p_operation: operationId,
    p_modulo: modulo,
    p_ligar: ligar,
    p_estado_visto: estadoVisto,
  });
  dbFailure(resultado.error);

  const receipt = operationRowSchema.parse(resultado.data);
  const applied = appliedSchema.parse(resultado.data).applied_now;

  if (applied) {
    await audit({
      action: ligar ? "modulo.religado" : "modulo.desligado",
      actorUserId: actorId,
      actingAsPlatformAdmin: true,
      resourceType: "modulos_instalados",
      resourceId: receipt.id,
      metadata: { modulo, operation_id: receipt.id, estado_anterior: estadoVisto },
    });
  }

  return { operationId: receipt.id, appliedNow: applied };
}
