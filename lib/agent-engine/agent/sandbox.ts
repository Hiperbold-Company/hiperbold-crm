import type pg from "pg";
import { loadAgentVersionConfig } from "./agent-config";
import { runAgentPreview, type InboundTurnDeps } from "./inbound-turn";
import { newPreviewResult, scenarioContext, type TurnPreview } from "./preview";
import type { ContatoCadastradoDoTeste } from "@/lib/ai/agents/contato-do-teste";

/**
 * A prévia do Teste. Com contato cadastrado, a ficha entra SÓ como identidade
 * do cenário: `contactId` fica `null` de propósito. É o `null` que mantém as
 * escritas como proposta e as consultas de dado de contato fechadas
 * (`applyPreviewPolicy`), e que impede o turno de ler checkpoint, memória,
 * compromissos ou conversa do contato real. Trocar por `contato.id` abriria
 * todas as ferramentas `read` do catálogo para o modelo — e o aviso da tela
 * passaria a prometer menos do que o teste faz.
 */
export function montarPreviaDoTeste(
  input: {
    organizationId: string;
    runId: string;
    sampleMessage: string;
    sampleContact?: { name?: string; phone?: string };
    contatoCadastrado?: ContatoCadastradoDoTeste;
    channelId: string | null;
    agora: Date;
  },
  agent: TurnPreview["agent"],
): TurnPreview {
  const c = input.contatoCadastrado;
  const identidade = c
    ? {
        name: c.name ?? undefined,
        phone: c.phone ?? undefined,
        email: c.email,
        tags: c.tags,
      }
    : input.sampleContact;
  const result = newPreviewResult();
  if (c) result.restrictions.push("contact_profile_from_record_read_only");
  return {
    kind: "sandbox",
    organizationId: input.organizationId,
    runId: input.runId,
    agent,
    context: scenarioContext(
      [{ direction: "inbound", body: input.sampleMessage, sent_at: input.agora.toISOString() }],
      identidade,
    ),
    contactId: null,
    // Só a marca, nunca o id: ver `identidadeDeContatoCadastrado` em `TurnPreview`.
    ...(c ? { identidadeDeContatoCadastrado: true } : {}),
    channelId: input.channelId,
    result,
  };
}

export async function testAgentVersion(
  pool: pg.Pool,
  deps: InboundTurnDeps,
  input: {
    organizationId: string;
    agentId: string;
    versionId: string;
    runId: string;
    sampleMessage: string;
    sampleContact?: { name?: string; phone?: string };
    /** Resolvido pelo servidor na organização da sessão; nunca vem do corpo. */
    contatoCadastrado?: ContatoCadastradoDoTeste;
    channelId: string | null;
  },
) {
  const agent = await loadAgentVersionConfig(
    pool,
    input.organizationId,
    input.agentId,
    input.versionId,
  );
  if (!agent) throw new Error("preview_version_unavailable");
  const preview = montarPreviaDoTeste(
    {
      organizationId: input.organizationId,
      runId: input.runId,
      sampleMessage: input.sampleMessage,
      sampleContact: input.sampleContact,
      contatoCadastrado: input.contatoCadastrado,
      channelId: input.channelId,
      agora: deps.clock?.() ?? new Date(),
    },
    agent,
  );
  await runAgentPreview(deps, pool, preview);
  return preview.result;
}
