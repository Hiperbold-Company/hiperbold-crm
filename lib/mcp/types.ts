import type { MeetingBookingContext } from "@/lib/agenda/meet-delivery";
/**
 * Tipos compartilhados do MCP server interno (Spec 11).
 *
 * Cada tool MCP é uma `McpToolDefinition` que declara name + description +
 * inputSchema (Zod) + handler. Handlers recebem `McpContext` resolvido pelo
 * server core (org, role, actor, supabase admin client).
 */
import type { z } from "zod";

import type { Actor } from "@/lib/api/handlers/types";
import type { Role } from "@/lib/auth/types";
import type { MemoriaDoEscopoExterno } from "@/lib/external-db/escopo-do-contato";
import type { createAdminClient } from "@/lib/supabase/admin";

export interface McpContext {
  /** Somente o runtime in-process fornece o job original, nunca o cliente MCP. */
  meetingBooking?: MeetingBookingContext;
  /** Chave `Idempotency-Key` da requisição MCP externa, quando enviada. */
  idempotencyKey?: string;
  /** Job estável do runtime in-process; nunca vem dos argumentos da tool. */
  sourceJobId?: string;
  /**
   * O CONTATO que este turno atende — contexto de CONFIANÇA do handler.
   *
   * Mesmo status de `sourceJobId`: nasce do lado de quem monta o turno e NUNCA
   * vem dos argumentos da tool — o modelo não escreve este campo nem tem como
   * alcançá-lo. `lib/ai/runtime/tools.ts` o injeta na chamada do handler, que é
   * o único ponto que tem `input.contatoDoTurno`, para valer para todo chamador
   * de `pickToolsFromMcp`.
   *
   * Ausente nos ingressos de fora do turno (rota HTTP, MCP externo) — e a
   * ausência é o que mantém o comportamento deles intacto. O Operador NÃO está
   * entre eles: `operator-turn.ts` monta o turno com `contactId: job.contact_id`,
   * então ele também recebe o contato da conversa e também fica escopado. Uso hoje: o
   * escopo de LEITURA de contato de `lib/mcp/tools/contacts.ts` (#2158) e das
   * demais leituras do atendimento — `conversations.ts` (lista, conversa,
   * histórico) e `comercio.ts` (pedidos) (#2178). A conversa é com alguém, e a
   * ficha, a busca, a conversa, o histórico e os pedidos de outro cliente não
   * saem do turno.
   */
  contatoDoTurno?: string;
  /**
   * A CONVERSA que este turno atende, com o mesmo status de `contatoDoTurno`: só o runtime
   * injeta, junto dele, e nunca vem dos argumentos. Serve à escrita cujo alvo é a própria
   * conversa do turno e que não recebe id do modelo (`crm_close_conversation`): sem isto o
   * agente poderia apontar para outra conversa do mesmo cliente. Ausente = fora de um turno
   * de conversa (rota HTTP, MCP externo), e a ferramenta recusa.
   */
  conversaDoTurno?: string;
  /**
   * Os funis em que o AGENTE deste turno pode escrever
   * (`ai_agent_versions.pipeline_ids`), com o mesmo status de `contatoDoTurno`:
   * só o runtime injeta, junto dele, e nunca vem dos argumentos.
   *
   * Existe para a escrita cujo NEGÓCIO só se descobre dentro do handler
   * (`crm_set_custom_field`, que grava campo do negócio aberto do contato sem
   * receber `lead_id`): o escopo de funil da ponte não tem argumento para
   * julgar, então o handler julga com `podeOperarNoFunil`. Ausente ou vazio
   * vale NENHUM funil, a direção segura de `pipelineIds` na ponte.
   */
  funisDoTurno?: readonly string[];
  /**
   * As ferramentas que a ORGANIZAÇÃO desligou em IA › Ações (Leva 4, migration 1050), com o mesmo
   * status de `contatoDoTurno`: só o runtime injeta (o conjunto `desligadas` que a ponte já recebe),
   * nunca vem dos argumentos. Serve à ferramenta que reaproveita o handler de outra
   * (`crm_set_custom_field` grava o negócio por `crmUpdateLead.handler`): sem isto, desligar a de
   * fora não alcançaria o caminho de dentro. Ausente = nenhuma desligada.
   */
  ferramentasDesligadas?: ReadonlySet<string>;
  /**
   * As ferramentas de escrita que a organização marcou para PEDIR CONFIRMAÇÃO (Leva 4), injetadas
   * só pelo runtime, como `ferramentasDesligadas`. Serve à ferramenta que reaproveita o handler de
   * outra (`crm_set_custom_field` grava o negócio por `crmUpdateLead.handler`): marcar a de fora
   * sem este conjunto deixaria o caminho de dentro gravar sem pedir a ninguém. Ausente = nenhuma.
   */
  ferramentasComConfirmacao?: ReadonlySet<string>;
  /**
   * Os escopos do token da porta MCP EXTERNA (`api_tokens.scopes`, já validados
   * por `lib/mcp/auth.ts`). Só `createMcpServer` preenche; o turno do agente
   * (`pickToolsFromMcp`) nunca. Serve à escrita que pede uma permissão FINA além
   * de `mcp:write` (`crm_create_contact` exige `contacts:write`): ausente vale
   * "sem a permissão", a direção segura.
   */
  tokenScopes?: readonly string[];
  organizationId: string;
  role: Role;
  actor: Actor;
  apiTokenId: string;
  requestId: string;
  /**
   * Service-role admin client. Tools devem filtrar `organization_id` em toda query.
   *
   * A anotação é `ReturnType<typeof createAdminClient>`, e não o genérico
   * `SupabaseClient`, de propósito: é ela que prova a ORIGEM do cliente para a
   * cerca de tenant (`tests/unit/admin-client-exige-filtro-de-tenant.test.ts`).
   * Com o genérico, `ctx.supabase` era indistinguível do cliente de sessão e o
   * caminho de `lib/mcp/server.ts` ficava fora da varredura.
   */
  supabase: ReturnType<typeof createAdminClient>;
  /**
   * Só o runtime do agente, e só no turno de uma conversa: o cliente que o turno
   * atende e o que as consultas dele já provaram (D-146). Nunca vem dos
   * argumentos da tool, nem do cliente MCP externo.
   */
  escopoDoTurno?: {
    contatoId: string;
    /** Estado do escopo da leitura do banco externo (`lib/external-db/escopo-do-contato.ts`). */
    externo: MemoriaDoEscopoExterno;
  };
}

