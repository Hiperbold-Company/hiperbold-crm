import { describe, expect, it, vi } from 'vitest';

import { openCase } from './human-cases';

/**
 * A abertura do caso pede a trava da conversa ANTES do INSERT, na mesma transação. A
 * prova de que duas aberturas simultâneas viram um caso só é de
 * `tests/invariants/human-cases.test.ts` (Postgres real).
 */
function banco(falhaNoInsert = false) {
  const ordem: string[] = [];
  const release = vi.fn();
  const query = vi.fn(async (sql: string) => {
    if (sql === 'begin' || sql === 'commit' || sql === 'rollback') ordem.push(sql);
    else if (sql.includes('pg_advisory_xact_lock')) ordem.push('trava');
    else if (sql.includes('insert into agent_cases')) {
      ordem.push('insert');
      if (falhaNoInsert) throw new Error('banco fora');
      return { rows: [{ case_id: 'caso-1' }] };
    }
    return { rows: [] };
  });
  return { ordem, release, pool: { query, connect: async () => ({ query, release }) } as never };
}

const IDS = { tenantId: 'org', conversationId: 'conversa' };
const ENTRADA = { title: 'Pedido', summary: 'O cliente quer uma pessoa.', blocker: 'Só a equipe resolve.' };

describe('openCase', () => {
  it('trava a conversa antes de gravar e confirma no fim', async () => {
    const b = banco();
    expect(await openCase(b.pool, IDS, ENTRADA)).toMatchObject({ ok: true, caseId: 'caso-1' });
    expect(b.ordem.slice(0, 4)).toEqual(['begin', 'trava', 'insert', 'commit']);
    expect(b.release).toHaveBeenCalledTimes(1);
    expect(b.release).toHaveBeenCalledWith(undefined);
  });

  it('erro no meio desfaz a transação, sobe e não devolve a conexão quebrada', async () => {
    const b = banco(true);
    await expect(openCase(b.pool, IDS, ENTRADA)).rejects.toThrow('banco fora');
    expect(b.ordem).toEqual(['begin', 'trava', 'insert', 'rollback']);
    expect(b.release.mock.calls[0]![0]).toBeInstanceOf(Error);
  });
});
