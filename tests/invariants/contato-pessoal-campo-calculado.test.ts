import { beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { pgComoSupabase } from "../pg-como-supabase";
import {
  GOV_AGENT_A,
  GOV_CONTACT_1,
  GOV_ORG,
  GOV_SESSION,
  lastLine,
  seedGov,
  sql,
} from "./gov-helpers";

/**
 * O PESSOAL É DECIDIDO NO BANCO, SEM TETO DE QUANTIDADE (oficial #6473, migration 1290).
 *
 * Antes, a visibilidade saía de uma lista de ids cortada pelo tamanho da URL
 * (~135): acima do corte o contato pessoal aparecia para a equipe. Aqui a regra é
 * um campo calculado por tabela (`contato_pessoal`), que vale para qualquer
 * quantidade, e a mesma regra dentro de `fn_inbox_contagens`.
 *
 * Prova, no Postgres do baseline: com 2.000 contatos pessoais nenhum passa pelo
 * predicado de trabalho; linha SEM contato continua aparecendo; a contagem do
 * Inbox não os conta mesmo sem receber lista nenhuma; anon não executa; e quem
 * não é da organização (ou monta a linha à mão) recebe sempre `true`.
 */

const TOTAL_PESSOAIS = 2_000; // acima do teto antigo, de 500

beforeAll(() => {
  seedGov();

  sql(`
    insert into public.contacts (id, organization_id, display_name, is_personal)
    select gen_random_uuid(), '${GOV_ORG}', 'Pessoal ' || g, true
      from generate_series(1, ${TOTAL_PESSOAIS}) g;

    -- Uma conversa por contato pessoal (o predicado tem de segurar todas).
    -- Obs.: conversations.contact_id e NOT NULL; o caso "sem contato" existe
    -- só em crm_leads/voice_calls, cobertos abaixo.
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
    select gen_random_uuid(), c.organization_id, c.id, '${GOV_SESSION}', 'open'
      from public.contacts c
     where c.organization_id = '${GOV_ORG}' and c.is_personal = true;

    -- Um negócio por contato pessoal + um negócio sem contato.
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
    select gen_random_uuid(), c.organization_id,
           'cccccccc-5555-4000-8000-000000000001',
           'cccccccc-5555-4000-8000-000000000002',
           'Lead pessoal', c.id
      from public.contacts c
     where c.organization_id = '${GOV_ORG}' and c.is_personal = true;
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
    values (gen_random_uuid(), '${GOV_ORG}',
            'cccccccc-5555-4000-8000-000000000001',
            'cccccccc-5555-4000-8000-000000000002',
            'Lead sem contato', null);

    -- Uma chamada por contato pessoal + uma chamada sem contato.
    insert into public.voice_calls
      (id, organization_id, channel_session_id, contact_id, wacalls_call_id, direction, peer_phone, status)
    select gen_random_uuid(), c.organization_id, '${GOV_SESSION}', c.id,
           'wacall-pessoal-' || c.id::text, 'inbound', '5511999990000', 'ended'
      from public.contacts c
     where c.organization_id = '${GOV_ORG}' and c.is_personal = true;
    insert into public.voice_calls
      (id, organization_id, channel_session_id, contact_id, wacalls_call_id, direction, peer_phone, status)
    values (gen_random_uuid(), '${GOV_ORG}', '${GOV_SESSION}', null,
            'wacall-sem-contato-1', 'inbound', '5511999990001', 'ended');
  `);
});

describe("campo calculado contato_pessoal (#6473)", () => {
  it("existe nas três tabelas", () => {
    expect(sql(`select to_regprocedure('public.contato_pessoal(public.conversations)') is not null;`)).toBe("t");
    expect(sql(`select to_regprocedure('public.contato_pessoal(public.crm_leads)') is not null;`)).toBe("t");
    expect(sql(`select to_regprocedure('public.contato_pessoal(public.voice_calls)') is not null;`)).toBe("t");
  });

  it("predicado de trabalho nas conversations: nenhum pessoal vaza, sem-contato fica", () => {
    const vazando = sql(`
      select count(*) from public.conversations c
       where c.organization_id='${GOV_ORG}' and public.contato_pessoal(c) = true;
    `);
    expect(vazando).toBe(String(TOTAL_PESSOAIS)); // todas as pessoais são marcadas

    const visiveis = sql(`
      select count(*) from public.conversations c
       where c.organization_id='${GOV_ORG}' and public.contato_pessoal(c) = false;
    `);
    // 3 conversas do seedGov, todas com contatos não-pessoais (contact_id NOT NULL).
    expect(visiveis).toBe("3");
  });

  it("fn_inbox_contagens não conta o pessoal, sem receber lista de ids", () => {
    const placar = JSON.parse(
      sql(`select public.fn_inbox_contagens(p_org => '${GOV_ORG}', p_comandos => '{aguardando}')::text;`),
    ) as { all: number };
    expect(placar.all).toBe(3);
  });

  it("o mesmo corte vale para crm_leads e voice_calls, preservando sem-contato", () => {
    const leadsPessoais = sql(`select count(*) from public.crm_leads l where l.organization_id='${GOV_ORG}' and public.contato_pessoal(l)=true;`);
    const leadsVisiveis = sql(`select count(*) from public.crm_leads l where l.organization_id='${GOV_ORG}' and public.contato_pessoal(l)=false;`);
    expect(leadsPessoais).toBe(String(TOTAL_PESSOAIS));
    expect(leadsVisiveis).toBe("2"); // GOV_LEAD do seed (sem contact) + lead sem contato

    const callsPessoais = sql(`select count(*) from public.voice_calls v where v.organization_id='${GOV_ORG}' and public.contato_pessoal(v)=true;`);
    const callsVisiveis = sql(`select count(*) from public.voice_calls v where v.organization_id='${GOV_ORG}' and public.contato_pessoal(v)=false;`);
    expect(callsPessoais).toBe(String(TOTAL_PESSOAIS));
    expect(callsVisiveis).toBe("1"); // chamada sem contato
  });

  it("EXECUTE concedido a authenticated/service_role e revogado de anon", () => {
    expect(sql(`select has_function_privilege('authenticated', 'public.contato_pessoal(public.conversations)', 'EXECUTE');`)).toBe("t");
    expect(sql(`select has_function_privilege('service_role', 'public.contato_pessoal(public.conversations)', 'EXECUTE');`)).toBe("t");
    expect(sql(`select has_function_privilege('anon', 'public.contato_pessoal(public.conversations)', 'EXECUTE');`)).toBe("f");
    expect(sql(`select has_function_privilege('anon', 'public.contato_pessoal(public.crm_leads)', 'EXECUTE');`)).toBe("f");
    expect(sql(`select has_function_privilege('anon', 'public.contato_pessoal(public.voice_calls)', 'EXECUTE');`)).toBe("f");
  });

  // O `pgComoSupabase` é o adaptador que roda o código de rotas contra o Postgres
  // real. Coluna calculada não existe como coluna física: sem emular `f(linha)`,
  // o `.eq("contato_pessoal", ...)` vira `column ... does not exist` e o teste
  // de rota passa a medir erro. Este caso trava a emulação nas três tabelas, com
  // os dois lados do predicado (pessoal e não-pessoal/sem-contato).
  it("o adaptador pgComoSupabase emula as colunas calculadas f(linha)", async () => {
    const port = Number(process.env.TEST_DB_PORT ?? 54329);
    const pool = new pg.Pool({
      connectionString: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`,
      max: 2,
    });
    const db = pgComoSupabase(pool);
    try {
      const casos = [
        { tabela: "conversations", pessoais: TOTAL_PESSOAIS, visiveis: 3 },
        { tabela: "crm_leads", pessoais: TOTAL_PESSOAIS, visiveis: 2 },
        { tabela: "voice_calls", pessoais: TOTAL_PESSOAIS, visiveis: 1 },
      ] as const;

      for (const c of casos) {
        const pessoais = await db
          .from(c.tabela)
          .select("id", { count: "exact", head: true })
          .eq("organization_id", GOV_ORG)
          .eq("contato_pessoal", true);
        expect(pessoais.error, `${c.tabela}: .eq(contato_pessoal,true) não deve falhar`).toBeNull();
        expect(pessoais.count, `${c.tabela}: pessoais`).toBe(c.pessoais);

        const visiveis = await db
          .from(c.tabela)
          .select("id", { count: "exact", head: true })
          .eq("organization_id", GOV_ORG)
          .eq("contato_pessoal", false);
        expect(visiveis.error, `${c.tabela}: .eq(contato_pessoal,false) não deve falhar`).toBeNull();
        expect(visiveis.count, `${c.tabela}: visíveis (false)`).toBe(c.visiveis);
      }
    } finally {
      await pool.end();
    }
  });
});

/**
 * Quem pergunta é da organização da linha. As funções são `security definer` e
 * recebem a LINHA inteira: a verdade vai a membro ATIVO da organização dela (e ao
 * servidor), e só para uma linha que EXISTE com o mesmo id, organização e contato.
 * Fora disso a resposta é constante, `true`, seja o contato pessoal ou não.
 */
describe("o campo calculado só responde a quem é da organização da linha", () => {
  const ORG_FORA = "cccccccc-0000-4000-8000-0000000000f1";
  const USUARIO_FORA = "cccccccc-1111-4000-8000-0000000000f1";
  const USUARIO_REVOGADO = "cccccccc-1111-4000-8000-0000000000f2";
  const PAPEL_INESPERADO = "papel_inesperado_pessoal";
  const ID_INEXISTENTE = "cccccccc-9999-4000-8000-0000000000f1";
  let pessoal = "";

  beforeAll(() => {
    sql(`
      insert into auth.users (id, email) values ('${USUARIO_FORA}', 'pessoal-fora@invariant.test')
        on conflict do nothing;
      insert into auth.users (id, email) values ('${USUARIO_REVOGADO}', 'pessoal-revogado@invariant.test')
        on conflict do nothing;
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${ORG_FORA}', 'pessoal-fora', 'Pessoal Fora', 'Pessoal Fora')
        on conflict do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at)
        values ('${USUARIO_FORA}', '${ORG_FORA}', 'admin', now())
        on conflict do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at, revoked_at)
        values ('${USUARIO_REVOGADO}', '${GOV_ORG}', 'admin', now(), now())
        on conflict do nothing;
      -- Um papel que não é nenhum dos que o PostgREST usa, mas herda authenticated.
      do $p$ begin
        create role ${PAPEL_INESPERADO} nologin inherit;
      exception when duplicate_object then null; end $p$;
      grant authenticated to ${PAPEL_INESPERADO};
    `);
    pessoal = sql(`
      select id from public.contacts where organization_id = '${GOV_ORG}' and is_personal order by id limit 1;
    `);
  });

  /** Cópia literal de uma linha que existe no banco (o que o PostgREST passa). */
  const linhaReal = (tabela: string, contato: string | null) => {
    const literal = sql(`
      select quote_literal(x::text) from public.${tabela} x
       where x.organization_id = '${GOV_ORG}'
         and x.contact_id is not distinct from ${contato === null ? "null" : `'${contato}'::uuid`}
       order by x.id limit 1;
    `);
    expect(literal, `${tabela}: linha real com contato ${contato}`).toMatch(/^'\(/);
    return `${literal}::public.${tabela}`;
  };

  /** Linha montada à mão, como quem chama pelo /rpc poderia montar. */
  const linhaFabricada = (tabela: string, id: string, contato: string) =>
    `json_populate_record(null::public.${tabela}, json_build_object('id', '${id}', 'organization_id', '${GOV_ORG}', 'contact_id', '${contato}'))`;

  const perguntaComo = (usuario: string, expressao: string, papel = "authenticated") =>
    lastLine(
      sql(`
        set role ${papel};
        select set_config('request.jwt.claims', '{"sub":"${usuario}","role":"authenticated"}', false);
        select coalesce((${expressao})::text, 'null');
      `),
    );

  /** Contato comum de cada tabela: conversa do seed; negócio/chamada sem contato. */
  const comum = (tabela: string) => (tabela === "conversations" ? GOV_CONTACT_1 : null);

  it("membro da organização recebe a verdade na linha real (controle)", () => {
    expect(pessoal).toMatch(/^[0-9a-f-]{36}$/);
    for (const tabela of ["conversations", "crm_leads", "voice_calls"]) {
      expect(perguntaComo(GOV_AGENT_A, `public.contato_pessoal(${linhaReal(tabela, pessoal)})`), tabela).toBe("true");
      expect(perguntaComo(GOV_AGENT_A, `public.contato_pessoal(${linhaReal(tabela, comum(tabela))})`), tabela).toBe("false");
    }
  });

  it.each(["conversations", "crm_leads", "voice_calls"])(
    "de outra organização, %s responde o mesmo para contato pessoal e comum",
    (tabela) => {
      expect(perguntaComo(USUARIO_FORA, `public.contato_pessoal(${linhaReal(tabela, pessoal)})`)).toBe("true");
      expect(perguntaComo(USUARIO_FORA, `public.contato_pessoal(${linhaReal(tabela, comum(tabela))})`)).toBe("true");
    },
  );

  it.each(["conversations", "crm_leads", "voice_calls"])(
    "com o vínculo revogado, %s responde fechado",
    (tabela) => {
      expect(perguntaComo(USUARIO_REVOGADO, `public.contato_pessoal(${linhaReal(tabela, comum(tabela))})`)).toBe("true");
    },
  );

  it.each(["conversations", "crm_leads", "voice_calls"])(
    "papel fora da lista branca, %s responde fechado",
    (tabela) => {
      expect(perguntaComo(USUARIO_FORA, `public.contato_pessoal(${linhaReal(tabela, comum(tabela))})`, PAPEL_INESPERADO)).toBe("true");
    },
  );

  it.each(["conversations", "crm_leads", "voice_calls"])(
    "linha fabricada em %s (id inexistente) responde fechado, mesmo a membro",
    (tabela) => {
      expect(perguntaComo(GOV_AGENT_A, `public.contato_pessoal(${linhaFabricada(tabela, ID_INEXISTENTE, GOV_CONTACT_1)})`)).toBe("true");
    },
  );

  it("linha com id real e contato trocado responde fechado, mesmo a membro", () => {
    // Trocar o contato por um comum não pode virar sonda: a resposta não depende dele.
    const conversaDoPessoal = sql(`select id from public.conversations where contact_id = '${pessoal}' limit 1;`);
    expect(
      perguntaComo(GOV_AGENT_A, `public.contato_pessoal(${linhaFabricada("conversations", conversaDoPessoal, GOV_CONTACT_1)})`),
    ).toBe("true");
  });
});
