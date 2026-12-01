/**
 * MIGRATION 1048 — AS ETIQUETAS DE CONVERSA VÃO PARA O CONTATO, UMA VEZ.
 *
 * "No chat, a etiqueta vai para o contato" (decisão do dono do produto,
 * 01/12/2026). A migração copia `conversations.tags` para `contacts.tags` do
 * mesmo contato e da mesma organização. As propriedades medidas aqui, sobre
 * linhas de verdade:
 *
 *   - união normalizada (`left(lower(btrim(x)), 40)`), sem repetir o que o
 *     contato já tem e sem reordenar o que ele já tinha; `cliente` nunca é copiada;
 *   - organização certa: etiqueta de uma organização não chega a contato de outra;
 *   - contato de grupo, conversa de grupo, contato anonimizado e mesclado ficam de fora;
 *   - teto de 20: o que não cabe fica na conversa e é CONTADO na linha da rodada;
 *   - `conversations.tags` intacto;
 *   - idempotência do SQL (reaplicado sem a marca, nada muda) e a trava de
 *     instalação — o COMMENT `[copia_1048_feita]` de
 *     `fn_marca_1048_etiquetas_levadas()`, no catálogo, e não linha de auditoria,
 *     que o expurgo apagaria (com a marca, etiqueta nova da conversa não sobe mais);
 *   - nada em `event_log` (sem disparo em massa de `contact.tag_added`).
 *
 * O SQL sai do ARQUIVO da migration, não de uma cópia (ver
 * `backfill-de-marcador-nao-apaga-nem-atravessa-organizacao.test.ts`). Ele é
 * GLOBAL — varre todas as organizações do banco compartilhado pelos arquivos
 * paralelos —, então cada caso roda numa transação que termina em ROLLBACK: os
 * contatos de outros arquivos nunca veem a cópia.
 *
 * Roda via `pnpm test:db tests/invariants/etiquetas-de-conversa-vao-para-o-contato.test.ts`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-tA", "-f", "-"],
    { input: script, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

const MIGRATION = readFileSync(
  "supabase/migrations/20261201122000_1048_etiquetas_de_conversa_para_o_contato.sql",
  "utf8",
);
const BLOCO = MIGRATION.slice(MIGRATION.indexOf("do $hb_1048$"));
const MARCA = "contact.etiquetas_da_conversa_levadas_ao_contato";

const ORG_A = "eeeeeeee-1048-4000-8000-00000000000a";
const ORG_B = "eeeeeeee-1048-4000-8000-00000000000b";
const SESSAO_A = "eeeeeeee-1048-4000-8000-0000000005a1";
const SESSAO_A2 = "eeeeeeee-1048-4000-8000-0000000005a2";
const SESSAO_B = "eeeeeeee-1048-4000-8000-0000000005b1";
const PESSOA = "eeeeeeee-1048-4000-8000-0000000000a1";
const CHEIO = "eeeeeeee-1048-4000-8000-0000000000a2";
const GRUPO = "eeeeeeee-1048-4000-8000-0000000000a3";
const ANONIMO = "eeeeeeee-1048-4000-8000-0000000000a4";
const MESCLADO = "eeeeeeee-1048-4000-8000-0000000000a5";
const OUTRA = "eeeeeeee-1048-4000-8000-0000000000b1";
const CONV_1 = "eeeeeeee-1048-4000-8000-0000000c0001";
const CONV_2 = "eeeeeeee-1048-4000-8000-0000000c0002";
const CONV_CHEIO = "eeeeeeee-1048-4000-8000-0000000c0003";
const CONV_GRUPO = "eeeeeeee-1048-4000-8000-0000000c0004";
const CONV_ANONIMO = "eeeeeeee-1048-4000-8000-0000000c0005";
const CONV_MESCLADO = "eeeeeeee-1048-4000-8000-0000000c0006";
const CONV_OUTRA = "eeeeeeee-1048-4000-8000-0000000c0007";

const DEZENOVE = Array.from({ length: 19 }, (_, i) => `t${String(i + 1).padStart(2, "0")}`);

/** Organizações, sessões, contatos e conversas — tudo dentro da transação do caso. */
const FIXTURES = `
  insert into public.organizations (id, slug, display_name, legal_name) values
    ('${ORG_A}', 'org-1048-a', 'Org A', 'Org A'),
    ('${ORG_B}', 'org-1048-b', 'Org B', 'Org B');
  insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values
    ('${SESSAO_A}', '${ORG_A}', 'inv-1048-a', '\\x00'::bytea),
    ('${SESSAO_A2}', '${ORG_A}', 'inv-1048-a2', '\\x00'::bytea),
    ('${SESSAO_B}', '${ORG_B}', 'inv-1048-b', '\\x00'::bytea);
  insert into public.contacts (id, organization_id, display_name, tags, kind, source_metadata, is_anonymized, anonymized_at) values
    ('${PESSOA}',   '${ORG_A}', 'Pessoa',   array['VIP '], 'person', '{}'::jsonb, false, null),
    ('${CHEIO}',    '${ORG_A}', 'Cheio',    array[${DEZENOVE.map((t) => `'${t}'`).join(",")}], 'person', '{}'::jsonb, false, null),
    ('${GRUPO}',    '${ORG_A}', 'Grupo',    '{}', 'whatsapp_group', '{"group_chat_id":"1048@g.us"}'::jsonb, false, null),
    ('${ANONIMO}',  '${ORG_A}', 'Anônimo',  '{}', 'person', '{}'::jsonb, true, now()),
    ('${MESCLADO}', '${ORG_A}', 'Mesclado', '{}', 'person', '{}'::jsonb, false, null),
    ('${OUTRA}',    '${ORG_B}', 'Outra',    '{}', 'person', '{}'::jsonb, false, null);
  update public.contacts set is_merged_into = '${PESSOA}', merged_at = now() where id = '${MESCLADO}';
  insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, is_group, tags, created_at) values
    ('${CONV_1}',        '${ORG_A}', '${PESSOA}',   '${SESSAO_A}', 'open', false, array['time interno', ' VIP ', 'Cliente'], now() - interval '2 days'),
    ('${CONV_2}',        '${ORG_A}', '${PESSOA}',   '${SESSAO_A2}', 'open', false, array['Urgente', 'time interno', '   '], now() - interval '1 day'),
    ('${CONV_CHEIO}',    '${ORG_A}', '${CHEIO}',    '${SESSAO_A}', 'open', false, array['a', 'b', 'c'], now()),
    ('${CONV_GRUPO}',    '${ORG_A}', '${GRUPO}',    '${SESSAO_A}', 'open', true,  array['do-grupo'], now()),
    ('${CONV_ANONIMO}',  '${ORG_A}', '${ANONIMO}',  '${SESSAO_A}', 'open', false, array['anonimo'], now()),
    ('${CONV_MESCLADO}', '${ORG_A}', '${MESCLADO}', '${SESSAO_A}', 'open', false, array['mesclado'], now()),
    ('${CONV_OUTRA}',    '${ORG_B}', '${OUTRA}',    '${SESSAO_B}', 'open', false, array['so-da-b'], now());
`;

