/**
 * O contato que escreve para DOIS números da empresa (oficial #5926(a)).
 *
 * Cada número é uma conversa, e o turno responde em uma conversa só. Enquanto a
 * carona da rajada era por contato, a mensagem do segundo número entrava no job
 * do primeiro: o evento virava `done` e ninguém respondia no segundo.
 *
 * A fila deste dublê guarda os jobs que o dreno enfileira e responde à consulta
 * da carona com o que o SQL REAL pede: sem o filtro por conversa no texto da
 * consulta, ela devolve o job de qualquer conversa do contato, como o Postgres.
 */
import { expect, it, vi } from 'vitest';
import type pg from 'pg';

import { drainTick } from './drain';

vi.mock('@/lib/event-log/sinal-de-trabalho', () => ({ acordarLacoDeEventLog: vi.fn() }));

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
const knobs = {
  batchSize: 10,
  intervalMs: 0,
  idleIntervalMs: 0,
  debounceMs: 8_000,
  debounceMaxMs: 45_000,
  reapTimeoutMs: 60_000,
};

const CONTATO = '22222222-2222-4222-8222-222222222222';
const CONVERSA_1 = '11111111-1111-4111-8111-111111111111';
const CONVERSA_2 = '11111111-1111-4111-8111-222222222222';

interface JobNaFila {
  id: string;
  contato: string;
  payload: Record<string, unknown>;
  created_at: Date;
  run_after: Date;
}

function bancada(jobs: JobNaFila[] = []) {
  let eventos: unknown[] = [];
  let sequencia = 0;
  const concluidos: string[] = [];

  const query = vi.fn(async (sql: string, p: unknown[] = []) => {
    if (sql.includes('returning e.id')) {
      const rows = eventos;
      eventos = [];
      return { rows };
    }
    if (sql.includes('ai_dispatch_mode')) return { rows: [{ mode: null, status: 'active' }] };
    if (sql.includes('is_group')) return { rows: [{ is_group: false }] };
    if (sql.includes('tem_agente')) return { rows: [{ tem_agente: true, tem_roteador: false }] };
    if (sql.includes('select id, payload, created_at, run_after from job_queue')) {
      const filtraConversa = sql.includes("payload->>'conversation_id' = $4");
      return {
        rows: jobs
          .filter((j) => j.contato === p[1])
          .filter((j) => !filtraConversa || j.payload.conversation_id === p[3])
          .slice(0, 1),
      };
    }
    if (sql.includes('update job_queue set run_after')) {
      const job = jobs.find((j) => j.id === p[0]);
      if (job) job.run_after = new Date(String(p[1]));
      return { rows: [] };
    }
    if (sql.includes('insert into job_queue')) {
      const job: JobNaFila = {
        id: `job-${++sequencia}`,
        contato: String(p[1]),
        payload: p[4] as Record<string, unknown>,
        created_at: new Date(),
        run_after: (p[6] as Date | null) ?? new Date(),
      };
      jobs.push(job);
      return { rows: [job] };
    }
    if (sql.includes("status = 'done'")) concluidos.push(sql);
    return { rows: [] };
  });

  /** Uma mensagem do contato chega nesta conversa e o dreno roda. */
  const chega = async (conversa: string): Promise<void> => {
    eventos = [
      {
        id: `evento-${Math.random()}`,
        organization_id: 'org1',
        attempts: 1,
        created_at: new Date().toISOString(),
        payload: {
          conversation_id: conversa,
          contact_id: CONTATO,
          channel_session_id: '33333333-3333-4333-8333-333333333333',
          inbound_message_id: '44444444-4444-4444-8444-444444444444',
        },
      },
    ];
    await drainTick({ query } as unknown as pg.Pool, knobs, log);
  };

  return { jobs, chega, concluidos, conversas: () => jobs.map((j) => j.payload.conversation_id) };
}

it('mensagens em dois números do mesmo contato geram DOIS turnos, um por conversa', async () => {
  const b = bancada();
  await b.chega(CONVERSA_1);
  const horarioDoPrimeiro = b.jobs[0]?.run_after.getTime();
  await b.chega(CONVERSA_2);

  expect(b.conversas()).toEqual([CONVERSA_1, CONVERSA_2]);
  expect(b.jobs[0]?.run_after.getTime(), 'a janela do número 1 não anda pelo número 2').toBe(
    horarioDoPrimeiro,
  );
  expect(b.concluidos.length, 'os dois eventos foram concluídos').toBe(2);
});

it('mensagens seguidas na MESMA conversa continuam virando um turno só', async () => {
  const b = bancada();
  await b.chega(CONVERSA_1);
  await b.chega(CONVERSA_1);
  await b.chega(CONVERSA_1);

  expect(b.conversas()).toEqual([CONVERSA_1]);
});

it('job que já estava na fila antes da atualização segue recebendo a carona da conversa dele', async () => {
  // O payload que o dreno já gravava antes desta mudança (nenhuma chave nova).
  const antigo: JobNaFila = {
    id: 'job-antigo',
    contato: CONTATO,
    payload: {
      conversation_id: CONVERSA_1,
      contact_id: CONTATO,
      channel_session_id: '33333333-3333-4333-8333-333333333333',
      inbound_message_id: '55555555-5555-4555-8555-555555555555',
      crm_event_id: 'evento-antigo',
    },
    created_at: new Date(),
    run_after: new Date(Date.now() + 8_000),
  };
  const b = bancada([antigo]);
  await b.chega(CONVERSA_1);

  expect(b.jobs.map((j) => j.id)).toEqual(['job-antigo']);
});

it('job sem conversa no payload não recebe carona: a mensagem ganha turno próprio', async () => {
  const b = bancada([
    {
      id: 'job-sem-conversa',
      contato: CONTATO,
      payload: {},
      created_at: new Date(),
      run_after: new Date(Date.now() + 8_000),
    },
  ]);
  await b.chega(CONVERSA_1);

  expect(b.conversas()).toEqual([undefined, CONVERSA_1]);
});