export type McpToolCategory = "read" | "write" | "handoff";

export interface McpToolDefinition<TInput extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  inputSchema: TInput;
  /**
   * Campos opcionais em que o uuid de aterro (zeros/efes) vindo de uma INTEGRAÇÃO é recusado
   * em vez de apagado pela higiene (`uuid-de-aterro.ts`): sem o filtro, a resposta seria a da
   * organização inteira. Só a porta externa lê; no turno do agente a higiene continua valendo.
   */
  recusaAterroDeFora?: readonly string[];
  category: McpToolCategory;
  /** Role mínima para invocar. Read default agent; Write default manager. */
  requiresRole: Role;
  /**
   * Scope obrigatório no `api_tokens.scopes` (ex: `mcp:read`, `mcp:write`).
   * Ausência → -32002 forbidden.
   */
  requiresScope: "mcp:read" | "mcp:write";
  /**
   * Atende token de empresa SUSPENSA (`McpAuthResult.orgSuspensa`). Só a
   * privacidade (LGPD nunca é bloqueada — decisão do dono, 30/09); a cerca
   * `tests/unit/org-suspensa-so-nas-rotas-permitidas.test.ts` vigia onde aparece.
   */
  permiteOrgSuspensa?: true;
  /**
   * Limpa os args ANTES da auditoria (os dois ingressos: runtime e `/api/mcp`).
   *
   * Existe porque `auditMcpToolCall` grava os args em `api_audit_log.metadata` e
   * só redige um punhado de chaves conhecidas (token, senha…). Uma tool cujos
   * args carregam PII por DESENHO — os valores de filtro de uma consulta a banco
   * externo, por exemplo — precisa tirá-los por conta própria: o valor filtrado
   * é o dado do cliente, e log é lugar de metadado, não de conteúdo.
   */
  redigirParaAuditoria?: (args: Record<string, unknown>) => Record<string, unknown>;
  /**
   * ESCRITA DELEGADA AO CONTATO (servidores MCP por agente, migration 9095).
   *
   * Só uma remota de servidor `oauth_por_contato`, com `escrita_delegada`
   * ligada no cadastro, marcada `escrita` pelo admin em `tool_ids` E montada com
   * o token do CONTATO DO TURNO recebe isto (`definirFerramentasDoServidorDoAgente`).
   * A ponte (`lib/ai/runtime/tools.ts`) então não aplica a recusa
   * `escrita_sem_escopo_do_turno`: a escrita acontece na conta do terceiro com a
   * credencial que o próprio contato autorizou, e não alcança registro nenhum do
   * CRM. Auditoria, papel e escopo continuam valendo. Nenhuma tool compilada
   * declara isto.
   */
  escritaDelegadaAoContato?: true;
  /**
   * O que a tool DECLARA quando a resposta é um vazio que NÃO é sucesso.
   *
   * Uma busca que não acha nada TERMINOU bem: não houve erro, houve ausência —
   * e as duas coisas ficavam idênticas para a auditoria, que só via a chamada
   * completar e gravava `success: true`. O painel de capacidades lia `falhas: 0`
   * ("nenhuma falha") enquanto o agente nunca achava um produto: a mentira não
   * estava no número, estava no número não existir (issue #484).
   *
   * Devolver o motivo aqui é o que separa "não achei" de "falhei": quem lê este
   * campo é a auditoria em `lib/ai/runtime/tools.ts`, e o motivo desce para
   * `api_audit_log.metadata.motivo`, de onde a próxima contagem de "não achei"
   * por loja e por termo vai poder ler.
   *
   * AUSENTE = todo vazio continua sucesso, exatamente como antes. É por tool de
   * propósito: agenda sem compromissos numa janela é uma RESPOSTA ("não tem nada
   * nesse período"), não uma falha — marcar todo vazio de toda tool
   * transformaria comportamento normal em alarme.
   */
  motivoDoVazio?: (resultado: unknown) => string | null;
  /**
   * O que a tool DECLARA como o "termo" desta chamada — o que a pessoa escreveu
   * na busca, para o painel poder contar "não achei" POR TERMO e não só
   * "falhou".
   *
   * Sem isto o termo só existe dentro de `metadata.args`, cujo nome do campo é
   * de cada tool (`args.termo` numa, `args.query` ou um filtro redigido noutra):
   * a contagem no banco teria de gravar o nome do argumento de UMA tool dentro
   * do SQL. Declarar aqui deixa a auditoria subir o termo para um campo próprio
   * — `metadata.termo` — que a leitura por termo lê sem conhecer tool nenhuma.
   *
   * Devolver `null` (ou não declarar) = a chamada não tem termo a contar. O
   * termo é do cliente e o audit já grava os args; isto não abre dado novo, só
   * dá ao leitor uma chave estável.
   */
  termoBuscado?: (input: z.infer<z.ZodObject<TInput>>) => string | null;
  handler: (
    input: z.infer<z.ZodObject<TInput>>,
    ctx: McpContext,
  ) => Promise<unknown>;
}