/** Roda `corpo` numa transação que sempre volta: o banco compartilhado não guarda nada. */
function naTransacao(corpo: string): string {
  return sql(`begin;\n${corpo}\nrollback;`);
}

/** Tira a trava: o COMMENT da função-marcador. */
const SEM_MARCA = "comment on function public.fn_marca_1048_etiquetas_levadas() is null;";
const COM_MARCA = `select coalesce(obj_description('public.fn_marca_1048_etiquetas_levadas()'::regprocedure, 'pg_proc'), '') like '%[copia_1048_feita]%';`;

const tagsDe = (id: string) =>
  `select coalesce(array_to_string(tags, '|'), '') from public.contacts where id = '${id}';`;

describe("1048: etiquetas de conversa para o contato", () => {
  it("une sem repetir, na organização certa, pula grupo/anonimizado/mesclado, respeita o teto e não toca a conversa", () => {
    const linhas = naTransacao(`
      ${SEM_MARCA}
      ${FIXTURES}
      select count(*) from public.event_log where organization_id in ('${ORG_A}', '${ORG_B}');
      select coalesce(array_to_string(tags, '|'), '') from public.conversations where id = '${CONV_2}';
      ${BLOCO}
      ${tagsDe(PESSOA)}
      ${tagsDe(CHEIO)}
      ${tagsDe(GRUPO)}
      ${tagsDe(ANONIMO)}
      ${tagsDe(MESCLADO)}
      ${tagsDe(OUTRA)}
      select coalesce(array_to_string(tags, '|'), '') from public.conversations where id = '${CONV_2}';
      select count(*) from public.event_log where organization_id in ('${ORG_A}', '${ORG_B}');
      select (metadata->>'etiquetas_que_ficaram_na_conversa') || ',' || (metadata->>'contatos_no_teto')
        from public.api_audit_log where action = '${MARCA}' and organization_id is null
       order by created_at desc limit 1;
    `).split("\n");

    const [eventosAntes, conversaAntes, pessoa, cheio, grupo, anonimo, mesclado, outra, conversaDepois, eventosDepois, fora] =
      linhas;

    // união normalizada, sem repetir "vip", "time interno" uma vez só, vazio descartado,
    // e na ordem da primeira aparição (conversa mais antiga primeiro), depois do que já havia
    // dedupe contra o que o contato TEM, mesmo fora da forma normalizada ("VIP "), e a etiqueta
    // de sistema "cliente" (dono automático) nunca é copiada
    expect(pessoa).toBe("VIP |time interno|urgente");
    expect((pessoa ?? "").split("|")).not.toContain("cliente");
    // teto de 20: entra só "a"; "b" e "c" ficam na conversa e são contados
    expect(cheio).toBe([...DEZENOVE, "a"].join("|"));
    expect(fora).toBe("2,1");
    // grupo, anonimizado e mesclado: nada
    expect(grupo).toBe("");
    expect(anonimo).toBe("");
    expect(mesclado).toBe("");
    // organização B recebe a dela, e só a dela
    expect(outra).toBe("so-da-b");
    expect(pessoa).not.toContain("so-da-b");
    // conversations.tags intacto (inclusive a grafia crua e o vazio)
    expect(conversaDepois).toBe(conversaAntes);
    // nenhum evento: sem disparo em massa de contact.tag_added
    expect(eventosDepois).toBe(eventosAntes);
  });

  it("reaplicado SEM a marca, o SQL não muda nada (idempotente)", () => {
    const linhas = naTransacao(`
      ${SEM_MARCA}
      ${FIXTURES}
      ${BLOCO}
      ${tagsDe(PESSOA)}
      ${tagsDe(CHEIO)}
      ${tagsDe(OUTRA)}
      ${SEM_MARCA}
      ${BLOCO}
      ${tagsDe(PESSOA)}
      ${tagsDe(CHEIO)}
      ${tagsDe(OUTRA)}
    `).split("\n");
    expect(linhas.slice(3, 6)).toEqual(linhas.slice(0, 3));
  });

  it("com a marca da rodada, a cópia não roda de novo: etiqueta nova só da conversa fica só na conversa", () => {
    const linhas = naTransacao(`
      ${SEM_MARCA}
      ${FIXTURES}
      ${BLOCO}
      update public.conversations set tags = tags || array['nova-so-da-conversa'] where id = '${CONV_1}';
      update public.contacts set tags = array_remove(tags, 'urgente') where id = '${PESSOA}';
      ${BLOCO}
      ${tagsDe(PESSOA)}
      ${COM_MARCA}
      delete from public.api_audit_log where action = '${MARCA}';
      ${BLOCO}
      ${tagsDe(PESSOA)}
    `).split("\n");
    // nem a etiqueta nova da conversa subiu, nem a que foi tirada do contato voltou
    expect(linhas[0]).toBe("VIP |time interno");
    expect(linhas[1]).toBe("t");
    // a trava não depende da auditoria: sem a linha (expurgada), a cópia continua sem voltar
    expect(linhas[2]).toBe("VIP |time interno");
  });

  it("o banco instalado já tem a marca (baseline aplicado grava a rodada, mesmo vazia), e o marcador não é RPC", () => {
    expect(sql(COM_MARCA)).toBe("t");
    const f = "public.fn_marca_1048_etiquetas_levadas()";
    expect(
      sql(`select has_function_privilege('anon','${f}','execute')::text || ',' || has_function_privilege('authenticated','${f}','execute')::text;`),
    ).toBe("false,false");
  });
});
