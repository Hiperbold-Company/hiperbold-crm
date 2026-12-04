/**
 * O vocabulário do módulo de Campanhas — os dois conjuntos de estado e os
 * motivos de exclusão, num lugar só.
 *
 * Os valores são os mesmos do CHECK da migration 0375, estendido pela 0563
 * (`personal`). Quem mudar um lado muda o outro: `tests/invariants/vocabulario-banco-x-typescript.test.ts` varre as
 * colunas que têm CHECK e reprova divergência.
 */

export const STATUS_DA_CAMPANHA = [
  "draft",
  "preparing",
  "ready",
  "scheduled",
  "running",
  "paused",
  "completed",
  "cancelled",
  "failed",
] as const;

export type StatusDaCampanha = (typeof STATUS_DA_CAMPANHA)[number];

/**
 * O que a campanha manda (migration 0710). `text` = corpo livre em
 * `message_body`, para número por QR; `template` = modelo aprovado, para número
 * oficial, que só aceita texto livre dentro das 24 horas da última mensagem do
 * cliente — e campanha fala justamente com quem não escreveu.
 */
export const MODOS_DA_MENSAGEM = ["text", "template"] as const;

export type ModoDaMensagem = (typeof MODOS_DA_MENSAGEM)[number];

/**
 * Em que velocidade a campanha sai (migration 0711). `gradual` = uma mensagem
 * por número a cada rodada do cron (uma por minuto) — a proteção do número por
 * QR e o mais seguro para a qualidade de qualquer número. `rapida` = rajada de
 * várias por segundo, só com modelo aprovado: o número oficial não é banido por
 * volume, quem limita ali é a plataforma (nível diário e mensagens por segundo).
 */
export const VELOCIDADES_DA_CAMPANHA = ["gradual", "rapida"] as const;

export type VelocidadeDaCampanha = (typeof VELOCIDADES_DA_CAMPANHA)[number];

export const STATUS_DO_DESTINATARIO = [
  "pending",
  "queued",
  "sending",
  "sent",
  "delivered",
  "read",
  "replied",
  "failed",
  "skipped",
  "cancelled",
  "opted_out",
  /** Spec 21: saída própria de quem vira pessoal — nunca `opted_out` (D7). */
  "personal",
] as const;

export type StatusDoDestinatario = (typeof STATUS_DO_DESTINATARIO)[number];

/**
 * Estados dos quais o despacho não tira mais ninguém.
 *
 * `sent` está aqui e continua evoluindo para `delivered`/`read`/`replied`: a
 * campanha conclui quando não há mais o que DESPACHAR, não quando todo mundo
 * leu — esperar leitura deixaria campanha aberta para sempre por causa de quem
 * nunca abre o WhatsApp.
 */
export const TERMINAIS_DE_DESPACHO: ReadonlySet<StatusDoDestinatario> = new Set([
  "sent",
  "delivered",
  "read",
  "replied",
  "failed",
  "skipped",
  "cancelled",
  "opted_out",
  "personal",
]);

/**
 * Por que alguém do recorte não vai receber.
 *
 * Código, não frase: a frase é traduzida na borda (`TEXTO_DA_EXCLUSAO`), e
 * gravar frase no banco impede contar "quantos por motivo" sem `like`.
 */
export const MOTIVOS_DE_EXCLUSAO = [
  "sem_telefone",
  "telefone_invalido",
  "opt_out",
  "anonimizado",
  "recusou_marketing",
  "excluido_manualmente",
  "duplicado",
  "variavel_ausente",
  "ja_em_campanha",
  "suprimido",
  /** Spec 21: o contato virou pessoal e saiu da campanha com a saída própria. */
  "contato_pessoal",
  /** D-251: com imagem, o texto vira legenda e passou de 1024 caracteres para este contato. */
  "legenda_longa",
] as const;

export type MotivoDeExclusao = (typeof MOTIVOS_DE_EXCLUSAO)[number];

/** O que o operador lê na tela. Espanhol entra pelo `traduzir()` da borda. */
export const TEXTO_DA_EXCLUSAO: Record<MotivoDeExclusao, string> = {
  sem_telefone: "Sem telefone no cadastro",
  telefone_invalido: "Telefone fora do formato de envio",
  opt_out: "Pediu para não receber mensagens",
  anonimizado: "Contato anonimizado (LGPD)",
  recusou_marketing: "Recusou receber contato comercial",
  excluido_manualmente: "Excluído à mão desta campanha",
  duplicado: "Mesmo telefone de outro contato da lista",
  variavel_ausente: "Falta um dado que a mensagem usa",
  // "Pausada também conta": o operador que duplica a campanha precisa saber POR
  // QUE o contato não entra (oficial #5421, 8 contatos presos numa campanha pausada).
  ja_em_campanha: "Já está em outra campanha ainda não concluída (pausada também conta)",
  suprimido: "Está na lista de exclusão de campanhas",
  contato_pessoal: "Contato marcado como pessoal",
  legenda_longa: "Com os dados deste contato, a legenda da imagem passa de 1024 caracteres",
};

/** A campanha viva que prende um contato — o que a legenda precisa nomear. */
export interface CampanhaQuePrende {
  id: string;
  nome: string;
  status: StatusDaCampanha;
}

/**
 * O estado da campanha como entra na legenda, já no idioma de quem lê.
 *
 * Cada ramo escreve o LITERAL: `t(estado)` sobre a variável monta uma chave que
 * não está em dicionário nenhum, e `traduzir()` devolveria português.
 */
function rotuloDoEstadoNaLegenda(
  status: StatusDaCampanha,
  t: (texto: string) => string,
): string {
  switch (status) {
    case "draft":
      return t("Rascunho");
    case "preparing":
      return t("Preparando");
    case "ready":
      return t("Pronta");
    case "scheduled":
      return t("Agendada");
    case "running":
      return t("Enviando");
    case "paused":
      return t("Pausada");
    case "completed":
      return t("Concluída");
    case "cancelled":
      return t("Cancelada");
    case "failed":
      return t("Falhou");
  }
}

/**
 * A legenda de `ja_em_campanha` COM o nome de quem prende (porte do oficial 1.132, #5421).
 *
 * "Já está em outra campanha" mandava o operador procurar à mão em qual campanha
 * o contato ficou. A frase é UMA chave com marcadores: o nome da campanha (dado de
 * quem opera) e o estado entram por `replace`, nunca como parte da chave.
 *
 * Quem chama garante que a campanha é da MESMA organização da tela
 * (`campanhasQuePrendem` filtra por `organization_id`).
 */
export function legendaDaCampanhaQuePrende(
  prende: CampanhaQuePrende,
  t: (texto: string) => string = (texto) => texto,
): string {
  return t(
    "Já está na campanha “{campanha}” ({estado}) — conclua ou cancele essa campanha para liberar o contato",
  )
    .replace("{campanha}", () => prende.nome)
    .replace("{estado}", () => rotuloDoEstadoNaLegenda(prende.status, t).toLowerCase());
}
