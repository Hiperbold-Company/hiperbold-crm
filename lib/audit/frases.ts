/**
 * Ação de auditoria → frase legível em português.
 *
 * A CHAVE é o código gravado em `api_audit_log.action`; o VALOR é o texto em
 * português, que é também a chave do dicionário de i18n (`t(fraseDaAcao(x))`;
 * a cobertura de es/en é vigiada por `tests/unit/audit-frases.test.ts`).
 *
 * Ação fora da tabela nunca é inventada: cai na frase do SUFIXO (`*.created`,
 * `*.updated`, `*.deleted`, `*.archived`) e, se nem isso, volta o código cru.
 *
 * ⚠️ PROIBIDO importar qualquer coisa aqui: o módulo vai para o bundle do browser.
 */
export const FRASES_DA_AUDITORIA: Readonly<Record<string, string>> = {
  "auth.login_success": "Entrou no sistema",
  "auth.login_failed": "Tentou entrar e não conseguiu",
  "auth.login_rate_limited": "Foi barrado por tentativas demais de login",
  "auth.logout": "Saiu do sistema",
  "auth.mfa_enrolled": "Ativou a verificação em duas etapas",
  "auth.mfa_success": "Confirmou a verificação em duas etapas",
  "auth.mfa_failed": "Errou o código da verificação em duas etapas",
  "auth.password_reset_requested": "Pediu para redefinir a senha",
  "auth.password_reset_completed": "Redefiniu a senha",
  "lead.created": "Criou um negócio",
  "lead.updated": "Alterou um negócio",
  "lead.deleted": "Excluiu um negócio",
  "lead.moved": "Moveu um negócio de etapa",
  "lead.won": "Marcou um negócio como ganho",
  "lead.lost": "Marcou um negócio como perdido",
  "lead.sale_registered": "Registrou uma venda num negócio",
  "lead.sale_removed": "Excluiu uma venda de um negócio",
  "lead.deleted_with_sales": "Excluiu um negócio com vendas registradas",
  "lead.bulk_action": "Fez uma ação em vários negócios de uma vez",
  "lead.imported": "Importou negócios",
  "lead.tags_changed": "Mudou as tags de um negócio",
  "ai_reply.closed_without_deal": "Tentou aprovar uma retomada de negócio que não está mais aberto",
  "contact.created": "Criou um contato",
  "contact.updated": "Alterou um contato",
  "contact.deleted": "Excluiu um contato",
  "contact.merged": "Uniu contatos duplicados",
  "contact.anonymized": "Anonimizou um contato",
  "contact.blocked": "Bloqueou um contato",
  "contact.tags_changed": "Mudou as tags de um contato",
  "contact.cpf_decrypted": "Viu o documento de um contato",
  "conversation.claimed": "Assumiu uma conversa",
  "conversation.transferred": "Transferiu uma conversa",
  "conversation.released": "Devolveu uma conversa à fila",
  "conversation.closed": "Encerrou uma conversa",
  "conversation.archived": "Arquivou uma conversa",
  "conversation.note_added": "Anotou numa conversa",
  "conversation.ai_paused": "Pausou a IA numa conversa",
  "lgpd.data_request_received": "Recebeu um pedido de dados da LGPD",
  "lgpd.export_generated": "Gerou a exportação de dados da LGPD",
  "lgpd.redact_executed": "Apagou os dados pessoais de uma pessoa (LGPD)",
  "lgpd.consent_changed": "Mudou o consentimento de uma pessoa (LGPD)",
  "member.invited": "Convidou um membro para a equipe",
  "member.accepted": "Aceitou o convite para a equipe",
  "member.role_changed": "Mudou o papel de um membro",
  "member.revoked": "Removeu o acesso de um membro",
  "member.reactivated": "Reativou um membro",
  "pipeline.created": "Criou um funil",
  "pipeline.updated": "Alterou um funil",
  "pipeline.archived": "Arquivou um funil",
  "pipeline.deleted": "Excluiu um funil",
  "pipeline.stage_created": "Criou uma etapa do funil",
  "pipeline.stage_updated": "Alterou uma etapa do funil",
  "pipeline.stage_archived": "Arquivou uma etapa do funil",
  "channel.connected": "Conectou um canal",
  "channel.qr_risk_accepted": "Aceitou o risco de conectar por QR Code",
  "channel.reconnected": "Reconectou um canal",
  "channel.deleted": "Excluiu um canal",
  "channel.archived": "Arquivou um canal",
  "channel.renamed": "Renomeou um canal",
  "channel.enabled": "Ligou um canal",
  "channel.disabled": "Desligou um canal",
  "channel.lead_creation_changed": "Mudou a criação de negócio de um canal",
  "webhook.source_created": "Criou uma origem de webhook",
  "webhook.source_updated": "Alterou uma origem de webhook",
  "webhook.source_deleted": "Excluiu uma origem de webhook",
  "webhook.source_secret_rotated": "Trocou a chave secreta de uma origem de webhook",
  "lead.archived": "Arquivou o negócio",
  "contact.archived": "Arquivou o contato",
  "conversation.created": "Criou uma conversa",
  "conversation.updated": "Alterou a conversa",
  "conversation.deleted": "Excluiu a conversa",
  "campaign.created": "Criou uma campanha",
  "campaign.updated": "Alterou a campanha",
  "campaign.deleted": "Excluiu a campanha",
  "campaign.archived": "Arquivou a campanha",
  "ai_agent.created": "Criou um agente de IA",
  "ai_agent.updated": "Alterou o agente de IA",
  "ai_agent.deleted": "Excluiu o agente de IA",
  "ai_agent.archived": "Arquivou o agente de IA",
  "proposal.created": "Criou uma proposta",
  "proposal.updated": "Alterou a proposta",
  "proposal.deleted": "Excluiu a proposta",
  "proposal.archived": "Arquivou a proposta",
  "member.created": "Criou um membro",
  "member.updated": "Alterou o membro",
  "member.deleted": "Excluiu o membro",
  "member.archived": "Arquivou o membro",
  "channel.created": "Criou um canal",
  "channel.updated": "Alterou o canal",
  "webhook.created": "Criou um webhook",
  "webhook.updated": "Alterou o webhook",
  "webhook.deleted": "Excluiu o webhook",
  "webhook.archived": "Arquivou o webhook",
  "agenda.created": "Criou um item da agenda",
  "agenda.updated": "Alterou o item da agenda",
  "agenda.deleted": "Excluiu o item da agenda",
  "agenda.archived": "Arquivou o item da agenda",
  "platform_admin.tenant_viewed": "Abriu a ficha da empresa",
  "platform_admin.tenant_members_viewed": "Viu os membros da empresa",
  "platform_admin.tenants_listed": "Listou as empresas",
  "platform_admin.users_listed": "Listou os usuários",
  "platform_admin.platform_admins_listed": "Listou os administradores da plataforma",
  "tenant.redesign_changed": "Ligou ou desligou o novo visual da empresa",
  "agenda.confirmation_sweep_run": "Rodou a confirmação automática dos agendamentos",
  "template.created": "Criou um modelo",
  "template.updated": "Alterou o modelo",
  "template.deleted": "Excluiu o modelo",
  "template.archived": "Arquivou o modelo",
};

