import { describe, expect, it } from 'vitest';

import { midiasDoTurnoNativo } from './midias-do-turno';

const foto = (id: string) => ({
  id,
  direction: 'inbound',
  type: 'image',
  media_storage_path: `org/${id}.jpg`,
  media_mime: 'image/jpeg',
});
const texto = (direction = 'inbound') => ({ id: 't', direction, type: 'text' });
const audio = { id: 'a', direction: 'inbound', type: 'audio', media_storage_path: 'org/a.ogg', media_mime: 'audio/ogg' };
const ids = (ms: { id: string }[]) => ms.map((m) => m.id);

describe('as mídias que o agente lê no turno', () => {
  it('frente e verso em sequência vão os dois, na ordem de chegada', () => {
    expect(ids(midiasDoTurnoNativo([foto('frente'), foto('verso')]))).toEqual(['frente', 'verso']);
  });

  it('três fotos: ficam as duas mais recentes', () => {
    expect(ids(midiasDoTurnoNativo([foto('1'), foto('2'), foto('3')]))).toEqual(['2', '3']);
  });

  it('pedir mais que o teto não passa do teto', () => {
    expect(midiasDoTurnoNativo([foto('1'), foto('2'), foto('3')], 9)).toHaveLength(2);
  });

  it('texto depois da foto encerra o lote: a foto antiga não volta', () => {
    expect(midiasDoTurnoNativo([foto('1'), texto()])).toEqual([]);
  });

  it('a resposta do agente encerra o lote', () => {
    expect(ids(midiasDoTurnoNativo([foto('antiga'), texto('outbound'), foto('nova')]))).toEqual(['nova']);
  });

  it('áudio no meio não ocupa vaga', () => {
    expect(ids(midiasDoTurnoNativo([foto('frente'), audio, foto('verso')]))).toEqual(['frente', 'verso']);
  });
});
