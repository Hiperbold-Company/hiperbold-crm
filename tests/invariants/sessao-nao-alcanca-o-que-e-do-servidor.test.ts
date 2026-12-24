/**
 * Migrations 1313 e 1314: o que a sessão do navegador não alcança mais direto no banco.
 *
 * Mede pelo catálogo o banco instalado do zero (baseline aplicado uma vez) e o atualizado (duas), e o
 * comportamento com o JWT de cada papel. Toda recusa tem o par que passa. Onde a proteção é gatilho ou
 * policy, um CONTROLE a retira na mesma transação e a ação volta a passar: o verde não vem de outra trava.
 *
 * Adaptado de `config-do-agente-escrita-so-do-servidor` e `mensagem-na-propria-conversa` do oficial.
 *
 * Roda via `pnpm test:db tests/invariants/sessao-nao-alcanca-o-que-e-do-servidor.test.ts`.
 */
import { execFileSync, spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const container = process.env.TEST_DB_CONTAINER;
const molde = process.env.TEST_DB_TEMPLATE_UMA_APLICACAO;
if (!container || !molde) {
  throw new Error("TEST_DB_CONTAINER/TEST_DB_TEMPLATE_UMA_APLICACAO ausentes: rode via `pnpm test:db` (scripts/test-db.sh).");
}
const INSTALADO = "inv_1313_uma_aplicacao";

const N = "13130000";
const ORG_A = `${N}-0000-4000-8000-00000000000a`;
const ORG_B = `${N}-0000-4000-8000-00000000000b`;
const VIEWER = `${N}-1111-4000-8000-000000000001`;
const AGENT = `${N}-1111-4000-8000-000000000002`;
const MANAGER = `${N}-1111-4000-8000-000000000003`;
const ADMIN = `${N}-1111-4000-8000-000000000004`;
const ADMIN_B = `${N}-1111-4000-8000-000000000005`;
const CANAL_A = `${N}-2222-4000-8000-00000000000a`;
const CANAL_A2 = `${N}-2222-4000-8000-0000000000a2`;
const CANAL_B = `${N}-2222-4000-8000-00000000000b`;
const CONTATO_A = `${N}-3333-4000-8000-000000000001`;
const CONTATO_A2 = `${N}-3333-4000-8000-000000000002`;
const CONTATO_B = `${N}-3333-4000-8000-00000000000b`;
const CONVERSA = `${N}-4444-4000-8000-000000000001`;
const FUNIL = `${N}-5555-4000-8000-000000000001`;
const ETAPA = `${N}-5555-4000-8000-000000000002`;
const FONTE = `${N}-6666-4000-8000-000000000001`;

const PAPEIS = [
  ["viewer", VIEWER],
  ["agent", AGENT],
  ["manager", MANAGER],
  ["admin", ADMIN],
] as const;

/** Só o servidor grava; a sessão lê conforme a RLS. */
const SO_LEITURA = ["agent_inbox_items", "cron_jobs", "lead_checkpoints", "lead_notes", "lead_state", "meta_templates"];

/** Lidas coluna a coluna: a coluna fechada é exatamente a que casa com a expressão. */
const POR_COLUNA: ReadonlyArray<readonly [string, RegExp]> = [
  ["channel_sessions", /_encrypted$|^webhook_path_token$|^meta_webhook_override_uri$/],
  ["webhook_sources", /_encrypted$|^path_token$/],
  ["tenant_integrations", /_encrypted$|^webhook_path_token$/],
  ["calendar_connections", /_encrypted$/],
  ["external_db_connections", /^password_/],
  ["voip_trunk_settings", /^password_(encrypted|iv|tag)$/],
];

/** Gravadas só pelo servidor, com a leitura da sessão por coluna (sem o segredo). */
const SO_LEITURA_POR_COLUNA = ["external_db_connections", "tenant_integrations", "voip_trunk_settings"];

const DIR = join(process.cwd(), "supabase", "migrations");
const migration = (numero: string) =>
  readFileSync(join(DIR, readdirSync(DIR).find((f) => f.includes(`_${numero}_`))!), "utf8");

function psql(db: string, script: string, opcoes: string[] = []): string {
  return execFileSync(
    "docker",
    ["exec", "-i", container as string, "psql", "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-qtA", ...opcoes, "-f", "-"],
    { input: script, encoding: "utf8", stdio: "pipe" },
  ).trim();
}
const linhas = (saida: string) => (saida === "" ? [] : saida.split("\n"));

type Quem = string | "servidor";

/** `preparar` roda como dono do banco; `comando`, como `quem`. Desfaz tudo. Devolve o que segue `R:`, ou o erro. */
function rodar(quem: Quem, comando: string, preparar = ""): string {
  const papel = quem === "servidor" ? "service_role" : "authenticated";
  const claims = quem === "servidor" ? { role: papel } : { role: papel, sub: quem, aal: "aal2" };
  try {
    const saida = psql(
      "postgres",
      `begin;
       ${preparar}
       set local role ${papel};
       select set_config('request.jwt.claims', '${JSON.stringify(claims)}', true);
       ${comando}
       rollback;`,
    );
    return /^R:(.*)$/m.exec(saida)?.[1] ?? saida;
  } catch (erro) {
    return (erro as { stderr?: string }).stderr ?? String(erro);
  }
}
const afetar = (dml: string) => `with w as (${dml} returning 1) select 'R:' || count(*) from w;`;
const contar = (tabela: string, onde: string) => `select 'R:' || count(*) from public.${tabela} where ${onde};`;

beforeAll(() => {
  psql("template1", `drop database if exists ${INSTALADO} with (force);\ncreate database ${INSTALADO} template ${molde};`);
  psql(
    "postgres",
    `insert into auth.users (id, email) values
       ${[VIEWER, AGENT, MANAGER, ADMIN, ADMIN_B].map((u, i) => `('${u}', 'sessao-1313-${i}@invariant.test')`).join(", ")};
     insert into public.organizations (id, slug, legal_name, display_name, settings) values
       ('${ORG_A}', 'sessao-1313-a', 'A', 'A', '{"visibility_mode":"all"}'),
       ('${ORG_B}', 'sessao-1313-b', 'B', 'B', '{"visibility_mode":"all"}');
     insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
       ${PAPEIS.map(([papel, u]) => `('${u}', '${ORG_A}', '${papel}', now())`).join(", ")},
       ('${ADMIN_B}', '${ORG_B}', 'admin', now());
     insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values
       ('${CANAL_A}', '${ORG_A}', 'sessao-1313-a', '\\x00'), ('${CANAL_A2}', '${ORG_A}', 'sessao-1313-a2', '\\x00'),
       ('${CANAL_B}', '${ORG_B}', 'sessao-1313-b', '\\x00');
     insert into public.contacts (id, organization_id, display_name) values
       ('${CONTATO_A}', '${ORG_A}', 'Contato A'), ('${CONTATO_A2}', '${ORG_A}', 'Contato A2'), ('${CONTATO_B}', '${ORG_B}', 'Contato B');
     insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
       values ('${CONVERSA}', '${ORG_A}', '${CONTATO_A}', '${CANAL_A}', 'open');
     insert into public.crm_pipelines (id, organization_id, name, slug) values ('${FUNIL}', '${ORG_A}', 'Funil', 'sessao-1313');
     insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
       values ('${ETAPA}', '${ORG_A}', '${FUNIL}', 'Novo', 'novo', 1000);
     insert into public.webhook_sources (id, organization_id, name, path_token, default_pipeline_id, default_stage_id)
       values ('${FONTE}', '${ORG_A}', 'Fonte', 'endereco-1313', '${FUNIL}', '${ETAPA}');
     insert into public.agent_inbox_items (organization_id, kind, severity, title) values ('${ORG_A}', 'other', 'info', 'Aviso');
     insert into public.lead_notes (organization_id, contact_id, headline, body) values ('${ORG_A}', '${CONTATO_A}', 'Nota', 'Corpo');
     insert into public.lead_checkpoints (organization_id, contact_id, conversation_id, rolling_summary)
       values ('${ORG_A}', '${CONTATO_A}', '${CONVERSA}', 'Resumo');
     insert into public.lead_state (organization_id, contact_id) values ('${ORG_A}', '${CONTATO_A}') on conflict do nothing;
     insert into public.meta_templates (organization_id, waba_id, name, language, status, components, contract_hash)
       values ('${ORG_A}', 'waba-1313', 'aviso', 'pt_BR', 'APPROVED', '[]'::jsonb, 'h');`,
  );
});

afterAll(() => {
  psql("template1", `drop database if exists ${INSTALADO} with (force);`);
});

describe.each([["instalação", INSTALADO], ["atualização", "postgres"]])("catálogo: %s", (_modo, db) => {
  it.each(SO_LEITURA)("%s: a sessão lê e não escreve; anon não escreve; o servidor faz os quatro", (t) => {
    const algum = (papel: string) =>
      `has_table_privilege('${papel}', 'public.${t}', 'insert, update, delete, truncate') or has_any_column_privilege('${papel}', 'public.${t}', 'insert, update')`;
    const [leitura, escrita, anon, servidor] = psql(
      db,
      `select has_table_privilege('authenticated', 'public.${t}', 'select') || '|' || (${algum("authenticated")})
           || '|' || (${algum("anon")})
           || '|' || (select bool_and(has_table_privilege('service_role', 'public.${t}', p)) from unnest(array['select','insert','update','delete']) p);`,
    ).split("|");
    expect({ leitura, escrita, anon, servidor }).toEqual({ leitura: "true", escrita: "false", anon: "false", servidor: "true" });
  });

  it.each(SO_LEITURA_POR_COLUNA)("%s: a sessão não escreve, nem por coluna; o servidor faz os quatro", (t) => {
    const algum = (papel: string) =>
      `has_table_privilege('${papel}', 'public.${t}', 'insert, update, delete, truncate') or has_any_column_privilege('${papel}', 'public.${t}', 'insert, update')`;
    expect(
      psql(
        db,
        `select (${algum("authenticated")}) || '|' || (${algum("anon")}) || '|' || (select bool_and(has_table_privilege('service_role', 'public.${t}', p))
           from unnest(array['select','insert','update','delete']) p);`,
      ),
    ).toBe("false|false|true");
  });

  it("webhook_events_log é só do servidor", () => {
    expect(
      psql(
        db,
        `select has_any_column_privilege('authenticated', 'public.webhook_events_log', 'select, insert, update')
             || '|' || has_any_column_privilege('anon', 'public.webhook_events_log', 'select, insert, update')
             || '|' || has_table_privilege('authenticated', 'public.webhook_events_log', 'delete, truncate')
             || '|' || has_table_privilege('service_role', 'public.webhook_events_log', 'select');`,
      ),
    ).toBe("false|false|false|true");
  });

  it.each(POR_COLUNA)("%s: a sessão lê toda coluna menos o segredo; anon, nenhuma", (tabela, fechada) => {
    const colunas = linhas(
      psql(
        db,
        `select a.attname || '=' || has_column_privilege('authenticated', a.attrelid, a.attname, 'select')
           from pg_attribute a
          where a.attrelid = 'public.${tabela}'::regclass and a.attnum > 0 and not a.attisdropped;`,
      ),
    ).map((l) => l.split("=") as [string, string]);
    // Vacuidade: a tabela tem segredo e tem coluna comum.
    expect(colunas.some(([c]) => fechada.test(c))).toBe(true);
    expect(colunas.some(([c]) => c === "organization_id")).toBe(true);
    // Coluna nova: `grant select (<coluna>)` na migration dela, ou entra na lista das fechadas.
    expect(colunas.filter(([c, le]) => le !== String(!fechada.test(c)))).toEqual([]);
    expect(psql(db, `select has_any_column_privilege('anon', 'public.${tabela}', 'select');`)).toBe("f");
  });

  it("as funções dos gatilhos novos não são chamáveis por ninguém pela API", () => {
    expect(
      psql(
        db,
        `select count(*) || '|' || count(*) filter (where has_function_privilege('anon', oid, 'execute')
              or has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('service_role', oid, 'execute'))
           from pg_proc where pronamespace = 'public'::regnamespace
            and proname in ('fn_contacts_foto_so_pelo_servidor', 'fn_conversations_vinculos_da_sessao');`,
      ),
    ).toBe("2|0");
  });
});

describe("escrita da IA e da Central, por papel (1314)", () => {
  const COM_LINHA = SO_LEITURA.filter((t) => t !== "cron_jobs");

  it.each(PAPEIS)("%s não altera nem apaga; o servidor sim", (_papel, usuario) => {
    for (const tabela of COM_LINHA) {
      const onde = `organization_id = '${ORG_A}'`;
      for (const dml of [
        `update public.${tabela} set organization_id = organization_id where ${onde}`,
        `delete from public.${tabela} where ${onde}`,
      ]) {
        expect(rodar(usuario, afetar(dml)), `${tabela}: ${dml}`).toContain("permission denied");
        expect(Number(rodar("servidor", afetar(dml))), `${tabela}: ${dml}`).toBeGreaterThan(0);
      }
    }
  });

  it.each(PAPEIS)("%s não cria aviso; o servidor cria", (_papel, usuario) => {
    const criar = afetar(`insert into public.agent_inbox_items (organization_id, kind, severity, title) values ('${ORG_A}', 'other', 'info', 'Forjado')`);
    expect(rodar(usuario, criar)).toContain("permission denied");
    expect(rodar("servidor", criar)).toBe("1");
  });

  it("a leitura da Central segue para a empresa, e só para ela", () => {
    const ler = contar("agent_inbox_items", `organization_id = '${ORG_A}' and title = 'Aviso'`);
    expect(rodar(MANAGER, ler)).toBe("1");
    expect(rodar(ADMIN, ler)).toBe("1");
    expect(rodar(ADMIN_B, ler)).toBe("0");
  });
});

describe("leitura de segredos e de fontes de captação, por papel", () => {
  it.each(PAPEIS)("%s lê a conexão e não lê segredo nem endereço dela", (_papel, usuario) => {
    expect(rodar(usuario, `select 'R:' || count(id) from public.channel_sessions where id = '${CANAL_A}' and status is not null;`)).toBe("1");
    for (const coluna of ["webhook_secret_encrypted", "meta_token_encrypted", "meta_webhook_override_uri", "webhook_path_token", "*"]) {
      expect(rodar(usuario, `select ${coluna} from public.channel_sessions where id = '${CANAL_A}';`), coluna).toContain("permission denied");
    }
  });

  it("o servidor lê o segredo, e a outra organização não lê nem a conexão", () => {
    expect(rodar("servidor", `select 'R:' || count(webhook_secret_encrypted) from public.channel_sessions where id = '${CANAL_A}';`)).toBe("1");
    expect(rodar(ADMIN_B, `select 'R:' || count(id) from public.channel_sessions where id = '${CANAL_A}';`)).toBe("0");
  });

  it("editar a conexão pela sessão continua do admin", () => {
    const editar = afetar(`update public.channel_sessions set display_name = 'Novo nome' where id = '${CANAL_A}'`);
    expect(rodar(ADMIN, editar)).toBe("1");
    expect(rodar(AGENT, editar)).toBe("0");
    expect(rodar(ADMIN_B, editar)).toBe("0");
  });

  it("webhook_sources é lida de gerente para cima, na própria organização", () => {
    const ler = contar("webhook_sources", `id = '${FONTE}'`);
    expect([VIEWER, AGENT, MANAGER, ADMIN, ADMIN_B].map((u) => rodar(u, ler))).toEqual(["0", "0", "1", "1", "0"]);
  });
});

describe("a conversa é apagada só pelo servidor (1313)", () => {
  const apagar = afetar(`delete from public.conversations where id = '${CONVERSA}'`);

  it.each(PAPEIS)("%s não apaga pela sessão", (_papel, usuario) => {
    expect(rodar(usuario, apagar)).toBe("0");
  });

  it("o servidor apaga; e sem a policy nova o agente apagaria (CONTROLE)", () => {
    expect(rodar("servidor", apagar)).toBe("1");
    expect(rodar(AGENT, apagar, "drop policy exclusao_so_do_servidor on public.conversations;")).toBe("1");
  });

  it("excluir o contato com o histórico continua valendo para o agente, e não para o leitor", () => {
    // Dois comandos: a contagem no mesmo comando da função veria o retrato de antes dela.
    const excluir = `select public.fn_apagar_contato_com_historico('${CONTATO_A}', '${ORG_A}');
      reset role;
      select 'R:' || count(*) from public.conversations where id = '${CONVERSA}';`;
    expect(rodar(AGENT, excluir)).toBe("0");
    expect(rodar(VIEWER, excluir)).not.toBe("0");
  });
});

describe("contato e canal da conversa são da organização da linha (1313)", () => {
  const RECUSA = "contato_e_canal_da_organizacao_da_linha";
  const criar = (contato: string, canal: string) =>
    afetar(`insert into public.conversations (organization_id, contact_id, channel_session_id, status) values ('${ORG_A}', '${contato}', '${canal}', 'closed')`);
  const mudar = (set: string) => afetar(`update public.conversations set ${set} where id = '${CONVERSA}'`);

  it.each([
    ["contato", CONTATO_B, CANAL_A2],
    ["canal", CONTATO_A2, CANAL_B],
  ])("criar com %s de outra organização é recusado; com os da linha, cria", (_caso, contato, canal) => {
    expect(rodar(AGENT, criar(contato, canal))).toContain(RECUSA);
    expect(rodar(AGENT, criar(CONTATO_A2, CANAL_A2))).toBe("1");
  });

  it("trocar o canal: o de outra organização é recusado; o da mesma passa", () => {
    expect(rodar(AGENT, mudar(`channel_session_id = '${CANAL_B}'`))).toContain(RECUSA);
    expect(rodar(AGENT, mudar(`channel_session_id = '${CANAL_A2}'`))).toBe("1");
  });

  it("CONTROLE: mudar o resto da conversa passa, e sem os gatilhos o canal de fora entraria", () => {
    expect(rodar(AGENT, mudar("unread_count_for_assignee = 0"))).toBe("1");
    const semGatilho = "drop trigger trg_conversations_vinculos_da_sessao on public.conversations;";
    expect(rodar(AGENT, mudar(`channel_session_id = '${CANAL_B}'`), semGatilho)).toBe("1");
  });
});

describe("o caminho da foto do contato é gravado pelo servidor (1313)", () => {
  const caminho = `${ORG_A}/avatars/${CONTATO_A}.jpg`;
  const trocar = afetar(`update public.contacts set avatar_storage_path = '${caminho}' where id = '${CONTATO_A}'`);
  const criar = afetar(`insert into public.contacts (organization_id, display_name, avatar_storage_path) values ('${ORG_A}', 'Novo', '${caminho}')`);

  it.each([["agent", AGENT], ["manager", MANAGER], ["admin", ADMIN]])("%s não grava o caminho, nem ao criar", (_papel, usuario) => {
    for (const comando of [trocar, criar]) expect(rodar(usuario, comando)).toContain("contacts_foto_so_pelo_servidor");
  });

  it("o servidor grava; o resto da ficha segue com a sessão, com ou sem foto", () => {
    for (const comando of [trocar, criar]) expect(rodar("servidor", comando)).toBe("1");
    const comFoto = `update public.contacts set avatar_storage_path = '${caminho}' where id = '${CONTATO_A}';`;
    expect(rodar(AGENT, afetar(`update public.contacts set display_name = 'Outro' where id = '${CONTATO_A}'`), comFoto)).toBe("1");
    expect(rodar(AGENT, afetar(`insert into public.contacts (organization_id, display_name) values ('${ORG_A}', 'Novo')`))).toBe("1");
  });
});

describe("quem atende continua atendendo depois da 1314", () => {
  // Os gatilhos da conversa rodam com o papel de quem grava: se um deles escrevesse numa tabela fechada, o
  // atendente receberia `permission denied` ao assumir ou fechar.
  it.each([
    ["assumir", `status = 'claimed', assigned_to_user_id = '${AGENT}', assignee_kind = 'user', assigned_at = now()`],
    ["fechar", "status = 'closed'"],
  ])("o agente consegue %s a conversa que tem aviso aberto; o leitor não", (_acao, set) => {
    const aviso = `insert into public.agent_inbox_items (organization_id, kind, severity, title, ref_kind, ref_id)
      values ('${ORG_A}', 'other', 'info', 'Aviso da conversa', 'conversation', '${CONVERSA}');`;
    const mudar = afetar(`update public.conversations set ${set} where id = '${CONVERSA}'`);
    expect(rodar(AGENT, mudar, aviso)).toBe("1");
    expect(rodar(VIEWER, mudar, aviso)).toBe("0");
  });

  it("a mensagem de saída, que a rota grava pelo servidor, entra na conversa", () => {
    expect(
      rodar(
        "servidor",
        afetar(`insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, sent_by_user_id, body)
          values ('${ORG_A}', '${CONVERSA}', '${CANAL_A}', '${CONTATO_A}', 'text', 'outbound', 'queued', 'user', '${AGENT}', 'oi')`),
      ),
    ).toBe("1");
  });
});

describe("aplicar as migrations 1313 e 1314 num banco em uso", () => {
  const m1313 = migration("1313");
  const m1314 = migration("1314");
  const legiveis = "meta_token_encrypted, meta_webhook_override_uri";
  const lerDaConexao = `
    select 'R:' || has_column_privilege('authenticated', 'public.channel_sessions', 'meta_token_encrypted', 'select')
        || '|' || has_column_privilege('authenticated', 'public.channel_sessions', 'meta_webhook_override_uri', 'select')
        || '|' || has_column_privilege('authenticated', 'public.channel_sessions', 'webhook_secret_encrypted', 'select')
        || '|' || has_column_privilege('authenticated', 'public.channel_sessions', 'status', 'select');`;
  const aplicando = (...partes: string[]) =>
    /^R:(.*)$/m.exec(psql("postgres", ["begin;", ...partes, "rollback;"].join("\n")))?.[1];

  it("reaplicar a 1313 depois da 1314 não devolve à sessão o que a 1314 fechou", () => {
    expect(aplicando(m1313, lerDaConexao)).toBe("false|false|false|true");
  });

  it("antes da 1314, a 1313 deixa legível o que o código anterior ainda lê; a 1314 fecha (CONTROLE)", () => {
    const antes = `grant select (${legiveis}, webhook_secret_encrypted) on public.channel_sessions to authenticated;`;
    expect(aplicando(antes, m1313, lerDaConexao)).toBe("true|true|false|true");
    expect(aplicando(antes, m1313, m1314, lerDaConexao)).toBe("false|false|false|true");
  });

  it("as travas do modo de suporte ficam iguais às que fn_aplicar_travas_de_suporte() deixaria", () => {
    const retrato = `select 'R:' || string_agg(tablename || '.' || policyname, ',' order by tablename, policyname)
      from pg_policies where schemaname = 'public' and policyname like 'support\\_write\\_%';`;
    // O ponto de partida é o banco de antes: a sessão gravava nestas tabelas e elas tinham as três travas.
    const abertas = ["agent_inbox_items", "cron_jobs", "lead_checkpoints", "lead_notes", "lead_state", "meta_templates", "webhook_events_log", ...SO_LEITURA_POR_COLUNA];
    const antes = `grant insert, update, delete on ${abertas.map((t) => `public.${t}`).join(", ")} to authenticated;
      select public.fn_aplicar_travas_de_suporte();`;
    const comAsTravas = aplicando(antes, retrato)!;
    const depois = aplicando(antes, m1313, m1314, retrato)!;
    expect(depois).toBe(aplicando(antes, m1313, m1314, "select public.fn_aplicar_travas_de_suporte();", retrato));
    for (const t of abertas) {
      expect(comAsTravas, t).toContain(`${t}.support_write_insert`);
      expect(depois, t).not.toContain(`${t}.support_write_`);
    }
    expect(depois).toContain("contacts.support_write_insert");
  });

  it.each([
    ["contacts", "comando a comando", []],
    ["contacts", "numa transação só", ["-1"]],
    ["conversations", "comando a comando", []],
    ["conversations", "numa transação só", ["-1"]],
  ])("com %s ocupada, a 1313 desiste em 3 s aplicada %s", async (tabela, _modo, opcoes) => {
    // Quem atende está gravando: a transação aberta segura a tabela por mais tempo que a espera da migration.
    const ocupante = spawn("docker", ["exec", "-i", container as string, "psql", "-U", "postgres", "-d", "postgres", "-qtA", "-f", "-"]);
    try {
      ocupante.stdin.end(
        `set application_name = 'inv_1313_ocupante'; begin; lock table public.${tabela} in row exclusive mode; select pg_sleep(15); rollback;`,
      );
      const segurando = `select count(*) from pg_locks l join pg_stat_activity a using (pid)
        where a.application_name = 'inv_1313_ocupante' and l.granted and l.relation = 'public.${tabela}'::regclass;`;
      await expect.poll(() => psql("postgres", segurando), { timeout: 10_000, interval: 200 }).toBe("1");
      const inicio = Date.now();
      let motivo = "aplicou";
      try {
        psql("postgres", m1313, opcoes);
      } catch (erro) {
        motivo = (erro as { stderr?: string }).stderr ?? String(erro);
      }
      expect(motivo).toContain("lock timeout");
      expect(Date.now() - inicio).toBeLessThan(10_000);
    } finally {
      psql("postgres", "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'inv_1313_ocupante';");
      ocupante.kill();
    }
  });
});
