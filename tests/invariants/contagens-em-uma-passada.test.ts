/**
 * Oficial #5856 (issue #4325, causa 1) — a passada única devolve os MESMOS
 * números das seis consultas antigas, e a RLS continua valendo.
 *
 * ─── O que este arquivo mede ─────────────────────────────────────────────────
 * No Postgres de verdade (`pnpm test:db`), várias combinações de filtro em que
 * `public.fn_inbox_contagens` e as consultas ANTIGAS da rota do fork — escritas
 * aqui por extenso, com os mesmos predicados que `countExact` montava — rodam
 * lado a lado, como agente restrito (modo `own_and_unassigned`), como colega,
 * como gerente e como gente de outra organização. Se um número divergir, o
 * teste diz qual aba, qual pessoa e qual combinação.
 *
 * A comparação roda sob `set role authenticated` com `request.jwt.claims`: é o
 * caminho do `auth.uid()` que as policies usam, e é o que prova que
 * `security invoker` não virou `definer`.
 *
 * ─── Por que a régua antiga está escrita à mão ───────────────────────────────
 * O alvo é "o número não muda". Uma régua que chamasse a função para conferir
 * consigo mesma não provaria nada.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const ORG = "c1234000-0000-4000-8000-000000000001";
const ORG_B = "c1234000-0000-4000-8000-000000000002";
const AGENTE = "c1234000-1111-4000-8000-000000000001";
const COLEGA = "c1234000-1111-4000-8000-000000000002";
const GERENTE = "c1234000-1111-4000-8000-000000000003";
const FORASTEIRO = "c1234000-1111-4000-8000-000000000004";

const SESSAO = "c1234000-2222-4000-8000-000000000001";
const SESSAO_2 = "c1234000-2222-4000-8000-000000000002";
const SESSAO_DESATIVADA = "c1234000-2222-4000-8000-000000000003";
const SESSAO_B = "c1234000-2222-4000-8000-000000000004";

const CONTATO_PESSOAL = "c1234000-3333-4000-8000-000000000099";
const contato = (n: number) => `c1234000-3333-4000-8000-${String(n).padStart(12, "0")}`;
const conv = (n: number) => `c1234000-4444-4000-8000-${String(n).padStart(12, "0")}`;
const CONTATO_B = "c1234000-3333-4000-8000-0000000000b1";

const TERMINAIS = ["closed", "archived"];

interface Linha {
  n: number;
  sessao: string;
  status: string;
  dono: string | null;
  aguardando?: boolean;
  grupo?: boolean;
  naoLidas?: number;
  pessoal?: boolean;
}

/** As conversas da organização A: todos os status, donos, filtros e exceções. */
const LINHAS: Linha[] = [
  { n: 1, sessao: SESSAO, status: "open", dono: null, aguardando: true },
  { n: 2, sessao: SESSAO, status: "open", dono: null },
  { n: 3, sessao: SESSAO, status: "claimed", dono: AGENTE, aguardando: true, naoLidas: 2 },
  { n: 4, sessao: SESSAO, status: "claimed", dono: COLEGA, naoLidas: 1 },
  { n: 5, sessao: SESSAO_2, status: "claimed", dono: AGENTE },
  { n: 6, sessao: SESSAO_2, status: "closed", dono: AGENTE },
  { n: 7, sessao: SESSAO, status: "closed", dono: COLEGA },
  { n: 8, sessao: SESSAO, status: "archived", dono: AGENTE },
  { n: 9, sessao: SESSAO, status: "archived", dono: null },
  { n: 10, sessao: SESSAO, status: "ai_handling", dono: null, aguardando: true, grupo: true },
  { n: 11, sessao: SESSAO_DESATIVADA, status: "open", dono: null },
  { n: 12, sessao: SESSAO, status: "open", dono: null, pessoal: true },
  { n: 13, sessao: SESSAO, status: "pending", dono: COLEGA, aguardando: true },
  { n: 14, sessao: SESSAO_2, status: "open", dono: null, naoLidas: 4 },
];