/** Nome legível do tipo de registro (coluna "Onde"); tipo desconhecido volta como está. */
export const ROTULO_DO_RECURSO: Readonly<Record<string, string>> = {
  organization: "Empresa",
  lead: "Lead",
  contact: "Contato",
  conversation: "Conversa",
  message: "Mensagem",
  pipeline: "Funil",
  stage: "Etapa",
  campaign: "Campanha",
  ai_agent: "Agente de IA",
  member: "Membro",
  user: "Usuário",
  channel: "Canal",
  webhook: "Webhook",
  template: "Modelo",
  proposal: "Proposta",
  agenda: "Agenda",
};

export function rotuloDoRecurso(tipo: string): string {
  return Object.hasOwn(ROTULO_DO_RECURSO, tipo) ? (ROTULO_DO_RECURSO[tipo] ?? tipo) : tipo;
}

/** Segunda camada: só o verbo, quando a ação não está na tabela acima. */
export const FRASES_POR_SUFIXO: Readonly<Record<string, string>> = {
  "created": "Criou um registro",
  "updated": "Alterou um registro",
  "deleted": "Excluiu um registro",
  "archived": "Arquivou um registro",
};

/** A frase da ação, ou o próprio código quando não há como dizer sem inventar. */
export function fraseDaAcao(acao: string): string {
  const exata = Object.hasOwn(FRASES_DA_AUDITORIA, acao) ? FRASES_DA_AUDITORIA[acao] : undefined;
  if (exata) return exata;
  const ponto = acao.lastIndexOf(".");
  if (ponto > 0) {
    const sufixo = acao.slice(ponto + 1);
    const generica = Object.hasOwn(FRASES_POR_SUFIXO, sufixo) ? FRASES_POR_SUFIXO[sufixo] : undefined;
    if (generica) return generica;
  }
  return acao;
}

export type TipoDeAtor = "pessoa" | "integracao" | "sistema";

/**
 * Quem agiu, só pelo que a linha de `api_audit_log` permite saber:
 * - pessoa: `actor_user_id` preenchido, ou suporte da plataforma;
 * - integração: `actor_api_token_id` (chave de API — pode ser um agente de IA
 *   com chave, mas a linha NÃO distingue os dois: não há marca de IA na coluna
 *   nem no metadata, então não se afirma "IA" sem prova);
 * - sistema: nenhum dos dois (cron, worker, gatilho).
 */
export function tipoDoAtor(r: {
  actor_user_id?: string | null;
  actor_api_token_id?: string | null;
  acting_as_platform_admin?: boolean;
}): TipoDeAtor {
  if (r.acting_as_platform_admin || r.actor_user_id) return "pessoa";
  if (r.actor_api_token_id) return "integracao";
  return "sistema";
}

/** Os textos de tela do tipo de ator (também chaves de i18n). */
export const ROTULO_DO_TIPO_DE_ATOR: Readonly<Record<TipoDeAtor, string>> = {
  pessoa: "Pessoa",
  integracao: "Integração",
  sistema: "Sistema",
};
