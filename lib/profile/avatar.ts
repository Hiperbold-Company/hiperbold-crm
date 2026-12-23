/**
 * A foto do PERFIL da pessoa: onde mora, como se chama e como se serve.
 *
 * O arquivo vai para o bucket PRIVADO `profile-avatars` (migration 1300, sem policy nenhuma) e é
 * servido same-origin por `/api/v1/profile/avatar/<usuário>.<arquivo>`, com sessão. O objeto fica
 * em `perfil/<usuário>/<arquivo>`, sem extensão: quem diz o tipo é o `content-type` do upload.
 *
 * O id público carrega as duas metades porque o avatar não tem tabela: mora no `user_metadata`, e
 * a rota precisa remontar o caminho sem consultar o banco.
 */

export const BUCKET_DO_AVATAR_DO_PERFIL = "profile-avatars";

/** 2 MB: o MESMO número do `file_size_limit` do bucket (1300). Dois tetos diferentes trocariam o motivo por "erro ao enviar". */
export const TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL = 2 * 1024 * 1024;

export const TIPOS_DE_AVATAR_DO_PERFIL = ["image/png", "image/jpeg", "image/webp"] as const;
export type TipoDeAvatarDoPerfil = (typeof TIPOS_DE_AVATAR_DO_PERFIL)[number];

const PREFIXO = "perfil/";
const ROTA_DO_AVATAR = "/api/v1/profile/avatar/";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** Ancorada nas duas pontas: nada de barra, de `..` nem de extensão. */
const FORMA_DO_ID_PUBLICO = new RegExp(`^(${UUID})\\.(${UUID})$`);

export function caminhoDoAvatar(userId: string, arquivoId: string): string {
  return `${PREFIXO}${userId}/${arquivoId}`;
}

/** Relativa de propósito: URL absoluta amarraria o que está gravado ao domínio de hoje. */
export function urlDoAvatar(userId: string, arquivoId: string): string {
  return `${ROTA_DO_AVATAR}${userId}.${arquivoId}`;
}

/** `null` = não é um id nosso; quem chama responde 404 sem tocar no Storage. */
export function lerIdPublicoDoAvatar(id: string): { userId: string; arquivoId: string } | null {
  const casou = FORMA_DO_ID_PUBLICO.exec(id);
  return casou ? { userId: casou[1]!, arquivoId: casou[2]! } : null;
}

/** O campo aponta para um arquivo desta instalação (e não para um link colado)? */
export function ehAvatarEnviado(url: string | null | undefined): boolean {
  const limpa = (url ?? "").trim();
  return limpa.startsWith(ROTA_DO_AVATAR) && lerIdPublicoDoAvatar(limpa.slice(ROTA_DO_AVATAR.length)) !== null;
}

/**
 * O caminho do arquivo gravado no perfil, e só se ele for da PRÓPRIA pessoa. Link externo ou id de
 * outra pessoa (dado adulterado) devolvem `null`: a remoção roda como service_role, que ignora RLS,
 * e não pode alcançar a pasta alheia.
 */
export function caminhoDoAvatarGravado(url: string | null | undefined, userId: string): string | null {
  if (!ehAvatarEnviado(url)) return null;
  const id = lerIdPublicoDoAvatar(url!.trim().slice(ROTA_DO_AVATAR.length))!;
  return id.userId === userId ? caminhoDoAvatar(userId, id.arquivoId) : null;
}

const comeca = (bytes: Uint8Array, assinatura: readonly number[], inicio = 0) =>
  bytes.length >= inicio + assinatura.length && assinatura.every((b, i) => bytes[inicio + i] === b);

/** O tipo REAL, pela assinatura dos bytes; `null` = nenhum dos três. O `file.type` é do cliente e não decide. */
export function farejarTipoDeAvatar(bytes: Uint8Array): TipoDeAvatarDoPerfil | null {
  if (comeca(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (comeca(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (comeca(bytes, [0x52, 0x49, 0x46, 0x46]) && comeca(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

/** As recusas, uma frase só para a rota e a tela. */
export const RECUSA_DE_TAMANHO = "A foto precisa ter até 2 MB.";
export const RECUSA_DE_FORMATO = "Use PNG, JPG ou WebP.";
export const RECUSA_POR_EXCESSO = "Muitas trocas seguidas. Tente em alguns minutos.";
export const SESSAO_EXPIRADA = "Sua sessão expirou. Entre de novo para enviar a foto.";
export const FALHA_AO_ENVIAR = "Não foi possível enviar a foto.";
export const FALHA_AO_REMOVER = "Não foi possível remover a foto.";