/** Conversa do COLEGA em que o AGENTE participa (convite de pé). */
const PARTICIPADA = conv(4);

const lit = (xs: readonly string[]) => `'{${xs.join(",")}}'`;
const uuidLit = (xs: readonly string[]) => `${lit(xs)}::uuid[]`;

function semear(): void {
  const contatos = LINHAS.filter((l) => !l.pessoal)
    .map((l) => `('${contato(l.n)}', '${ORG}', 'Contagem ${l.n}')`)
    .join(",\n      ");
  // `awaiting_reply` é coluna GERADA (migration 1027) a partir de
  // `last_inbound_at`/`last_outbound_at`: "aguardando" = mensagem do cliente sem
  // resposta nossa.
  const conversas = LINHAS.map(
    (l) =>
      `('${conv(l.n)}', '${ORG}', '${l.pessoal ? CONTATO_PESSOAL : contato(l.n)}', '${l.sessao}', '${l.status}', ` +
      `${l.dono ? `'${l.dono}'` : "null"}, ${l.dono ? "now()" : "null"}, ${l.aguardando ? "now()" : "null"}, ` +
      `${l.grupo ? "true" : "false"}, ${l.naoLidas ?? 0})`,
  ).join(",\n      ");
  sql(`
    insert into auth.users (id, email) values
      ('${AGENTE}', 'contagem-agente@invariant.test'),
      ('${COLEGA}', 'contagem-colega@invariant.test'),
      ('${GERENTE}', 'contagem-gerente@invariant.test'),
      ('${FORASTEIRO}', 'contagem-forasteiro@invariant.test')
      on conflict do nothing;

    insert into public.organizations (id, slug, legal_name, display_name, settings) values
      ('${ORG}', 'contagem-1234-a', 'Contagem A', 'Contagem A', '{"visibility_mode":"own_and_unassigned"}'::jsonb),
      ('${ORG_B}', 'contagem-1234-b', 'Contagem B', 'Contagem B', '{"visibility_mode":"own_and_unassigned"}'::jsonb)
      on conflict do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${AGENTE}', '${ORG}', 'agent', now()),
      ('${COLEGA}', '${ORG}', 'agent', now()),
      ('${GERENTE}', '${ORG}', 'manager', now()),
      ('${FORASTEIRO}', '${ORG_B}', 'manager', now())
      on conflict do nothing;

    do $c1234$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values
        ('${SESSAO}', '${ORG}', 'contagem1234a', '\\x00'::bytea),
        ('${SESSAO_2}', '${ORG}', 'contagem1234a2', '\\x00'::bytea),
        ('${SESSAO_DESATIVADA}', '${ORG}', 'contagem1234a3', '\\x00'::bytea),
        ('${SESSAO_B}', '${ORG_B}', 'contagem1234b', '\\x00'::bytea);
    exception when unique_violation then null; end $c1234$;

    insert into public.contacts (id, organization_id, display_name) values
      ${contatos},
      ('${CONTATO_PESSOAL}', '${ORG}', 'Contagem pessoal'),
      ('${CONTATO_B}', '${ORG_B}', 'Contagem B')
      on conflict do nothing;

    insert into public.conversations
      (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assigned_at,
       last_inbound_at, is_group, unread_count_for_assignee) values
      ${conversas}
      on conflict do nothing;

    insert into public.conversations
      (id, organization_id, contact_id, channel_session_id, status) values
      ('${conv(90)}', '${ORG_B}', '${CONTATO_B}', '${SESSAO_B}', 'open'),
      ('${conv(91)}', '${ORG_B}', '${CONTATO_B}', '${SESSAO_B}', 'closed')
      on conflict do nothing;

    update public.contacts set is_personal = true where id = '${CONTATO_PESSOAL}';
  `);
}

interface Filtros {
  canal?: string;
  atendente?: string;
  aguardando?: boolean;
  soNaoLidas?: boolean;
  participadas?: string[];
  comandos: string[];
  desativados: string[];
  pessoais: string[];
}

