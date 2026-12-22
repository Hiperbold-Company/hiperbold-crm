/**
 * ÁUDIO PASSA A CONVERSA PARA A EQUIPE — opção da versão do agente
 * (`trigger_config.pausar_em_audio`, porte do oficial #6498).
 *
 * Quem prefere ouvir o cliente em pessoa liga a opção: chegou um áudio, a IA não
 * responde e a conversa vai para a equipe pelo MESMO caminho de toda passagem
 * (`performHumanHandoff`: `force_human`, silêncio, aviso `handoff` na Central,
 * linha em `passagens_de_atendimento`). Para a IA voltar, "Devolver ao
 * automático" — a devolução que já existe (`lib/escalacao/retomada.ts`).
 * Ausente ou `false` ⇒ nada muda.
 */
import type pg from 'pg';

import { montarBriefingDaPassagem } from '@/lib/escalacao/briefing-da-passagem';
import { traduzir } from '@/lib/i18n/dicionario';
import { normalizarIdioma, type Idioma } from '@/lib/i18n/idiomas';
import { lerMarcaDeRetomada } from '@/lib/routing/retomada-da-ia';
import { instanteDoBanco } from '@/lib/tempo/agora';

import { performHumanHandoff } from './human-handoff';

/** O que a conversa tem, em carimbos crus do banco (`Date` no `pg`, string no dublê). */
export interface FatosDoAudio {
  /** A última mensagem de áudio do cliente nesta conversa. */
  audioEm: unknown;
  /** A última saída nossa (IA ou pessoa) que não falhou. */
  saidaEm: unknown;
  /** A última passagem para a equipe desta conversa. */
  passagemEm: unknown;
  /** `conversations.metadata` — onde mora a marca da devolução ao automático. */
  metadata: unknown;
}

/**
 * O áudio mais novo do cliente ainda está sem resposta nossa?
 *
 * O áudio tem de ser mais novo que três cortes:
 *  1. a última saída não falhada — alguém (IA ou pessoa) já respondeu depois;
 *  2. a última passagem — o áudio que causou a passagem não passa de novo, e um
 *     segundo turno sobre o mesmo áudio (o da transcrição que terminou depois)
 *     não abre outro aviso;
 *  3. a última devolução ao automático (`ia_retomada`) — áudio que chegou com a
 *     conversa já na equipe é mais novo que a passagem; sem este corte, devolver
 *     sem responder faria a próxima mensagem do cliente passar de novo, calada.
 *
 * PURA: a decisão é aqui, e não no SQL, porque `metadata` é jsonb livre e um
 * cast de valor torto derrubaria o turno. Carimbo ilegível não corta.
 */
export function audioSemResposta(f: FatosDoAudio): boolean {
  const audio = instanteDoBanco(f.audioEm);
  if (audio === null) return false;
  const audioMs = Date.parse(audio);
  const devolucao = lerMarcaDeRetomada(f.metadata);
  const cortes = [f.saidaEm, f.passagemEm, devolucao?.em ?? null]
    .map((c) => instanteDoBanco(c))
    .filter((c): c is string => c !== null)
    .map((c) => Date.parse(c));
  return cortes.every((corte) => audioMs > corte);
}

/** Lê os carimbos de `audioSemResposta`. Toda leitura filtra a organização. */
export async function temAudioSemResposta(
  db: pg.Pool,
  organizationId: string,
  conversationId: string,
): Promise<boolean> {
  const { rows } = await db.query<{
    audio_em: Date | string | null;
    saida_em: Date | string | null;
    passagem_em: Date | string | null;
    metadata: unknown;
  }>(
    `select
       (select max(m.created_at) from messages m
         where m.organization_id = $1 and m.conversation_id = $2
           and m.direction = 'inbound' and m.type = 'audio') as audio_em,
       (select max(o.created_at) from messages o
         where o.organization_id = $1 and o.conversation_id = $2
           and o.direction = 'outbound' and o.status <> 'failed') as saida_em,
       (select max(p.criado_em) from passagens_de_atendimento p
         where p.organization_id = $1 and p.conversation_id = $2) as passagem_em,
       (select c.metadata from conversations c
         where c.organization_id = $1 and c.id = $2) as metadata`,
    [organizationId, conversationId],
  );
  const linha = rows[0];
  if (!linha) return false;
  return audioSemResposta({
    audioEm: linha.audio_em,
    saidaEm: linha.saida_em,
    passagemEm: linha.passagem_em,
    metadata: linha.metadata,
  });
}

/** Título do aviso na Central, em português (chave do dicionário). */
export const TITULO_DO_AVISO_DE_AUDIO = 'Cliente mandou áudio — ouvir e responder';

/** O motivo que quem assume lê no cartão da passagem. */
export const MOTIVO_DO_AUDIO = 'Cliente mandou áudio';

/** Idioma da organização para o título; nunca lança (o padrão é o do produto). */
async function idiomaDaOrganizacao(db: pg.Pool, organizationId: string): Promise<Idioma> {
  try {
    const { rows } = await db.query<{ locale: string | null }>(
      'select locale from organizations where id = $1',
      [organizationId],
    );
    return normalizarIdioma(rows[0]?.locale ?? null);
  } catch {
    return 'pt-BR';
  }
}

/**
 * Passa a conversa para a equipe sem mensagem ao cliente.
 *
 * `motivoCodigo: 'verificacao_manual'`, como no oficial: o vocabulário da
 * passagem é fechado por CHECK no banco e não tem "áudio". O motivo legível vai
 * no texto da passagem (`MOTIVO_DO_AUDIO`) e no título do aviso.
 *
 * O desfecho do aviso ao cliente é DECLARADO (`avisado: false`): o silêncio foi
 * pedido pela organização, e a Central tem de dizer que o cliente não sabe.
 */
export async function passarAudioParaEquipe(
  db: pg.Pool,
  ids: { tenantId: string; leadId: string; conversationId: string },
  opts: { log: Parameters<typeof performHumanHandoff>[2]['log'] },
): Promise<void> {
  const idioma = await idiomaDaOrganizacao(db, ids.tenantId);
  const briefing = montarBriefingDaPassagem({
    checkpoint: null,
    pendentesDoCliente: [],
    motivo: { codigo: 'verificacao_manual', texto: traduzir(MOTIVO_DO_AUDIO, idioma) },
  });
  await performHumanHandoff(db, ids, {
    reason: 'audio_do_cliente',
    conversationSummary: briefing.body,
    inboxTitle: traduzir(TITULO_DO_AVISO_DE_AUDIO, idioma),
    passagem: { origem: 'runtime_nativo', motivoCodigo: 'verificacao_manual', briefing, idioma },
    avisoAoLead: { avisado: false, porque: 'opcao_audio_sem_aviso' },
    log: opts.log,
  });
}
