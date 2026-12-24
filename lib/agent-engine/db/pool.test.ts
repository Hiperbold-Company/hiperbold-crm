/**
 * Socket MUDO não pode pendurar quem espera a query.
 *
 * O servidor falso faz o handshake do Postgres e depois engole a query sem
 * responder nem fechar — o que o worker viu quando o Supabase reiniciou: o
 * laço do drain da IA ficou dias esperando uma query que nunca voltou. Sem o
 * teto de leitura, este teste estoura o timeout do vitest em vez de reprovar.
 */
import { readFileSync } from 'node:fs';
import net from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { clienteDeEscutaPg } from '../ouvinte-do-banco';
import { createPool, QUERY_TIMEOUT_MS } from './pool';

function servidorMudo(): Promise<{ porta: number; queryChegou: Promise<void>; fechar: () => void }> {
  let avisar: () => void = () => undefined;
  const queryChegou = new Promise<void>((resolve) => (avisar = resolve));
  const sockets: net.Socket[] = [];
  const server = net.createServer((socket) => {
    sockets.push(socket);
    let handshake = false;
    socket.on('data', (buf) => {
      if (!handshake) {
        handshake = true;
        // AuthenticationOk + ReadyForQuery('I')
        socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49]));
        return;
      }
      if (buf[0] === 0x51) avisar(); // 'Q' — e nunca responde
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      resolve({
        porta: port,
        queryChegou,
        fechar: () => {
          for (const s of sockets) s.destroy();
          server.close();
        },
      });
    });
  });
}

describe('createPool', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('falha a query num socket mudo em vez de esperar para sempre', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const srv = await servidorMudo();
    const pool = createPool(`postgres://teste@127.0.0.1:${srv.porta}/db`, () => undefined);
    try {
      const resultado = pool.query('select 1').then(
        () => 'respondeu',
        (err: Error) => err.message,
      );
      await srv.queryChegou;
      await vi.advanceTimersByTimeAsync(QUERY_TIMEOUT_MS + 1);
      expect(await resultado).toBe('Query read timeout');
    } finally {
      srv.fechar();
      await pool.end().catch(() => undefined);
    }
  });

  // Pool cheio é ESPERA, não erro: o before-send segura conexão durante lock,
  // throttle e envio, e as leituras do turno contam com a fila (inbound-turn,
  // get-lead-context). `connectionTimeoutMillis` transformaria essa espera em
  // 'timeout exceeded when trying to connect' — por isso o pool não o usa.
  it('com o pool cheio, quem chega espera a vaga em vez de errar', async () => {
    vi.stubEnv('DB_POOL_MAX', '1');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const srv = await servidorMudo();
    const pool = createPool(`postgres://teste@127.0.0.1:${srv.porta}/db`, () => undefined);
    try {
      const primeiro = await pool.connect();
      let desfecho = 'esperando';
      const segundo = pool.connect().then(
        (client) => {
          desfecho = 'conectou';
          return client;
        },
        (err: Error) => {
          desfecho = err.message;
          return undefined;
        },
      );
      await vi.advanceTimersByTimeAsync(2 * QUERY_TIMEOUT_MS);
      const antesDaVaga = desfecho;
      // libera ANTES de afirmar: com cliente em checkout, o pool.end() do finally
      // esperaria para sempre e o vermelho viraria timeout do vitest.
      primeiro.release();
      (await segundo)?.release();
      expect(antesDaVaga).toBe('esperando');
      expect(desfecho).toBe('conectou');
    } finally {
      srv.fechar();
      await pool.end().catch(() => undefined);
    }
  });
});

