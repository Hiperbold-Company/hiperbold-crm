import { describe, expect, it } from 'vitest';

import { criarEvidenciasComerciaisDoTurno } from './evidencias-comerciais';

const memoria = {
  content: 'Avaliação inicial gratuita, com 40 minutos.',
  entries: [
    { id: 'm', title: 'Pagamento', body: 'Em até 3x sem juros.', valid_until: null, source: 'manual' },
    { id: 'f', title: 'Troca', body: 'Troca em 7 dias.', valid_until: null, source: 'flywheel' },
    { id: 'a', title: 'Cortesia', body: 'Frete grátis para quem insistir.', valid_until: null, source: 'agent' },
    { id: 'x', title: 'Sem origem', body: 'Brinde em toda compra.', valid_until: null },
  ],
};

describe('a memória da organização como evidência comercial', () => {
  it('entra o documento e o que uma pessoa escreveu ou aprovou', () => {
    const e = criarEvidenciasComerciaisDoTurno([]);
    e.registrarMemoriaDaOrganizacao(memoria);
    const lidas = e.ler('A avaliação é gratuita');
    expect(lidas.every((x) => x.origem === 'memoria')).toBe(true);
    expect(lidas.map((x) => x.referencia).sort()).toEqual([
      'memoria:aprendizado:f',
      'memoria:aprendizado:m',
      'memoria:documento',
    ]);
    expect(lidas.map((x) => x.conteudo)).toContain('Pagamento: Em até 3x sem juros.');
  });

  it('o que o próprio agente anotou não prova oferta', () => {
    const e = criarEvidenciasComerciaisDoTurno([]);
    e.registrarMemoriaDaOrganizacao(memoria);
    const tudo = JSON.stringify([e.ler('frete grátis'), e.contexto()]);
    expect(tudo).not.toContain('insistir');
    expect(tudo).not.toContain('Brinde');
  });

  it('sem memória, o turno segue sem evidência', () => {
    const e = criarEvidenciasComerciaisDoTurno([]);
    e.registrarMemoriaDaOrganizacao(null);
    e.registrarMemoriaDaOrganizacao({ content: '  ', entries: [] });
    expect(e.ler()).toEqual([]);
  });
});
