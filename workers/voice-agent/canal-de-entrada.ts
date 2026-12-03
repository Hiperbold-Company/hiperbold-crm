/**
 * Correlação entre o canal NATIVO do Asterisk e a linha de `voice_calls` de
 * uma ligação RECEBIDA.
 *
 * Na entrada quem escolhe o `channel.id` é o Asterisk ("<epoch>.<seq>", ex.:
 * "1789081888.0"), e ele não serve de UUID para o AudioSocket (o
 * `app_audiosocket.c` recusa com "Failed to parse UUID"). Por isso a linha é
 * gravada com um UUID próprio em `asterisk_channel_id`.
 *
 * Esse UUID era SORTEADO (`randomUUID()`), e o efeito era que nada mais
 * conseguia voltar do canal para a linha: o `ChannelDestroyed` chega com o
 * `channel.id` nativo e procurava por ele, sem nunca achar. Toda ligação
 * recebida que caía antes de o AudioSocket conectar — quem liga desiste, o
 * serviço de voz fora do ar, "Name does not resolve" — ficava `ringing` PARA
 * SEMPRE, e a tela do CRM mostrava o banner de "ligação chegando" a cada
 * carregamento, dias depois (medido em produção em 2026-11-04: 5 linhas de
 * 02/11 tocando, recusar não resolvia).
 *
 * Derivado do `channel.id` por HMAC, o UUID se recalcula a partir do evento —
 * sem mapa em memória, então vale também depois de o worker reiniciar.
 *
 * O HMAC leva um SEGREDO que só o voice-agent tem. O servidor TCP do AudioSocket
 * localiza a ligação só pelo UUID do primeiro frame, e o `channel.id` nativo é
 * adivinhável ("<epoch>.<seq>"): um hash sem segredo deixaria qualquer processo
 * da rede interna recalcular o UUID e entrar no áudio de uma ligação. O segredo
 * é `VOICE_AUDIOSOCKET_SECRET` (opcional) e, sem ele, o `INTERNAL_SECRET` que todo
 * `.env` já tem — nenhum `.env` antigo precisa mudar.
 */
import { createHmac, randomBytes } from "node:crypto";

/** Prefixo fixo: o mesmo `channel.id` sempre dá o mesmo UUID. */
const ESPACO = "voice-agent/audiosocket-de-entrada:";

/**
 * Sem nenhuma das variáveis (só acontece fora de uma instalação: `lib/env.ts` exige
 * `INTERNAL_SECRET`), um segredo sorteado por processo: continua imprevisível, e só
 * perde a correlação depois de reiniciar.
 */
const SEGREDO_DO_PROCESSO = randomBytes(32).toString("hex");

function segredoDoAudioSocket(): string {
  return (
    process.env.VOICE_AUDIOSOCKET_SECRET?.trim() ||
    process.env.INTERNAL_SECRET?.trim() ||
    SEGREDO_DO_PROCESSO
  );
}

/** UUID (formato v5: HMAC-SHA256 truncado + versão/variante) do AudioSocket de uma ligação recebida. */
export function uuidDoAudioSocketDeEntrada(channelId: string): string {
  const b = createHmac("sha256", segredoDoAudioSocket()).update(ESPACO + channelId).digest().subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * Valores de `asterisk_channel_id` que podem pertencer a um canal que o
 * Asterisk acabou de destruir: o próprio id (ligação FEITA, em que o
 * `route.ts` escolhe um UUID e o passa como `channelId` no originate) e o
 * derivado (ligação RECEBIDA).
 */
export function idsDaLinhaDoCanal(channelId: string): string[] {
  return [channelId, uuidDoAudioSocketDeEntrada(channelId)];
}
