/**
 * QUEM ENTRA NA RODADA quando a fila de roteamento não cabe nela.
 *
 * Escolher só pelos pedidos mais antigos deixa de funcionar quando pedidos
 * voltam para a fila sem envelhecer: a conversa sem atendente disponível é
 * reavaliada a cada minuto (depois, a cada 15) e conserva o `created_at`
 * original. Com um lote de 100 por minuto, a fila de UMA empresa sem ninguém no
 * horário ocupa todas as vagas, e a conversa que chegou agora (dela ou de outra
 * empresa) não é lida.
 *
 * Por isso a rodada cheia intercala três ordens da MESMA fila, uma vaga de cada
 * vez: quem mexeu por último, quem foi criado primeiro e quem venceu primeiro.
 * Pedido que aparece em mais de uma ordem ocupa uma vaga só, e a ordem que
 * acabar cede as vagas às outras.
 *
 * `fase` diz qual ordem abre a rodada. Ela gira a cada minuto para que nenhuma
 * das três dependa de o tempo da rodada alcançar a segunda vaga.
 */
export function intercalarFilas<T extends { id: string }>(
  filas: ReadonlyArray<ReadonlyArray<T>>,
  limite: number,
  fase = 0,
): T[] {
  const escolhidos = new Map<string, T>();
  const cursores = filas.map((fila) => fila[Symbol.iterator]());
  const esgotadas = new Set<number>();

  for (let vez = fase; escolhidos.size < limite && esgotadas.size < filas.length; vez += 1) {
    const i = vez % filas.length;
    if (esgotadas.has(i)) continue;
    let proximo = cursores[i]!.next();
    while (!proximo.done && escolhidos.has(proximo.value.id)) proximo = cursores[i]!.next();
    if (proximo.done) esgotadas.add(i);
    else escolhidos.set(proximo.value.id, proximo.value);
  }
  return [...escolhidos.values()];
}

/**
 * A ORDEM DA RODADA quando a fila coube no lote, mas o tempo pode não alcançar
 * todos. Pela chegada, o corte cairia sempre em quem chegou por último, enquanto
 * os pedidos sem atendente voltam a cada minuto e tomam o tempo de novo.
 *
 * Uma vaga para quem nunca foi avaliado (na ordem de chegada), uma para quem
 * espera reavaliação (o que venceu primeiro na frente, para eles se revezarem).
 * Alternar, em vez de pôr todos os novos antes, é o que garante a vez dos
 * antigos mesmo com conversa nova chegando sem parar.
 */
export function novosAntesDosReavaliados<
  T extends { id: string; attempts: number; next_attempt_at?: string | null },
>(porChegada: ReadonlyArray<T>): T[] {
  const novos = porChegada.filter((e) => e.attempts === 0);
  const reavaliados = porChegada
    .filter((e) => e.attempts > 0)
    .sort((a, b) => venceEm(a) - venceEm(b));
  return intercalarFilas([novos, reavaliados], porChegada.length);
}

function venceEm(e: { next_attempt_at?: string | null }): number {
  return e.next_attempt_at ? Date.parse(e.next_attempt_at) : 0;
}
