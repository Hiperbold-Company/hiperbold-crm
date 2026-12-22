import { describe, expect, it } from 'vitest';

import { avisarJanelaFechada } from './aviso-de-janela';

const INPUT = {
  tenantId: '22222222-2222-4222-8222-222222222222',
  channelSessionId: '33333333-3333-4333-8333-333333333333',
  abertura: new Date('2026-08-31T10:00:00.000Z'),
  janela: '7h-22h',
  timezone: 'America/Sao_Paulo',
  domingoDesligado: false,
};

const bancoQueFalha = (code: string) => ({
  query: async () => {
    throw Object.assign(new Error('falha do banco'), { code });
  },
});

describe('avisarJanelaFechada: corrida no índice único', () => {
  it('23505 é "já havia aviso", não erro', async () => {
    await expect(avisarJanelaFechada(bancoQueFalha('23505') as never, INPUT)).resolves.toBe(0);
  });

  it('outro erro do banco continua subindo', async () => {
    await expect(avisarJanelaFechada(bancoQueFalha('23514') as never, INPUT)).rejects.toThrow('falha do banco');
  });
});