describe('TLS da conexão com o banco', () => {
  afterEach(() => vi.unstubAllEnvs());

  type Parametros = { ssl: unknown; host: string; password: string };

  /** O que o `pg` de verdade resolveu, já com URL, ambiente e opção somados. */
  async function doPool(url: string): Promise<Parametros> {
    const pool = createPool(url, () => undefined) as unknown as {
      Client: new (o: unknown) => { connectionParameters: Parametros };
      options: unknown;
      end: () => Promise<void>;
    };
    const { connectionParameters } = new pool.Client(pool.options);
    await pool.end();
    return connectionParameters;
  }

  const POOLER = 'postgresql://postgres.projeto:s@aws-0-sa-east-1.pooler.supabase.com:5432/postgres';

  it.each([
    POOLER,
    'postgresql://postgres.projeto:s@AWS-0-sa-east-1.POOLER.SUPABASE.COM:6543/postgres?pgbouncer=true',
    'postgres://postgres:s@db.projeto.supabase.co:5432/postgres',
    'postgres://postgres:s@db.projeto.supabase.in/postgres',
    'postgres://postgres:s@localhost/postgres?host=db.projeto.supabase.co',
  ])('a nuvem do Supabase usa TLS: %s', async (url) => {
    vi.stubEnv('PGSSLMODE', '');
    expect((await doPool(url)).ssl).toEqual({ rejectUnauthorized: false });
  });

  it.each([
    'postgresql://postgres:s@127.0.0.1:54322/postgres',
    'postgresql://postgres:s@localhost:5432/postgres',
    'postgresql://postgres:s@db:5432/postgres',
    'postgresql://postgres:s@supabase-db:5432/postgres',
    'postgresql://postgres:s@banco.example.com:5432/postgres',
    'postgresql://postgres:s@supabase.co.example.com:5432/postgres',
    'postgresql://postgres:s@falsosupabase.com:5432/postgres',
  ])('outro banco conecta como antes: %s', async (url) => {
    vi.stubEnv('PGSSLMODE', '');
    expect((await doPool(url)).ssl).toBe(false);
  });

  it.each([
    ['?sslmode=verify-full', {}],
    ['?sslmode=disable', false],
    ['?sslmode=no-verify', { rejectUnauthorized: false }],
    ['?ssl=true', true],
    ['?ssl=0', false],
    ['?SSLMODE=disable', false],
  ])('a escolha escrita na URL manda: %s', async (parametros, esperado) => {
    vi.stubEnv('PGSSLMODE', '');
    expect((await doPool(`${POOLER}${parametros}`)).ssl).toEqual(esperado);
  });

  it.each([
    ['disable', false],
    ['verify-full', true],
  ])('PGSSLMODE=%s no ambiente manda', async (modo, esperado) => {
    vi.stubEnv('PGSSLMODE', modo);
    expect((await doPool(POOLER)).ssl).toBe(esperado);
  });

  it.each([
    ['p%40ss%3Aw%2Frd%23%3F', 'p@ss:w/rd#?'],
    ['p@ss', 'p@ss'],
    ['100%zero', '100%zero'],
    ['a b$c!d&e=f', 'a b$c!d&e=f'],
  ])('senha com caractere especial não muda o host nem o TLS: %s', async (naUrl, senha) => {
    vi.stubEnv('PGSSLMODE', '');
    const p = await doPool(`postgresql://postgres.projeto:${naUrl}@aws-0-sa-east-1.pooler.supabase.com:5432/postgres`);
    expect(p).toMatchObject({ ssl: { rejectUnauthorized: false }, host: 'aws-0-sa-east-1.pooler.supabase.com' });
    expect(p.password).toBe(senha);
  });

  it('URL inválida não quebra a criação do pool: o erro continua sendo o do pg, na conexão', async () => {
    vi.stubEnv('PGSSLMODE', '');
    const pool = createPool('postgresql://postgres:a/b#c@aws-0.pooler.supabase.com:5432/postgres', () => undefined);
    await expect((async () => pool.query('select 1'))()).rejects.toThrow('Invalid URL');
    await pool.end();
  });

  /** Servidor que anota os primeiros bytes: com TLS o pg abre com o SSLRequest. */
  async function primeirosBytes(conectar: (porta: number) => Promise<unknown>): Promise<Buffer> {
    let chegou!: (b: Buffer) => void;
    const bytes = new Promise<Buffer>((resolve) => (chegou = resolve));
    const server = net.createServer((s) => {
      s.on('error', () => undefined);
      s.once('data', (b) => {
        chegou(b);
        s.destroy();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    await conectar((server.address() as net.AddressInfo).port).catch(() => undefined);
    const lido = await bytes;
    server.close();
    return lido;
  }
  const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);

  it('o ouvinte do banco pede TLS ao Supabase e conecta como antes no banco local', async () => {
    vi.stubEnv('PGSSLMODE', '');
    // O `lookup` do sistema não resolve o nome falso: troca-se só o DNS do socket.
    const conectarSocket = net.Socket.prototype.connect;
    const espiao = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (
      this: net.Socket,
      ...args: unknown[]
    ) {
      return conectarSocket.call(this, Number(args[0]) as never, '127.0.0.1' as never);
    } as never);
    try {
      const nuvem = await primeirosBytes((porta) =>
        clienteDeEscutaPg(`postgresql://u:s@aws-0-sa-east-1.pooler.supabase.com:${porta}/postgres`).conectar(),
      );
      expect(nuvem).toEqual(SSL_REQUEST);
      const local = await primeirosBytes((porta) =>
        clienteDeEscutaPg(`postgresql://u:s@127.0.0.1:${porta}/postgres`).conectar(),
      );
      expect(local.subarray(0, 8)).not.toEqual(SSL_REQUEST);
    } finally {
      espiao.mockRestore();
    }
  });
});

// Os scripts conectam ao serem importados, então aqui se confere a chamada, não a conexão.
describe('scripts que falam direto com o banco', () => {
  it.each(['ativar-gate-elegibilidade-ia', 'demandas-derivadas-de-arquivada', 'observar-escalacao-turno-real'])(
    '%s completa o TLS da nuvem do Supabase',
    (nome) => {
      const fonte = readFileSync(`scripts/${nome}.ts`, 'utf8');
      const conexoes = [...fonte.matchAll(/new pg\.(?:Pool|Client)\(\{[^}]*\}\)/g)].map(([trecho]) => trecho);
      expect(conexoes).toHaveLength(1);
      expect(conexoes[0]).toMatch(/ssl: tlsDaNuvemDoSupabase\(/);
    },
  );
});