type Placar = Record<"fila" | "automatico" | "mine" | "all" | "closed" | "archived", number>;

/** Roda um SELECT como `authenticated` com o JWT de `usuario` e devolve a última linha. */
function como(usuario: string, consulta: string): string {
  return lastLine(
    sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${usuario}"}', false);
      ${consulta}
    `),
  );
}

/** A régua ANTIGA da rota do fork, aba a aba, por extenso. */
function antigas(usuario: string, org: string, f: Filtros): Placar {
  const base = [
    `c.organization_id = '${org}'`,
    f.canal ? `c.channel_session_id = '${f.canal}'` : null,
    f.aguardando ? `c.awaiting_reply = true and c.is_group = false` : null,
    f.soNaoLidas ? `c.unread_count_for_assignee > 0` : null,
    f.desativados.length > 0 ? `c.channel_session_id not in (${f.desativados.map((d) => `'${d}'`).join(",")})` : null,
    // O pessoal nunca conta, venha ou não na lista: a função o exclui sozinha (migration 1290).
    `c.contact_id <> '${CONTATO_PESSOAL}'`,
  ].filter((x): x is string => x !== null);
  const comAtendente = f.atendente ? [...base, `c.assigned_to_user_id = '${f.atendente}'`] : base;
  const participadas = f.participadas ?? [];
  const minha =
    participadas.length > 0
      ? `(c.assigned_to_user_id = '${usuario}' or c.id in (${participadas.map((p) => `'${p}'`).join(",")}))`
      : `c.assigned_to_user_id = '${usuario}'`;
  const contar = (onde: string[]) => `(select count(*) from public.conversations c where ${onde.join(" and ")})`;
  const linha = como(
    usuario,
    `select ${[
      contar([...comAtendente, `public.comando_da_conversa(c) = any(${lit(f.comandos)}::text[])`]),
      contar([...comAtendente, `public.comando_da_conversa(c) = 'automatico'`]),
      contar([...base, minha, `c.status not in (${TERMINAIS.map((s) => `'${s}'`).join(",")})`]),
      contar(comAtendente),
      contar([...comAtendente, `c.status = 'closed'`]),
      contar([...comAtendente, `c.status = 'archived'`]),
    ].join(" || ',' || ")};`,
  );
  const [fila, automatico, mine, all, closed, archived] = linha.split(",").map(Number);
  return { fila: fila!, automatico: automatico!, mine: mine!, all: all!, closed: closed!, archived: archived! };
}

/** A passada única, chamada como a rota chama (mesmos parâmetros, por nome). */
function passada(usuario: string, org: string, f: Filtros): Placar {
  const linha = como(
    usuario,
    `select public.fn_inbox_contagens(
       p_org => '${org}',
       p_canal => ${f.canal ? `'${f.canal}'` : "null"},
       p_atendente => ${f.atendente ? `'${f.atendente}'` : "null"},
       p_aguardando => ${f.aguardando ? "true" : "false"},
       p_so_nao_lidas => ${f.soNaoLidas ? "true" : "false"},
       p_usuario => '${usuario}',
       p_participadas => ${uuidLit(f.participadas ?? [])},
       p_comandos => ${lit(f.comandos)}::text[],
       p_terminais => ${lit(TERMINAIS)}::text[],
       p_desativados => ${uuidLit(f.desativados)},
       p_pessoais => ${uuidLit(f.pessoais)}
     )::text;`,
  );
  return JSON.parse(linha) as Placar;
}

const PADRAO: Filtros = {
  comandos: ["aguardando"],
  desativados: [SESSAO_DESATIVADA],
  pessoais: [],
};

const COMBINACOES: Array<[string, Filtros]> = [
  ["sem filtro", PADRAO],
  ["org sem automático (Fila pede aguardando+automatico)", { ...PADRAO, comandos: ["aguardando", "automatico"] }],
  ["canal escolhido", { ...PADRAO, canal: SESSAO_2 }],
  ["atendente escolhido", { ...PADRAO, atendente: COLEGA }],
  ["aguardando resposta", { ...PADRAO, aguardando: true }],
  ["só não lidas", { ...PADRAO, soNaoLidas: true }],
  ["convite de pé", { ...PADRAO, participadas: [PARTICIPADA] }],
  ["sem listas de exclusão", { comandos: ["aguardando"], desativados: [], pessoais: [] }],
  ["app anterior: ainda manda a lista de pessoais", { ...PADRAO, pessoais: [CONTATO_PESSOAL] }],
  [
    "tudo junto",
    { ...PADRAO, canal: SESSAO, atendente: AGENTE, aguardando: true, soNaoLidas: true, participadas: [PARTICIPADA] },
  ],
];

const PESSOAS: Array<[string, string]> = [
  ["agente restrito (own_and_unassigned)", AGENTE],
  ["colega restrito", COLEGA],
  ["gerente", GERENTE],
];

beforeAll(() => {
  semear();
});

describe("fn_inbox_contagens — a passada única é igual às seis consultas antigas", () => {
  it.each(PESSOAS.flatMap(([quem, id]) => COMBINACOES.map(([nome, f]) => [quem, id, nome, f] as const)))(
    "%s, %s",
    (_quem, usuario, _nome, filtros) => {
      expect(passada(usuario, ORG, filtros)).toEqual(antigas(usuario, ORG, filtros));
    },
  );

  it("controle: o cenário não é vazio e as abas divergem entre si", () => {
    const g = antigas(GERENTE, ORG, PADRAO);
    expect(g.all).toBeGreaterThan(5);
    expect(g.closed).toBeGreaterThan(0);
    expect(g.archived).toBeGreaterThan(0);
    expect(g.fila).toBeGreaterThan(0);
    expect(g.mine).toBe(0); // o gerente não é dono de nenhuma
  });
});

describe("fn_inbox_contagens — a RLS continua valendo (security invoker)", () => {
  it("o agente restrito conta menos que o gerente em 'Todas'", () => {
    const agente = passada(AGENTE, ORG, PADRAO);
    const gerente = passada(GERENTE, ORG, PADRAO);
    expect(agente.all).toBeLessThan(gerente.all);
  });

  it("o agente restrito não conta a conversa do colega (fora do escopo dele)", () => {
    // Com o atendente = colega, a régua antiga do agente devolve só o que a RLS
    // deixa ele ver do colega — e a passada única tem de dar o mesmo, não o total.
    const f = { ...PADRAO, atendente: COLEGA };
    const agente = passada(AGENTE, ORG, f);
    const gerente = passada(GERENTE, ORG, f);
    expect(agente.all).toBeLessThan(gerente.all);
  });

  it("gente de outra organização não conta nada da organização A", () => {
    expect(passada(FORASTEIRO, ORG, PADRAO)).toEqual({
      fila: 0,
      automatico: 0,
      mine: 0,
      all: 0,
      closed: 0,
      archived: 0,
    });
  });

  it("e a organização B conta só as dela", () => {
    const f = { comandos: ["aguardando"], desativados: [], pessoais: [] };
    const b = passada(FORASTEIRO, ORG_B, f);
    expect(b).toEqual(antigas(FORASTEIRO, ORG_B, f));
    expect(b.all).toBeGreaterThan(0);
    // E o gerente da A, pedindo a B, não vê nada dela: não é membro.
    expect(passada(GERENTE, ORG_B, f).all).toBe(0);
  });

  it("a função é security invoker e não está ao alcance de anon", () => {
    const linha = lastLine(
      sql(`select p.prosecdef::text || ',' ||
             has_function_privilege('anon', p.oid, 'execute')::text || ',' ||
             has_function_privilege('authenticated', p.oid, 'execute')::text
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = 'fn_inbox_contagens';`),
    );
    expect(linha).toBe("false,false,true");
  });
});
