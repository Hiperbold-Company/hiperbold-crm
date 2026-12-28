/**
 * A IMPRESSÃO DO CONTEÚDO DE UMA VERSÃO: o que "publica-se o que foi visto"
 * compara.
 *
 * `ai_agent_versions` não tem `updated_at`: um rascunho regravado no lugar (outra
 * aba, outra pessoa, um aplicativo conectado) não deixa marca. A impressão é
 * calculada no SERVIDOR sobre a linha que a tela mostra, viaja com o clique e é
 * recalculada sobre a linha de agora em `publishAgentVersion`.
 *
 * Só usar no servidor (`node:crypto`).
 */
import { createHash } from "node:crypto";

import { CAMPOS_DA_VERSAO, type ConteudoDaVersao } from "./campos-da-versao";
import { textoEstavel } from "./mesmo-rascunho";

export function impressaoDaVersao(linha: ConteudoDaVersao): string {
  // `textoEstavel`: ordem das chaves do `jsonb` e "nulo × ausente" não contam.
  const conteudo = Object.fromEntries(CAMPOS_DA_VERSAO.map((campo) => [campo, linha[campo]]));
  return createHash("sha256").update(textoEstavel(conteudo)).digest("hex");
}
