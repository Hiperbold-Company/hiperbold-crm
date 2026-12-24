/**
 * Watchdog de sessão (Fase 4A-2) — o pedaço do Vendaval que ficou de fora do
 * porte e cuja falta causou o incidente real das mensagens presas: o webhook
 * session.status se perde num restart e o espelho `channel_sessions` diverge do
 * WAHA real; como o envio exige WORKING no espelho, respostas ficam `queued`
 * para sempre.
 *
 * Três deveres, um tick:
 *   1. RECONCILIADOR: lê o status REAL das sessões na API do WAHA e corrige o
 *      espelho quando divergir (a fonte da verdade do status é o WAHA);
 *   2. RETOMA: sessão STOPPED que ainda é nossa (não arquivada) volta a subir.
 *      Restart de container, OOM e sono do Docker deixam a credencial no disco
 *      e a sessão parada — o envio exige WORKING, então inbound e auto-resposta
 *      morrem até alguém clicar Reconectar. FAILED não entra: pode ser banimento,
 *      e religar sozinho piora; SCAN_QR_CODE também não — tem gente no celular.
 *   3. REDRIVE: mensagens `sent_via in ('ai','automation','system')` presas em `queued` cuja sessão está
 *      WORKING são reenviadas pelo WAHA (com espaçamento anti-rajada) e marcadas
 *      `sent`. Só entra a linha que PAROU antes do canal (`queued_reason`), e o
 *      tique a trava tirando o motivo (`lib/messaging/linha-em-espera.ts`) — e, desde 14/09/2026, o eco da mensagem reenviada não
 *      fica duplicado na conversa nem prende a mensagem em `queued` (ver
 *      `markRedriveSent` e `removeRedriveEcho`). Antes esta linha dizia "nunca
 *      duplicadas", e o eco provava o contrário.
 *
 * Regra dura nº 4 respeitada: message-plane nunca fala com o WAHA — este módulo
 * é o WATCHDOG (admin-plane), o único lugar do engine autorizado a falar com o
 * WAHA diretamente (o envio normal segue via sendMessageHandler).
 */
import type pg from 'pg';

import { buscarNoWaha } from '@/lib/waha/buscar-no-waha';
import { canonicalWahaExternalId, chatIdFromWaMessageId, parseWahaMessageId, wahaEchoExternalIds } from '@/lib/waha/message-id';
import { telefoneDoDestino } from '@/lib/messaging/telefone-do-destino';
import { chatIndividualDaMensagem } from '@/lib/waha/ultima-recebida';
import { ATOR_DO_AVISO } from '@/lib/ai/handoff/ator-do-aviso';
import { lerNumerosDeTeste, numeroPodeTestar, preGoLiveAtivo } from '@/lib/ai/elegibilidade/pre-go-live';
import { releituraDoModoDeTesteAlcanca, type OrigemDoEnvio } from '@/lib/ai/elegibilidade/pre-go-live-no-envio';
import { canalDesativado } from '@/lib/channels/desativado';

import { fraseDaFalhaDeCanal } from '@/lib/channels/frases-de-falha';
import { traduzir } from '@/lib/i18n/dicionario';
import { normalizarIdioma } from '@/lib/i18n/idiomas';
import { encerrarMensagemRetidaSemNegocio, type RetomadaDeOrigem } from '@/lib/atendimento/negocio-da-retomada';
import { MARCA_DE_AVISO, MARCA_DE_JANELA } from '@/lib/messaging/linha-em-espera';

import { sqlNaoEhRespostaAutomatica } from '@/lib/escalacao/resposta-automatica-do-app';
import { MOTIVO_PESSOA_ASSUMIU_A_CONVERSA } from '../../agent/motivo-pessoa-assumiu';
import { insertInboxItem } from '../../db/repository';
import type { Logger } from '../../obs/logger';
import { janelaDeEnvioAberta, proximaAberturaDaJanela } from '../../pacing/engine';
import { COLUNAS_DOS_KNOBS, knobsDaLinha, type ChannelKnobsRow } from '../../pacing/store';

export interface WatchdogConfig {
  wahaBaseUrl: string;
  wahaApiKey: string;
  /** intervalo do tick (knob WATCHDOG_INTERVAL_MS) */
  intervalMs: number;
  /** idade mínima de uma queued para redrive — evita corrida com o insert do handler */
  redriveMinAgeMs: number;
  /** teto de redrives por tick (anti-rajada) */
  redriveBatchSize: number;
  /** espaçamento entre redrives (base + jitter) */
  redriveSpacingMs: number;
  /** o relógio da janela de envio; ausente = agora (os testes o fixam) */
  agora?: () => Date;
}

interface WahaSession {
  name: string;
  status: string;
}

/**
 * Só STOPPED: a credencial no disco ainda vale e o start a reaproveita.
 * FAILED pode ser banimento — religar sozinho é o que o vigia de saúde recusa.
 * SCAN_QR_CODE tem alguém no celular; STARTING já está subindo.
 */
export function deveRetomarSessao(status: string): boolean {
  return status.toUpperCase() === 'STOPPED';
}

