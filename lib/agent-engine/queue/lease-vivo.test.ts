import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Logger } from '../obs/logger';

import { batidaDoJob, comLeaseVivo } from './lease-vivo';

const LEASE = 600_000;

function logFalso() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
}

/** Um handler que só termina quando o teste manda. */
function handlerPreso<T>() {
  let termina!: (valor: T) => void;
  let falha!: (erro: Error) => void;
  const promessa = new Promise<T>((resolve, reject) => {
    termina = resolve;
    falha = reject;
  });
  return { executar: () => promessa, termina, falha };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('comLeaseVivo', () => {
  it('renova enquanto o handler roda e não deixa timer vivo quando ele termina', async () => {
    const renovar = vi.fn(async () => true);
    const h = handlerPreso<string>();
    const turno = comLeaseVivo({ renovar, intervaloMs: 200_000, log: logFalso() }, h.executar);

    await vi.advanceTimersByTimeAsync(700_000);
    expect(renovar).toHaveBeenCalledTimes(3);

    h.termina('ok');
    await expect(turno).resolves.toBe('ok');
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(700_000);
    expect(renovar).toHaveBeenCalledTimes(3);
  });

  it('o erro do handler atravessa e o timer também é desligado', async () => {
    const h = handlerPreso<string>();
    const turno = comLeaseVivo(
      { renovar: async () => true, intervaloMs: 200_000, log: logFalso() },
      h.executar,
    );
    h.falha(new Error('falhou dentro'));
    await expect(turno).rejects.toThrow('falhou dentro');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('posse perdida encerra a batida; o handler segue até o fim', async () => {
    const renovar = vi.fn(async () => false);
    const log = logFalso();
    const h = handlerPreso<string>();
    const turno = comLeaseVivo({ renovar, intervaloMs: 10, log, jobId: 'j2' }, h.executar);

    await vi.advanceTimersByTimeAsync(100);
    expect(renovar).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(log.warn).toHaveBeenCalled();

    h.termina('terminou');
    await expect(turno).resolves.toBe('terminou');
  });

  it('batida que falha não derruba o turno, e a seguinte tenta de novo', async () => {
    const renovar = vi.fn(async () => true).mockRejectedValueOnce(new Error('banco fora'));
    const log = logFalso();
    const h = handlerPreso<string>();
    const turno = comLeaseVivo({ renovar, intervaloMs: 10, log }, h.executar);

    await vi.advanceTimersByTimeAsync(25);
    expect(renovar).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledTimes(1);
    h.termina('ok');
    await expect(turno).resolves.toBe('ok');
  });

  it('batida lenta não empilha outra', async () => {
    const renovar = vi.fn(() => new Promise<boolean>(() => undefined));
    const h = handlerPreso<string>();
    const turno = comLeaseVivo({ renovar, intervaloMs: 10, log: logFalso() }, h.executar);
    await vi.advanceTimersByTimeAsync(100);
    expect(renovar).toHaveBeenCalledTimes(1);
    h.termina('ok');
    await turno;
  });

  it('para no teto: handler travado não segura a posse para sempre', async () => {
    const renovar = vi.fn(async () => true);
    const log = logFalso();
    const h = handlerPreso<string>();
    const turno = comLeaseVivo(
      { renovar, intervaloMs: LEASE / 3, tetoMs: 3 * LEASE, log, jobId: 'j3' },
      h.executar,
    );

    await vi.advanceTimersByTimeAsync(3 * LEASE);
    // Batidas aos 200…1600 s; a dos 1800 s esbarra no teto.
    expect(renovar).toHaveBeenCalledTimes(8);
    expect(vi.getTimerCount()).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('teto'),
      expect.objectContaining({ job_id: 'j3', teto_ms: 3 * LEASE }),
    );
    h.termina('ok');
    await turno;
  });
});

describe('batidaDoJob (a fiação do worker)', () => {
  const job = {
    id: 'j1',
    kind: 'inbound_turn' as const,
    locked_by: 'worker-A',
    claim_acquired_at: '2026-12-21 10:00:00.123456+00',
  };

  it('turno de resposta: bate a cada terço do prazo, com o carimbo desta aquisição', async () => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 1 }));
    const deps = batidaDoJob({ query } as never, job, LEASE, logFalso());

    expect(deps).toMatchObject({ intervaloMs: LEASE / 3, tetoMs: 3 * LEASE, jobId: 'j1' });
    await expect(deps!.renovar()).resolves.toBe(true);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('locked_at = $3::timestamptz'), [
      'j1',
      'worker-A',
      '2026-12-21 10:00:00.123456+00',
    ]);
  });

  it('sem carimbo de aquisição, ou em outro tipo de job, não há batida', () => {
    const db = { query: vi.fn() } as never;
    expect(batidaDoJob(db, { ...job, claim_acquired_at: undefined }, LEASE, logFalso())).toBeNull();
    expect(batidaDoJob(db, { ...job, kind: 'followup_turn' }, LEASE, logFalso())).toBeNull();
  });
});
