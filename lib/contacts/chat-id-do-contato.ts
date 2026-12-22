/**
 * Identidade do contato → o chatId que o adapter espera ao pedir a foto.
 *
 * Mesma ordem do envio e do reconciliador de sessão: `wa_lid` primeiro,
 * `wa_identity` depois, telefone por último. `wa_identity` é GERADA com o telefone antes do lid (migration 0122):
 * num número BR sem o nono dígito no wa_id ela monta um endereço que não existe,
 * e o lid não depende do telefone.
 *
 * O contato de grupo (`kind = 'whatsapp_group'`) não tem identidade de pessoa: o
 * endereço dele é `source_metadata.group_chat_id`, e o `kind` vem antes de tudo.
 */
export interface ContatoDaFoto {
  wa_identity: string | null;
  wa_lid: string | null;
  phone_number: string | null;
  kind?: string | null;
  source_metadata?: { group_chat_id?: unknown } | null;
}

function chatIdDoGrupo(meta: ContatoDaFoto["source_metadata"]): string | null {
  const id = typeof meta?.group_chat_id === "string" ? meta.group_chat_id.trim() : "";
  if (!id) return null;
  if (id.endsWith("@g.us")) return id;
  return id.includes("@") ? null : `${id}@g.us`;
}

export function chatIdDoContato(c: ContatoDaFoto): string | null {
  if (c.kind === "whatsapp_group") return chatIdDoGrupo(c.source_metadata);
  if (c.wa_lid) return `${c.wa_lid}@lid`;
  if (c.wa_identity?.startsWith("lid:")) return `${c.wa_identity.slice(4)}@lid`;
  if (c.wa_identity?.startsWith("phone:")) {
    return `${c.wa_identity.slice(6).replace(/\D/g, "")}@c.us`;
  }
  if (c.phone_number) return `${c.phone_number.replace(/\D/g, "")}@c.us`;
  return null;
}