async function startWahaSession(cfg: WatchdogConfig, name: string): Promise<boolean> {
  try {
    const res = await buscarNoWaha(
      `${cfg.wahaBaseUrl}/api/sessions/${encodeURIComponent(name)}/start`,
      {
        method: 'POST',
        headers: { 'X-Api-Key': cfg.wahaApiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(15_000),
      },
    );
    // 422/409 = já está subindo ou WORKING — o efeito que queremos.
    return res.ok || res.status === 422 || res.status === 409;
  } catch {
    return false;
  }
}

async function fetchWahaSessions(cfg: WatchdogConfig): Promise<WahaSession[] | null> {
  try {
    const res = await buscarNoWaha(`${cfg.wahaBaseUrl}/api/sessions?all=true`, {
      headers: { 'X-Api-Key': cfg.wahaApiKey },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as WahaSession[];
    return Array.isArray(data) ? data : null;
  } catch {
    return null; // WAHA fora: tick pula (transiente) — nunca derruba o worker
  }
}

/** Corrige o espelho channel_sessions para o status REAL do WAHA e retoma STOPPED. */
export async function reconcileSessions(
  pool: pg.Pool,
  cfg: WatchdogConfig,
  log: Logger,
): Promise<number> {
  const sessions = await fetchWahaSessions(cfg);
  if (sessions === null) {
    log.warn('watchdog: WAHA indisponível — tick de reconciliação pulado', {});
    return 0;
  }
  let fixed = 0;
  for (const s of sessions) {
    const wahaStatus = (s.status ?? '').toUpperCase();
    // Arquivada não é nossa: a exclusão desloga o aparelho. Uma sessão STOPPED
    // órfã no transporte não pode voltar a receber mensagem num canal que a UI
    // já não mostra.
    const { rows: nossas } = await pool.query<{ id: string; status: string }>(
      // `to_jsonb(cs) ->> 'archived_at'` em vez de `cs.archived_at`, como em
      // `agent/followup-turn.ts:254` e pelo mesmo motivo: a coluna nasce na
      // migration 0106 e, num clone que subiu o código sem aplicá-la,
      // referenciá-la direto derruba o tick INTEIRO com 42703 — levando junto o
      // redrive das mensagens em fila, que roda depois desta função.
      `select cs.id, cs.status from channel_sessions cs
       where cs.waha_session_name = $1 and to_jsonb(cs) ->> 'archived_at' is null`,
      [s.name],
    );
    if (nossas.length === 0) continue;

    let nextStatus = wahaStatus;
    if (deveRetomarSessao(wahaStatus)) {
      const started = await startWahaSession(cfg, s.name);
      if (started) {
        nextStatus = 'STARTING';
        // O info sai só quando o espelho REALMENTE muda (logo abaixo, no
        // `returning`). Aqui ele sairia a cada tick de 60 s enquanto a sessão
        // continuasse parada — 1440 linhas por dia repetindo a mesma boa
        // notícia é o caminho mais curto para o operador parar de ler o log.
      }
    }

    // ZERO LINHAS PARA ESCREVER NÃO É UMA ESCRITA (#3695). O `where` abaixo já
    // traz `status is distinct from $2`, então o banco devolvia 0 linhas — mas a
    // INSTRUÇÃO era emitida assim mesmo a cada tick de ~30 s (274 vezes em 2h19
    // medidas na issue), com parse, plano e varredura para não mudar nada. A
    // leitura acima já responde a mesma pergunta: `nossas` é EXATAMENTE o
    // conjunto que o `where` alcança (mesmo `waha_session_name`, mesmo
    // `archived_at is null`). O `is distinct from` continua no `where` como
    // trava de corrida: outra instância pode ter mudado a linha entre o select
    // e o update.

    if (nossas.every((nossa) => nossa.status === nextStatus)) continue;

    const { rows } = await pool.query<{ id: string; status: string }>(
      `update channel_sessions
          set status = $2, updated_at = now()
        where waha_session_name = $1
          and to_jsonb(channel_sessions) ->> 'archived_at' is null
          and status is distinct from $2
       returning id, status`,
      [s.name, nextStatus],
    );
    for (const row of rows) {
      fixed += 1;
      log.warn('watchdog: espelho de sessão reconciliado com o WAHA real', {
        channel_session_id: row.id,
        waha_session: s.name,
        status: nextStatus,
      });
    }
  }
  return fixed;
}

interface QueuedRow extends ChannelKnobsRow {
  id: string;
  organization_id: string;
  /** A limpeza do eco só procura na conversa da própria mensagem. */
  conversation_id: string;
  /** Ficha da mensagem: a regra do telefone extra parte dela. */
  contact_id: string | null;
  body: string | null;
  /** Quem escreveu: só 'ai' e 'system' respeitam o modo de teste do canal no reenvio. */
  sent_via: string;
  waha_session_name: string;
  wa_identity: string | null;
  wa_lid: string | null;
  phone_number: string | null;
  is_group: boolean;
  group_chat_id: string | null;
  /** por que ela esperava; reposto quando a linha volta à fila. */
  queued_reason: string | null;
  channel_session_id: string;
  /** Uma pessoa da equipe a escreveu (integração em nome dela): janela e posse não a barram. */
  de_pessoa: boolean;
  /** Responde a quem escreveu: lê a janela de resposta do canal, e não a de disparo. */
  resposta: boolean;
  locale: string | null;
}

/** O que a trava relê, no mesmo comando que a leva. */
interface LinhaTravada extends ChannelKnobsRow {
  metadata: unknown;
  phone_number: string | null;
  operante: boolean;
  is_blocked: boolean;
  pessoa_assumiu: boolean;
  ia_calada: boolean;
  tentativas: string | null;
  /** O trabalho que pediu o envio, só quando pode ser de uma retomada. */
  origem?: RetomadaDeOrigem | null;
}

/** Quantas vezes o provedor pode recusar o reenvio antes de a mensagem falhar. */
const MAX_TENTATIVAS = 3;
const CONTADOR_DE_TENTATIVAS = 'tentativas_de_reenvio';

/**
 * 4xx que fala do MOMENTO (sessão, ritmo, conflito), e não da mensagem: conta
 * tentativa. O resto dos 4xx seria recusado de novo do mesmo jeito.
 */
const RECUSA_PASSAGEIRA = new Set([408, 409, 422, 425, 429]);

/** Nas consultas abaixo `m` é a mensagem. O ledger usa o próprio id da mensagem como chave. */
const sqlVeioDoJob = (kinds: string): string => `exists (
  select 1 from send_ledger l
  join job_queue j on j.id = l.job_id and j.organization_id = l.organization_id
  where l.id = m.id and l.organization_id = m.organization_id and j.kind in (${kinds}))`;

/** Vem na própria trava: a mensagem que não é de retomada não paga consulta a mais. */
const SQL_ORIGEM = `(select jsonb_build_object('id', j.id, 'organization_id', j.organization_id,
    'contact_id', j.contact_id, 'kind', j.kind, 'payload', j.payload)
  from send_ledger l join job_queue j on j.id = l.job_id and j.organization_id = l.organization_id
 where l.id = m.id and l.organization_id = m.organization_id
   and (j.kind = 'approved_reply' or (j.kind = 'followup_turn' and j.payload->>'source' = 'reactivation')))`;

const SQL_DE_PESSOA = '(m.sent_on_behalf_of_user_id is not null or m.sent_by_user_id is not null)';

/** Os envios que leem `resposta_*`: `eTurnoDeResposta` (turno) e `approved-reply.ts`. */
const SQL_E_RESPOSTA = sqlVeioDoJob("'inbound_turn', 'case_reply_turn', 'approved_reply'");

/**
 * Uma pessoa assumiu DEPOIS de a mensagem entrar na fila, e a conversa segue com ela.
 * Assumir é o que `fn_interromper_turnos_ao_assumir` diz que é: `claim` ou `transfer`.
 * O rodízio não é, nem a transferência que o próprio agente pediu (`source_job_id`).
 * Resposta aprovada por pessoa e lembrete da agenda ficam de fora, como no envio
 * normal (`KINDS_DE_RESPOSTA_DA_IA` em `send-message.ts`).
 */
const SQL_PESSOA_ASSUMIU = `(not ${SQL_DE_PESSOA}
  and not ${sqlVeioDoJob("'approved_reply', 'transactional_delivery'")}
  and exists (
    select 1 from conversations v
    join conversation_assignment_events e on e.organization_id = v.organization_id and e.conversation_id = v.id
    where v.organization_id = m.organization_id and v.id = m.conversation_id
      and v.assignee_kind = 'user' and e.to_user_id = v.assigned_to_user_id
      and e.reason in ('claim', 'transfer') and e.source_job_id is null
      and e.created_at > m.created_at))`;

/**
 * O aviso que a própria passagem manda ("já estou chamando alguém") nasce ANTES dela,
 * porque a trava barraria o que viesse depois. O do turno é a posição 0 do ledger
 * (`SEQ_DO_AVISO`); o do CRM leva o autor que só o servidor grava (`aviso-ao-lead.ts`).
 */
const SQL_AVISO_DA_PASSAGEM = `(m.metadata->>'ai_actor_id' is not distinct from '${ATOR_DO_AVISO}'
  or exists (select 1 from send_ledger l
              where l.id = m.id and l.organization_id = m.organization_id and l.seq = 0))`;

/**
 * A IA foi calada DEPOIS de a mensagem entrar na fila: a releitura de `iaVetadaNoEnvio`,
 * só com o que é posterior à mensagem. `c` é o contato dela.
 *
 * O instante: `force_human` e o silêncio não guardam quando foram ligados. Os dois
 * caminhos de passagem carimbam `last_handoff_at` na mesma escrita do silêncio, e a
 * devolução limpa os dois juntos. "Pausar IA" carimba `bot_paused_at`, que some com o silêncio. Pessoa que respondeu depois (no CRM ou no celular) cala
 * esta mensagem mesmo com o silêncio já vencido: a resposta é velha. A linha do celular só
 * prova isso junto da pausa que ela grava (`pausarIaPorAtendimentoManual` carimba
 * `last_handoff_at`): sozinha, pode ser o eco desta mesma mensagem. Saudação automática do
 * aplicativo não é pessoa. `ai_opt_out` dispensa instante:
 * só gente o liga, e vale para sempre.
 */
const SQL_IA_CALADA = `(m.sent_via = 'ai' and not ${SQL_DE_PESSOA}
  and not ${sqlVeioDoJob("'approved_reply', 'transactional_delivery', 'operator_turn'")}
  and not ${SQL_AVISO_DA_PASSAGEM}
  and (c.ai_opt_out or exists (
    select 1 from conversations v
    where v.organization_id = m.organization_id and v.contact_id = m.contact_id
      and ((greatest(v.last_handoff_at, v.bot_paused_at) > m.created_at and (c.force_human or v.bot_silenced_until > now()))
        or exists (
          select 1 from messages h
          where h.organization_id = v.organization_id and h.conversation_id = v.id
            and h.direction = 'outbound' and h.created_at > m.created_at
            and (h.sent_by_user_id is not null or h.sent_on_behalf_of_user_id is not null
              or (h.sent_via = 'external_device' and ${sqlNaoEhRespostaAutomatica('h')}
                and (v.bot_silenced_until > now() or v.last_handoff_at > m.created_at))))))))`;

/**
 * O vigia só manda texto, e para um destino que ele saiba montar (`chatIdOf`). A linha sem
 * um dos dois não entra na seleção: `encerrarInenviaveis` cuida dela.
 */
const SQL_ENVIAVEL = `(m.body ~ '\\S' and exists (
  select 1 from conversations v
  join contacts c on c.organization_id = v.organization_id and c.id = m.contact_id
  where v.organization_id = m.organization_id and v.id = m.conversation_id
    and ((v.is_group and v.group_chat_id is not null) or c.phone_number is not null or c.wa_lid is not null
      or c.wa_identity like 'lid:%' or c.wa_identity like 'phone:+%'
      or exists (select 1 from contact_phones p
                  where p.organization_id = c.organization_id and p.contact_id = c.id))))`;

/** `null` = pode sair agora; senão, quando o horário de envio do canal abre. */
function aberturaQueFalta(m: QueuedRow, linha: ChannelKnobsRow, agora: Date): string | null {
  if (m.de_pessoa) return null;
  const { knobs } = knobsDaLinha(linha, m.organization_id, m.channel_session_id);
  const resposta = m.resposta === true;
  if (janelaDeEnvioAberta(agora, knobs, resposta)) return null;
  // Sem jitter: o valor igual a cada tique é o que evita regravar a linha.
  return proximaAberturaDaJanela(agora, knobs, resposta, () => 0).toISOString();
}

/**
 * Diz ao aviso de mensagem esquecida (`recover-stuck-messages`) que a faixa inteira
 * espera o horário do canal. Só ele lê: a janela é recalculada a cada tique, então
 * quem a abrir mais cedo não espera por este valor.
 */
async function anotarEsperaDaJanela(pool: pg.Pool, m: QueuedRow, abertura: string, log: Logger): Promise<void> {
  try {
    await pool.query(
      `update messages m set metadata = m.metadata || jsonb_build_object('${MARCA_DE_JANELA}', $4::text)
       where m.organization_id = $1 and m.channel_session_id = $2 and m.status = 'queued'
         and m.sent_via in ('ai', 'automation', 'system')
         and m.metadata->>'queued_reason' is not null and m.external_id is null
         and not ${SQL_DE_PESSOA} and ${SQL_E_RESPOSTA} = $3
         and m.metadata->>'${MARCA_DE_JANELA}' is distinct from $4::text`,
      [m.organization_id, m.channel_session_id, m.resposta === true, abertura],
    );
  } catch (err) {
    log.warn('watchdog: não consegui anotar a espera pelo horário de envio', {
      channel_session_id: m.channel_session_id,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}

/**
 * chatId do WAHA a partir da identidade do contato — MESMA REGRA de
 * `resolveWahaChatId` (lib/waha/send.ts), e as duas precisam continuar iguais:
 * este caminho reenvia o que aquele deixou preso, e divergir aqui faria o
 * redrive mandar a mensagem para um endereço diferente do envio original.
 *
 * `wa_lid` na frente pelo motivo da 0122: `wa_identity` é GERADA com o telefone
 * antes do lid, então o contato @lid que ganhou número passa a bater na linha do
 * `phone:` e a conversa mudaria de canal no reenvio.
 *
 * `ultimoRecebido` é o chat da última mensagem recebida, só quando a ficha tem
 * telefone extra (`ultimaRecebidaDaFicha`). Vem logo depois do grupo, como em
 * `resolveWahaChatId`: sem isso o reenvio sairia pelo principal.
 */
function chatIdOf(m: QueuedRow, ultimoRecebido: string | null | undefined): string | null {
  if (m.is_group && m.group_chat_id) return m.group_chat_id;
  if (ultimoRecebido) return ultimoRecebido;
  if (m.wa_lid) return `${m.wa_lid}@lid`;
  if (m.wa_identity?.startsWith('lid:')) return `${m.wa_identity.slice(4)}@lid`;
  if (m.wa_identity?.startsWith('phone:+')) return `${m.wa_identity.slice(7)}@c.us`;
  if (m.phone_number) return `${m.phone_number.replace('+', '')}@c.us`;
  return null;
}

/**
 * O chat da última mensagem RECEBIDA da conversa, quando a ficha tem telefone
 * extra. MESMA REGRA de `chatIdDaUltimaRecebida` (lib/waha/ultima-recebida.ts),
 * em SQL, porque este processo tem só o `pg` cru. Ficha sem extra devolve null
 * depois de UMA consulta barata e a regra de sempre segue.
 *
 * Qualquer erro vira `undefined` com `warn`: o reenvio não pode parar por isso, e quem
 * encerra a linha sem destino precisa separar "não há" de "não consegui ler".
 */
async function ultimaRecebidaDaFicha(
  pool: pg.Pool,
  m: QueuedRow,
  log: Logger,
): Promise<string | null | undefined> {
  if (m.is_group || !m.contact_id) return null;
  try {
    const { rows: extras } = await pool.query(
      `select 1 from contact_phones
       where organization_id = $1 and contact_id = $2
       limit 1`,
      [m.organization_id, m.contact_id],
    );
    if (extras.length === 0) return null;
    const { rows: recebidas } = await pool.query<{ external_id: string | null }>(
      `select external_id from messages
       where organization_id = $1 and conversation_id = $2
         and direction = 'inbound' and external_id is not null
       order by created_at desc
       limit 1`,
      [m.organization_id, m.conversation_id],
    );
    const externalId = recebidas[0]?.external_id;
    if (!externalId) return null;
    return chatIndividualDaMensagem(chatIdFromWaMessageId(externalId));
  } catch (err) {
    // Só a organização no log: o chat e o contato carregam telefone.
    log.warn('watchdog: endereço da última recebida indisponível; segue pela regra de hoje', {
      organization_id: m.organization_id,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
    return undefined;
  }
}

/**
 * Marca `sent` a mensagem que o WAHA acabou de aceitar.
 *
 * O id é gravado na FORMA CANÔNICA, a mesma que o eco grava
 * (`canonicalWahaExternalId`: a cauda em conversa individual, desde o #1855; o
 * id intacto em grupo): só assim o `unique (organization_id, external_id)`
 * enxerga a colisão e devolve `23505`. No NOWEB a resposta de envio já é a cauda e nada
 * muda; no WEBJS ela vem como `_serialized` e, gravada aqui, nunca colidia com
 * o eco — a segunda linha nascia sem que este tratamento chegasse a rodar.
 *
 * Devolve `true` quando o id NÃO pôde ser gravado porque o eco dela já o ocupa.
 * Antes, essa recusa caía no `catch` do laço como "erro transiente — mantida
 * queued", e o cliente recebia a mesma mensagem de novo a cada tick — a
 * armadilha medida na issue #196 do DeskcommCRM. Aqui a mensagem sai `sent` sem
 * o id, e quem o grava é `stampExternalIdAfterEcho`, depois que o eco sai.
 *
 * Qualquer outro erro sobe como antes: sem conseguir escrever no banco, não há
 * como marcar nada daqui.
 */
async function markRedriveSent(
  pool: pg.Pool,
  m: QueuedRow,
  externalId: string | null,
): Promise<boolean> {
  const canonico = externalId === null ? null : canonicalWahaExternalId(externalId);
  try {
    await pool.query(
      `update messages
       set status = 'sent', ack = 0,
           external_id = coalesce($2, external_id),
           metadata = metadata || '{"redrive":"watchdog"}'::jsonb
       where id = $1 and organization_id = $3 and status = 'queued'`,
      [m.id, canonico, m.organization_id],
    );
    return false;
  } catch (err) {
    if ((err as { code?: unknown }).code !== '23505') throw err;
    await pool.query(
      `update messages
       set status = 'sent', ack = 0,
           metadata = metadata || '{"redrive":"watchdog"}'::jsonb
       where id = $1 and organization_id = $2 and status = 'queued'`,
      [m.id, m.organization_id],
    );
    return true;
  }
}

/**
 * Apaga a linha que o webhook criou para o eco desta mensagem reenviada.
 *
 * O escopo é o mesmo, e deliberadamente estreito, da limpeza do envio normal:
 * mesma organização, mesma conversa, só o que veio do celular
 * (`external_device`) e nunca a própria linha. O id cru do WhatsApp pode colidir
 * entre mensagens diferentes; restringir à conversa mantém o estrago de uma
 * colisão no único lugar onde ela seria de fato esta mensagem.
 *
 * BLINDADO: a mensagem já saiu e já está `sent`. Não conseguir apagar deixa a
 * duplicata na tela, que é o mundo de antes desta função — deixar a exceção
 * subir faria o laço registrar como falha uma entrega que deu certo.
 */
async function removeRedriveEcho(
  pool: pg.Pool,
  m: QueuedRow,
  externalId: string,
  chatId: string,
  log: Logger,
): Promise<void> {
  try {
    await pool.query(
      `delete from messages
       where organization_id = $1
         and conversation_id = $2
         and sent_via = 'external_device'
         and external_id = any($3::text[])
         and id <> $4`,
      [m.organization_id, m.conversation_id, wahaEchoExternalIds(externalId, chatId), m.id],
    );
  } catch (err) {
    log.warn('watchdog: não consegui remover o eco da mensagem reenviada', {
      message_id: m.id,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}

/**
 * Grava o id que o eco ocupava, agora que o eco saiu.
 *
 * Sem o id, o `message.ack` do webhook nunca encontra a linha e a mensagem trava
 * em `sent`: sem entregue, sem lida. `external_id is null` garante que isto nunca
 * sobrescreve um id que outro caminho já gravou.
 *
 * A FORMA É A CANÔNICA (`canonicalWahaExternalId`) pela mesma razão do carimbo
 * do envio: é a string que o eco grava, e só gravando a MESMA string é que o
 * `unique (organization_id, external_id)` recusa uma segunda linha quando outro
 * eco entra aqui. No NOWEB o id do envio já era a cauda — nada muda; no WEBJS o
 * `_serialized` gravado aqui nunca colidia com o eco.
 *
 * BLINDADO pelo mesmo motivo de `removeRedriveEcho`. Se o eco não saiu (a remoção
 * falhou), o unique recusa de novo e a mensagem fica `sent` sem id: sem ack e com
 * a duplicata na tela — mas sem reenvio.
 */
async function stampExternalIdAfterEcho(
  pool: pg.Pool,
  m: QueuedRow,
  externalId: string,
  log: Logger,
): Promise<void> {
  try {
    await pool.query(
      `update messages set external_id = $2
       where id = $1 and organization_id = $3 and external_id is null`,
      [m.id, canonicalWahaExternalId(externalId), m.organization_id],
    );
  } catch (err) {
    log.warn('watchdog: mensagem reenviada ficou sem id — o eco ainda o ocupa', {
      message_id: m.id,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}

/**
 * Repõe o motivo na linha que este tique travou e NÃO mandou: o próximo a leva.
 * Falhar aqui a deixa sem motivo, e a Central de avisos a mostra.
 */
async function devolverAFila(pool: pg.Pool, m: QueuedRow, log: Logger, tentativas = 0): Promise<void> {
  try {
    await pool.query(
      `update messages set metadata = metadata || jsonb_build_object('queued_reason', $3::text)
         || case when $4::int > 0 then jsonb_build_object('${CONTADOR_DE_TENTATIVAS}', $4::int) else '{}'::jsonb end
       where id = $1 and organization_id = $2 and status = 'queued'`,
      [m.id, m.organization_id, m.queued_reason, tentativas],
    );
  } catch (err) {
    log.warn('watchdog: a mensagem não saiu e não voltou à fila — fica para a Central', {
      message_id: m.id,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}

async function encerrar(pool: pg.Pool, m: QueuedRow, codigo: string, motivo: string): Promise<void> {
  await pool.query(
    `update messages set status = 'failed', error_code = $3, error_message = $4
     where id = $1 and organization_id = $2 and status = 'queued'`,
    [m.id, m.organization_id, codigo, motivo],
  );
}

/**
 * O aviso de mensagem não enviada, o mesmo tipo que `recover-stuck-messages` abre. Um por
 * conversa enquanto estiver aberto. `false` = não consegui abrir.
 */
export async function avisarNaoEnviada(
  pool: pg.Pool,
  m: Pick<QueuedRow, 'id' | 'organization_id' | 'conversation_id' | 'locale'>,
  motivo: string,
  log: Logger,
): Promise<boolean> {
  const t = (texto: string): string => traduzir(texto, normalizarIdioma(m.locale));
  try {
    await insertInboxItem(
      pool,
      m.organization_id,
      {
        kind: 'message_send_stuck',
        severity: 'critical',
        title: t('Uma resposta ficou presa e não chegou ao cliente'),
        body: `${t(motivo)} ${t('Antes de escrever de novo, confira no aplicativo do canal se a mensagem não chegou ao cliente.')}`,
        refKind: 'conversation',
        refId: m.conversation_id,
      },
      'kind_ref_e_titulo',
    );
    return true;
  } catch (err) {
    log.error('a mensagem falhou e o aviso na Central não abriu', {
      message_id: m.id,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
    return false;
  }
}

/**
 * O WAHA não respondeu: a mensagem pode ter saído. A linha segue `queued` sem motivo, que
 * ninguém reenvia, e o aviso abre já: o `recover-stuck-messages` só olha as últimas 24 h,
 * e a que esperou o canal pode ser mais velha. A marca impede o segundo aviso, de lá; sem
 * o aviso aberto ela não é posta, e lá continua sendo a rede.
 */
async function avisarSemResposta(pool: pg.Pool, m: QueuedRow, log: Logger): Promise<void> {
  if (!(await avisarNaoEnviada(pool, m, fraseDaFalhaDeCanal('send_timeout') ?? '', log))) return;
  try {
    await pool.query(
      `update messages set metadata = metadata || '{"${MARCA_DE_AVISO}":true}'::jsonb
       where id = $1 and organization_id = $2 and status = 'queued'`,
      [m.id, m.organization_id],
    );
  } catch (err) {
    log.warn('watchdog: não consegui marcar a mensagem já avisada', {
      message_id: m.id,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}

/**
 * Encerra, com aviso, as que este vigia não tem como mandar (`SQL_ENVIAVEL`): ficavam
 * `queued` para sempre. A que tem job vivo fica: o replay dele passa pelo envio normal, que
 * sabe mandar arquivo.
 */
async function encerrarInenviaveis(pool: pg.Pool, cfg: WatchdogConfig, log: Logger): Promise<void> {
  const { rows } = await pool.query<Pick<QueuedRow, 'id' | 'organization_id' | 'conversation_id' | 'locale'> & { error_code: string }>(
    `with alvo as (
       select m.id, m.organization_id, m.body ~ '\\S' is true as tem_corpo
       from messages m
       join channel_sessions s on s.id = m.channel_session_id and s.organization_id = m.organization_id
       where m.sent_via in ('ai', 'automation', 'system') and m.status = 'queued'
         and s.status = 'WORKING' and s.waha_session_name is not null
         and m.metadata->>'queued_reason' is not null and m.external_id is null
         and m.created_at < now() - make_interval(secs => $1 / 1000.0)
         and ${SQL_ENVIAVEL} is not true
         and not exists (
           select 1 from send_ledger l
           join job_queue j on j.id = l.job_id and j.organization_id = l.organization_id
           where l.id = m.id and l.organization_id = m.organization_id and j.status in ('pending', 'running'))
       order by m.created_at limit $2
       for update of m skip locked
     )
     update messages m
        set status = 'failed',
            error_code = case when a.tem_corpo then 'missing_phone_number' else 'storage_sign_failed' end,
            error_message = case when a.tem_corpo then $3 else $4 end
       from alvo a join organizations o on o.id = a.organization_id
      where m.id = a.id and m.organization_id = a.organization_id and m.status = 'queued'
     returning m.id, m.organization_id, m.conversation_id, o.locale, m.error_code`,
    [
      cfg.redriveMinAgeMs,
      cfg.redriveBatchSize,
      fraseDaFalhaDeCanal('missing_phone_number'),
      fraseDaFalhaDeCanal('storage_sign_failed'),
    ],
  );
  for (const m of rows) {
    log.warn('watchdog: mensagem sem texto ou sem destino — encerrada', { message_id: m.id, error_code: m.error_code });
    await avisarNaoEnviada(pool, m, fraseDaFalhaDeCanal(m.error_code) ?? '', log);
  }
}

/** Erros de rede em que a conexão nem se abriu: o pedido não chegou ao WAHA. */
const SEM_CONEXAO = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
function pedidoNaoChegou(err: unknown): boolean {
  const causa: unknown = err instanceof Error ? err.cause : undefined;
  const code = typeof causa === 'object' && causa !== null && 'code' in causa ? causa.code : undefined;
  return typeof code === 'string' && SEM_CONEXAO.has(code);
}

/**
 * Reenvia mensagens AI presas em queued com sessão WORKING.
 *
 * `signal` é o do desligamento (#2823) e é OPCIONAL: sem ele o lote anda inteiro
 * como andava antes. Com ele, o laço PARA ENTRE itens — nunca cancela um envio
 * já iniciado. Um `fetch` em voo termina e grava o recibo (`markRedriveSent`);
 * o que é recusado é abrir o PRÓXIMO item com o processo já de saída, que era o
 * caminho para o lote inteiro segurar o shutdown.
 */
export async function redriveQueued(
  pool: pg.Pool,
  cfg: WatchdogConfig,
  log: Logger,
  signal?: AbortSignal,
): Promise<number> {
  const relogio = cfg.agora ?? ((): Date => new Date());
  // O contato bloqueado ENTRA na seleção: é a trava que o encerra. Fora daqui, a
  // linha dele ficaria `queued` para sempre.
  //
  // O teto vale por FAIXA (canal + tipo de envio), e o do lote é aplicado depois de
  // tirar as faixas de horário fechado: as presas de um canal não tomam a vez dos
  // outros. A que já falhou vai para o fim, para não segurar as novas.
  const { rows: candidatas } = await pool.query<QueuedRow>(
    `select m.id, m.organization_id, m.conversation_id, m.contact_id, m.body, m.sent_via, s.waha_session_name,
            c.wa_identity, c.wa_lid, c.phone_number, v.is_group, v.group_chat_id,
            m.metadata->>'queued_reason' as queued_reason,
            m.channel_session_id, m.de_pessoa, m.resposta, o.locale, ${COLUNAS_DOS_KNOBS}
     from (
       select f.*, row_number() over (
                partition by f.channel_session_id, f.de_pessoa, f.resposta
                order by f.ja_falhou, f.created_at) as vez
       from (
         select m.*, ${SQL_DE_PESSOA} as de_pessoa, ${SQL_E_RESPOSTA} as resposta,
                m.metadata->>'${CONTADOR_DE_TENTATIVAS}' is not null as ja_falhou
         from messages m
         join channel_sessions s on s.id = m.channel_session_id and s.organization_id = m.organization_id
         where m.sent_via in ('ai', 'automation', 'system') and m.status = 'queued'
           and s.status = 'WORKING'
           -- ─── Só as sessões que ESTE resgate consegue alcançar ───────────────
           --
           -- Este worker fala um transporte só, direto, e não resolve adapter: ele
           -- e processo separado, com pg cru, sem o seam. Sem este filtro a
           -- consulta trazia mensagem de QUALQUER canal e postava com
           -- session nula — a coluna e nula fora deste transporte. Na melhor
           -- hipótese o provedor recusa e a mensagem fica presa para sempre com um
           -- warn por tique; na pior, um envio sai pelo número errado.
           --
           -- Deixar de fora NÃO é resolver: é parar de fazer a coisa errada. Quem
           -- conta as que ficaram sem resgate é o bloco logo abaixo — silêncio aqui
           -- é o que fez este defeito durar.
           and s.waha_session_name is not null
           -- ─── Só a linha que ESPERA, nunca a que está saindo ─────────────────
           --
           -- O envio normal grava 'queued', chama o canal e só depois marca 'sent'.
           -- Sem motivo carimbado, a linha é um primeiro envio em voo, ou saiu e não
           -- foi marcada: reenviá-la é mandar duas vezes. Essa vai à Central de avisos
           -- (recover-stuck-messages). Com external_id o canal já a aceitou.
           and m.metadata->>'queued_reason' is not null
           and m.external_id is null
           and m.created_at < now() - make_interval(secs => $1 / 1000.0)
           and ${SQL_ENVIAVEL}
       ) f
     ) m
     join channel_sessions s on s.id = m.channel_session_id and s.organization_id = m.organization_id
     join conversations v on v.id = m.conversation_id and v.organization_id = m.organization_id
     join contacts c on c.id = m.contact_id and c.organization_id = m.organization_id
     join organizations o on o.id = m.organization_id
     left join channel_knobs k on k.organization_id = m.organization_id and k.channel_session_id = m.channel_session_id
     where m.vez <= $2
     order by m.ja_falhou, m.created_at`,
    [cfg.redriveMinAgeMs, cfg.redriveBatchSize],
  );
  const agora = relogio();
  const fechadas = new Map<string, { m: QueuedRow; abertura: string }>();
  const rows = candidatas
    .filter((m) => {
      const abertura = aberturaQueFalta(m, m, agora);
      if (abertura === null) return true;
      fechadas.set(`${m.channel_session_id}:${m.resposta === true}`, { m, abertura });
      return false;
    })
    .slice(0, cfg.redriveBatchSize);
  for (const { m, abertura } of fechadas.values()) await anotarEsperaDaJanela(pool, m, abertura, log);

  // As que este resgate NÃO alcança. Não são reenviadas daqui — enviar em dobro
  // é pior que não enviar, e este processo não tem como saber se o outro
  // caminho já mandou. O que elas não podem continuar sendo é INVISÍVEIS.
  const { rows: foraDoAlcance } = await pool.query<{ n: string }>(
    `select count(*)::text as n
     from messages m
     join channel_sessions s on s.id = m.channel_session_id
     where m.sent_via in ('ai', 'automation', 'system') and m.status = 'queued'
       and s.status = 'WORKING'
       and s.waha_session_name is null
       and m.created_at < now() - make_interval(secs => $1 / 1000.0)`,
    [cfg.redriveMinAgeMs],
  );
  const presas = Number(foraDoAlcance[0]?.n ?? '0');
  if (presas > 0) {
    log.warn('watchdog: mensagens presas em canal que este resgate não alcança', {
      quantidade: presas,
    });
  }

  let sent = 0;
  for (const m of rows) {
    // PARA ENTRE itens (#2823): o shutdown não pode herdar o lote inteiro, mas
    // também não se vira contra quem já saiu — quem está em voo termina e grava
    // o recibo; só o próximo item é recusado, e a mensagem recusada continua
    // `queued` para o tique do processo que subir depois.
    if (signal?.aborted) break;
    const ultimoRecebido = await ultimaRecebidaDaFicha(pool, m, log);
    const chatId = chatIdOf(m, ultimoRecebido);
    if (chatId === null || m.body === null) {
      // Só chega aqui a ficha com telefone extra e nenhuma mensagem recebida: a seleção já
      // tirou o resto. Encerrar é o que a tira do lote; sem conseguir ler, fica para a próxima.
      if (ultimoRecebido === undefined) continue;
      const motivo = fraseDaFalhaDeCanal('missing_phone_number') ?? '';
      await encerrar(pool, m, 'missing_phone_number', motivo);
      await avisarNaoEnviada(pool, m, motivo, log);
      log.warn('watchdog: queued sem destino — encerrada', { message_id: m.id });
      continue;
    }
    // `jaSaiu` separa os dois desfechos que o `catch` de baixo confundia: a
    // mensagem que nunca saiu (reenviar é certo) e a que JÁ chegou ao cliente
    // (reenviar é mandar duas vezes). Declarado FORA do `try` porque é lá que o
    // `catch` o lê — dentro, ele não existiria para o tratamento do erro, e foi
    // exatamente isso que o `pnpm typecheck` pegou na primeira versão deste
    // conserto (TS2304: Cannot find name 'jaSaiu').
    let jaSaiu = false;
    // Só quem TRAVOU devolve: repor o motivo numa linha que outro levou seria
    // armá-la para um segundo envio.
    let travou = false;
    // A partir do `fetch` o pedido pode ter chegado ao WAHA: a linha só volta à
    // fila com prova de que não chegou.
    let chamouProvedor = false;
    try {
      // A lista pode mudar enquanto a mensagem espera ou entre itens do lote.
      // Este redrive fala direto com o WAHA, portanto também precisa da guarda
      // do sink. Falha de leitura cai no catch e NÃO envia.
      const { rows: acesso } = await pool.query<LinhaTravada>(
        // A TRAVA: tirar o motivo É o claim, atômico no UPDATE; o outro vigia (ou o
        // replay do handler) lê zero linhas e segue. Não passa por `sending`: o
        // `recover-stuck-messages` falha `sending` pela idade de `created_at`, e a
        // linha que esperou o canal já nasce velha.
        `with travada as (
           update messages m set metadata = m.metadata - 'queued_reason' - '${MARCA_DE_JANELA}'
           where m.id = $1 and m.organization_id = $2 and m.status = 'queued'
             and m.external_id is null and m.metadata->>'queued_reason' is not null
           returning m.id, m.organization_id, m.channel_session_id, m.contact_id, m.conversation_id,
                     m.created_at, m.sent_via, m.sent_by_user_id, m.sent_on_behalf_of_user_id, m.metadata
         )
         select s.metadata, c.phone_number, public.fn_org_operante(m.organization_id) as operante,
                c.is_blocked, ${SQL_PESSOA_ASSUMIU} as pessoa_assumiu,
                ${SQL_IA_CALADA} as ia_calada, ${SQL_ORIGEM} as origem,
                m.metadata->>'${CONTADOR_DE_TENTATIVAS}' as tentativas, ${COLUNAS_DOS_KNOBS}
         from travada m
         join channel_sessions s on s.id = m.channel_session_id and s.organization_id = m.organization_id
         join contacts c on c.id = m.contact_id and c.organization_id = m.organization_id
         join organizations o on o.id = m.organization_id
         left join channel_knobs k on k.organization_id = m.organization_id and k.channel_session_id = m.channel_session_id`,
        [m.id, m.organization_id],
      );
      // ABORT DURANTE a espera de elegibilidade (#2823): a releitura terminou e
      // NADA foi enviado ainda, então parar aqui não larga envio no meio — é a
      // mesma "para entre itens", no ponto em que o item ainda é barato de
      // recusar. Sem esta linha o `fetch` de baixo rodava com o processo já de
      // saída, e o lote continuaria até o fim.
      travou = acesso.length > 0;
      if (signal?.aborted) {
        if (travou) await devolverAFila(pool, m, log);
        break;
      }
      const atual = acesso[0];
      if (!atual) continue;
      // Organização parada não fala: o resgate direto ao WAHA não pode ser a
      // porta dos fundos da suspensão. Mesmo desfecho que a suspensão grava.
      if (atual.operante !== true) {
        await pool.query(
          `update messages set status = 'failed', error_code = 'org_suspensa',
             error_message = 'Envio automático bloqueado: a organização está suspensa.'
           where id = $1 and organization_id = $2 and status = 'queued'`,
          [m.id, m.organization_id],
        );
        log.info('watchdog: reenvio bloqueado — organização não operante', { message_id: m.id });
        continue;
      }
      if (atual.is_blocked) {
        await encerrar(pool, m, 'contato_bloqueado', 'Contato bloqueou o atendimento.');
        log.info('watchdog: reenvio bloqueado — contato bloqueado', { message_id: m.id });
        continue;
      }
      if (atual.pessoa_assumiu || atual.ia_calada) {
        await encerrar(pool, m, MOTIVO_PESSOA_ASSUMIU_A_CONVERSA, 'Encerrado porque uma pessoa assumiu a conversa');
        log.info('watchdog: reenvio bloqueado — uma pessoa assumiu a conversa', { message_id: m.id });
        continue;
      }
      // Retomada (ou a sugestão dela) cujo negócio fechou na espera. Sem conseguir ler, cai
      // no catch como as outras releituras: não sai agora, volta à fila, e o lote segue.
      if (atual.origem && (await encerrarMensagemRetidaSemNegocio(pool, m.id, atual.origem, log))) {
        log.info('watchdog: reenvio bloqueado — o negócio da retomada não está mais aberto', { message_id: m.id });
        continue;
      }
      // Canal PAUSADO pelo operador: a fila de antes da pausa não sai por aqui.
      // `failed` e não `queued`, o mesmo desfecho que o `messages/_handler`
      // grava: deixá-la na fila faria o resgate mandar tudo de uma vez quando o
      // operador retomasse o canal.
      if (canalDesativado(atual.metadata)) {
        await pool.query(
          `update messages set status = 'failed', error_code = 'channel_disabled',
             error_message = 'Este canal está desativado. Reative-o na Central de Conexões para voltar a enviar.'
           where id = $1 and organization_id = $2 and status = 'queued'`,
          [m.id, m.organization_id],
        );
        log.info('watchdog: reenvio bloqueado — canal pausado', { message_id: m.id });
        continue;
      }
      // Só a IA e a chave da organização respeitam o modo de teste; automação e campanha seguem.
      // A lista vale para o número que RECEBE (`chatId`), não para o principal da ficha.
      const telefoneConferido = ultimoRecebido
        ? telefoneDoDestino(ultimoRecebido, { phoneNumber: atual.phone_number, waLid: m.wa_lid })
        : atual.phone_number;
      if (
        releituraDoModoDeTesteAlcanca(m.sent_via as OrigemDoEnvio) &&
        preGoLiveAtivo(atual.metadata) &&
        !numeroPodeTestar(telefoneConferido ?? '', lerNumerosDeTeste(atual.metadata))
      ) {
        await pool.query(
          `update messages set status = 'failed', error_code = 'pre_go_live',
             error_message = 'Envio automático bloqueado pelo modo de teste do canal.'
           where id = $1 and organization_id = $2 and status = 'queued'`,
          [m.id, m.organization_id],
        );
        log.info('watchdog: reenvio bloqueado pelo modo de teste', { message_id: m.id });
        continue;
      }
      // O horário pode ter fechado entre a seleção e a vez desta linha no lote.
      if (aberturaQueFalta(m, atual, relogio()) !== null) {
        await devolverAFila(pool, m, log);
        continue;
      }
      chamouProvedor = true;
      const res = await buscarNoWaha(`${cfg.wahaBaseUrl}/api/sendText`, {
        method: 'POST',
        headers: { 'X-Api-Key': cfg.wahaApiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: m.waha_session_name, chatId, text: m.body }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        // 502/504: o gateway pode ter repassado o pedido e perdido a resposta.
        if (res.status === 502 || res.status === 504) {
          log.warn('watchdog: redrive sem resposta do WAHA — pode ter saído, fica para a Central', {
            message_id: m.id,
            status_code: res.status,
          });
          await avisarSemResposta(pool, m, log);
          continue;
        }
        const permanente = res.status >= 400 && res.status < 500 && !RECUSA_PASSAGEIRA.has(res.status);
        // O metadata aceita chave de quem integra: valor estranho conta como 0.
        const tentativas = (Number(atual.tentativas) || 0) + 1;
        if (!permanente && tentativas < MAX_TENTATIVAS) {
          log.warn('watchdog: redrive falhou no WAHA — mantida queued para o próximo tick', {
            message_id: m.id,
            status_code: res.status,
            tentativas,
          });
          await devolverAFila(pool, m, log, tentativas);
          continue;
        }
        const motivo = fraseDaFalhaDeCanal('waha_error') ?? '';
        await encerrar(pool, m, 'waha_error', motivo);
        log.warn('watchdog: redrive desistiu — mensagem marcada como falha', {
          message_id: m.id,
          status_code: res.status,
          tentativas,
        });
        await avisarNaoEnviada(pool, m, motivo, log);
        continue;
      }
      jaSaiu = true;
      const data = (await res.json().catch(() => null)) as unknown;
      const externalId = parseWahaMessageId(data);
      // Daqui em diante a mensagem JÁ SAIU para o cliente. Devolvê-la a `queued`
      // é o pior desfecho possível: o `catch` de baixo a trata como falha
      // transiente e o próximo tick a manda de novo — a cada tick, sem limite.
      const idTakenByEcho = await markRedriveSent(pool, m, externalId);
      if (externalId !== null) {
        // O eco desta mensagem pode ter chegado pelo webhook ANTES de a linha
        // acima gravar o id: não casou com nada e virou uma segunda linha com a
        // mesma frase. Mesma limpeza que o envio normal faz
        // (`removerEcoDoProprioEnvio` em `app/api/v1/messages/_handler.ts`), com
        // a mesma lista de ids.
        await removeRedriveEcho(pool, m, externalId, chatId, log);
        if (idTakenByEcho) await stampExternalIdAfterEcho(pool, m, externalId, log);
      }
      sent += 1;
      log.info('watchdog: mensagem presa reenviada', { message_id: m.id, has_external_id: externalId !== null });
    } catch (err) {
      const erro = (err instanceof Error ? err.message : String(err)).slice(0, 120);
      if (jaSaiu) {
        // O comentário acima promete que a mensagem que já saiu não volta para
        // `queued`. A promessa vale para o `23505` (tratado em
        // `markRedriveSent`) e NÃO vale para qualquer outra falha de banco: ali
        // a linha continua `queued`, já sem o motivo: nenhum tick a reenvia, e a
        // Central de avisos a mostra como parada. Não é transiente, então o nível
        // é o de erro.
        log.error('watchdog: a mensagem SAIU para o cliente e o banco não registrou — fica para a Central', {
          message_id: m.id,
          error: erro,
        });
      } else if (chamouProvedor && !pedidoNaoChegou(err)) {
        // Timeout ou conexão cortada: o WAHA pode ter recebido. Sem o motivo a
        // linha não volta ao vigia.
        log.warn('watchdog: redrive sem resposta do WAHA — pode ter saído, fica para a Central', {
          message_id: m.id,
          error: erro,
        });
        await avisarSemResposta(pool, m, log);
      } else {
        log.warn('watchdog: redrive com erro transiente — mantida queued', {
          message_id: m.id,
          error: erro,
        });
        if (travou) await devolverAFila(pool, m, log);
      }
    }
    // Espaçamento anti-rajada entre reenvios. ABORTÁVEL (#2823): dormir o
    // intervalo inteiro com o processo já de saída é o shutdown herdando o ritmo
    // do anti-rajada. O ouvinte é REMOVIDO no fim de cada espera, como no laço do
    // drain — sem isso cada item deixa um ouvinte morto no mesmo signal.
    await new Promise<void>((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const finish = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, cfg.redriveSpacingMs + Math.random() * cfg.redriveSpacingMs);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }
  if (!signal?.aborted) await encerrarInenviaveis(pool, cfg, log);
  return sent;
}

/** Loop do watchdog — reconcilia e redrive a cada tick; erro nunca derruba o worker. */
export async function runSessionWatchdogLoop(
  pool: pg.Pool,
  cfg: WatchdogConfig,
  log: Logger,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const fixed = await reconcileSessions(pool, cfg, log);
      // (a) o abort pode ter chegado DURANTE o tick: sem esta linha o redrive
      // abaixo abriria um lote NOVO com o processo já de saída.
      if (signal.aborted) break;
      const redriven = await redriveQueued(pool, cfg, log, signal);
      if (fixed + redriven > 0) {
        log.info('watchdog: tick com ação', { reconciled: fixed, redriven });
      }
    } catch (err) {
      log.error('watchdog: tick falhou', {
        error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
      });
    }
    // (a) DEPOIS de cada await e ANTES da espera (#2823): o `addEventListener`
    // de um signal JÁ abortado nunca dispara (o `abort` aconteceu antes), então
    // entrar aqui com o sinal dado faria o laço dormir os 60 s do tick — e o
    // `shutdown` do worker espera este promise ANTES de começar o próprio prazo,
    // herdando o atraso inteiro no `docker stop`.
    if (signal.aborted) break;
    await new Promise<void>((resolve) => {
      // O ouvinte é REMOVIDO no fim de cada espera, como no laço do drain: sem
      // isso um worker de dias acumula um ouvinte morto por tick no mesmo
      // AbortSignal — vazamento que não aparece como erro, só como memória.
      const finish = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, cfg.intervalMs);
      signal.addEventListener('abort', finish, { once: true });
    });
  }
}
