/**
 * A CITAÇÃO como pergunta de CANAL (#4880, ponto 2).
 *
 * Quem sabe citar é o ADAPTADOR: ele traduz `OutboundEnvelope.replyToExternalId`
 * para o campo do transporte (`replyid` na UAZAPI, `replyTo` no
 * intermediário, o id completo no WAHA). Um
 * canal cujo adaptador não lê o campo não cita — e prometer a citação ali seria
 * ensinar o modelo a pedir algo que some sem aviso.
 *
 * A lista abaixo é MEDIDA, não deduzida: cada `true` tem o `arquivo:linha` que lê
 * `replyToExternalId`. `tests/unit/citacao-do-send-message-4880.test.ts` relê os
 * adaptadores e reprova se a lista e o código divergirem — inclusive quando um
 * adaptador novo passa a citar e ninguém atualiza isto.
 *
 * Por que uma função aqui e não uma capability da matriz
 * (`CHANNEL_CAPABILITIES`): a matriz é catálogo global e estava em disputa por
 * PRs abertos no dia desta fatia. A pergunta, porém, é a mesma da doutrina
 * (`docs/doctrine/restricao-de-canal.md`, invariante 1): nenhum consumidor
 * pergunta QUEM é o canal, todos perguntam o que ele permite.
 */

/** Provider → o adapter dele cita a mensagem citada? (ver o cabeçalho) */
const CITA_POR_PROVIDER: Readonly<Record<string, boolean>> = {
  // `lib/channels/adapters/waha.ts:372` — id completo por destinatário.
  waha: true,
  // `lib/channels/adapters/uazapi.ts:212` — `replyid`.
  uazapi: true,
  // `lib/channels/adapters/zernio.ts:221` — `replyTo`.
  zernio: true,
  // O adapter da API oficial da Meta (`meta-cloud.ts`) NÃO lê o campo neste
  // repositório: o envio sairia solto sem aviso, então a recusa é explícita.
  meta_cloud: false,
  // O adapter social (`lib/channels/social/adapter.ts`) e Instagram/Messenger
  // diretos (`meta_social`) NÃO leem o campo.
  zernio_social: false,
  meta_social: false,
  // `lib/channels/adapters/datafy.ts` também não.
  datafy: false,
};

/** Este provider sabe citar? Desconhecido/nulo responde `false` (falha fechada). */
export function canalCitaMensagem(provider: string | null | undefined): boolean {
  if (provider === null || provider === undefined) return false;
  return CITA_POR_PROVIDER[provider] === true;
}

/**
 * O provider é um dos que esta lista conhece?
 *
 * Separa "sabe e não cita" (recusa clara, o modelo reenvia sem a citação) de
 * "não sei quem é" (envio solto): recusar por um canal que só não foi lido ainda
 * trocaria a mensagem por um palpite.
 */
export function canalConhecido(provider: string | null | undefined): boolean {
  if (provider === null || provider === undefined) return false;
  return Object.prototype.hasOwnProperty.call(CITA_POR_PROVIDER, provider);
}
