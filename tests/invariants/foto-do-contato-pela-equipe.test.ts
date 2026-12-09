import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_ORG, countAs, seedGov, sql, writeCountAs } from "./gov-helpers";

/**
 * A FOTO DO CONTATO ENVIADA PELA EQUIPE (migration 1238, oficial #5751), no
 * Postgres de verdade, com o baseline que o self-host aplica.
 *
 * 1. `contacts.avatar_source` nasce 'whatsapp' e o CHECK fecha o vocabulário.
 * 2. A anonimização pela RPC do botão da ficha (`fn_lgpd_cascade_redact_contact`,
 *    que não toca na foto) enfileira a foto e zera o ponteiro — pelo gatilho
 *    `trg_contato_anonimizado_esquece_a_foto`. Antes dele o rosto ficava no
 *    bucket com o ponteiro vivo, fora do alcance da varredura de órfãos.
 * 3. Só as duas formas que o produto grava, sob a organização da linha, entram
 *    na fila; um caminho de OUTRA organização só perde o ponteiro.
 * 4. Isolamento entre duas organizações: o admin de uma não lê nem escreve a
 *    foto (caminho, origem) do contato da outra; a anonimização de um contato
 *    não toca no da outra organização.
 */

const ORG_A = "f0705a00-0000-4000-8000-00000000000a";
const ORG_B = "f0705a00-0000-4000-8000-00000000000b";
const MANUAL_A = "f0705a00-0000-4000-8000-0000000000a1";
const CRON_A = "f0705a00-0000-4000-8000-0000000000a2";
const ALHEIO_A = "f0705a00-0000-4000-8000-0000000000a3";
const MANUAL_B = "f0705a00-0000-4000-8000-0000000000b1";

const uuidDoArquivo = "55555555-5555-4555-8555-555555555555";
const caminhoManual = (org: string) => `${org}/avatars/manual/${uuidDoArquivo}.png`;
const caminhoDoCron = (org: string, contato: string) => `${org}/avatars/${contato}.jpg`;

function linha(id: string): { path: string; source: string } {
  const out = sql(
    `select coalesce(avatar_storage_path, '<null>') || '|' || avatar_source from contacts where id = '${id}';`,
  );
  const [path = "", source = ""] = out.split("|");
  return { path, source };
}

function naFila(path: string): string {
  return sql(
    `select coalesce((select organization_id::text || '|' || status from storage_redaction_queue
       where bucket = 'whatsapp-media' and object_path = '${path}'), '<nada>');`,
  );
}

beforeAll(() => {
  seedGov();
  sql(`
    insert into organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'foto-equipe-a', 'Org A', 'Org A'),
      ('${ORG_B}', 'foto-equipe-b', 'Org B', 'Org B')
    on conflict (id) do nothing;
    insert into contacts (id, organization_id, phone_number, avatar_storage_path, avatar_source) values
      ('${MANUAL_A}', '${ORG_A}', '+5511990000001', '${caminhoManual(ORG_A)}', 'manual'),
      ('${CRON_A}',   '${ORG_A}', '+5511990000002', '${caminhoDoCron(ORG_A, CRON_A)}', 'whatsapp'),
      ('${ALHEIO_A}', '${ORG_A}', '+5511990000003', '${caminhoManual(ORG_B).replace(uuidDoArquivo, "66666666-6666-4666-8666-666666666666")}', 'manual'),
      ('${MANUAL_B}', '${ORG_B}', '+5511990000004', '${caminhoManual(ORG_B)}', 'manual')
    on conflict (id) do nothing;
    -- Uma linha TERMINAL de um pedido anterior no caminho estável do cron: a
    -- fila tem de reabri-la, senão o arquivo novo naquele caminho nunca sai.
    insert into storage_redaction_queue (organization_id, bucket, object_path, status, attempts, processed_at)
    values ('${ORG_A}', 'whatsapp-media', '${caminhoDoCron(ORG_A, CRON_A)}', 'deleted', 1, now())
    on conflict (bucket, object_path) do nothing;
  `);
});

afterAll(() => {
  sql(`
    delete from storage_redaction_queue where organization_id in ('${ORG_A}', '${ORG_B}');
    delete from contacts where organization_id in ('${ORG_A}', '${ORG_B}');
    delete from organizations where id in ('${ORG_A}', '${ORG_B}');
  `);
});

describe("1238 — a coluna", () => {
  it("nasce 'whatsapp' e o CHECK recusa valor fora do vocabulário", () => {
    const id = "f0705a00-0000-4000-8000-0000000000a9";
    // Um comando por chamada: o `sql()` deste repositório devolve também as
    // etiquetas de comando (`INSERT 0 1`, `DELETE 1`) de um bloco com vários.
    sql(`insert into contacts (id, organization_id, phone_number) values ('${id}', '${ORG_A}', '+5511990000009');`);
    const origem = sql(`select avatar_source from contacts where id = '${id}';`);
    sql(`delete from contacts where id = '${id}';`);
    expect(origem).toBe("whatsapp");
    expect(() =>
      sql(`update contacts set avatar_source = 'gravatar' where id = '${MANUAL_A}';`),
    ).toThrow(/contacts_avatar_source_check/);
  });
});

describe("1238 — isolamento entre duas organizações", () => {
  it("o admin de uma organização não lê nem altera a foto do contato da outra", () => {
    // CONTROLE: o mesmo admin enxerga contatos da própria organização pela mesma
    // coluna — sem isto o zero abaixo poderia ser só a coluna sem grant.
    expect(
      countAs(GOV_ADMIN, `select count(*) from contacts where organization_id = '${GOV_ORG}' and avatar_source is not null;`),
    ).toBeGreaterThan(0);

    expect(
      countAs(GOV_ADMIN, `select count(*) from contacts where id = '${MANUAL_B}' and avatar_storage_path is not null;`),
    ).toBe(0);
    expect(
      writeCountAs(
        GOV_ADMIN,
        `update contacts set avatar_source = 'whatsapp', avatar_storage_path = null where id = '${MANUAL_B}'`,
      ),
    ).toBe(0);
    expect(linha(MANUAL_B)).toEqual({ path: caminhoManual(ORG_B), source: "manual" });
  });
});

describe("1238 — a anonimização do botão leva a foto", () => {
  it("foto da equipe: entra na fila desta organização e o ponteiro sai; a outra organização fica intacta", () => {
    sql(`select fn_lgpd_cascade_redact_contact('${ORG_A}', '${MANUAL_A}', null);`);

    expect(linha(MANUAL_A).path).toBe("<null>");
    expect(naFila(caminhoManual(ORG_A))).toBe(`${ORG_A}|pending`);

    // A outra organização, com o mesmo nome de arquivo sob o prefixo DELA, não é tocada.
    expect(linha(MANUAL_B)).toEqual({ path: caminhoManual(ORG_B), source: "manual" });
    expect(naFila(caminhoManual(ORG_B))).toBe("<nada>");
  });

  it("foto do cron: a linha terminal do mesmo caminho é REABERTA", () => {
    sql(`select fn_lgpd_cascade_redact_contact('${ORG_A}', '${CRON_A}', null);`);

    expect(linha(CRON_A).path).toBe("<null>");
    expect(naFila(caminhoDoCron(ORG_A, CRON_A))).toBe(`${ORG_A}|pending`);
  });

  it("caminho sob OUTRA organização nunca vira pedido de remoção, mas o ponteiro sai", () => {
    const alheio = linha(ALHEIO_A).path;
    expect(alheio.startsWith(`${ORG_B}/`)).toBe(true);

    sql(`select fn_lgpd_cascade_redact_contact('${ORG_A}', '${ALHEIO_A}', null);`);

    expect(linha(ALHEIO_A).path).toBe("<null>");
    expect(naFila(alheio)).toBe("<nada>");
  });

  it("escrita posterior num contato já anonimizado não grava a foto de volta", () => {
    sql(`update contacts set avatar_storage_path = '${caminhoManual(ORG_A)}' where id = '${MANUAL_A}';`);
    expect(linha(MANUAL_A).path).toBe("<null>");
  });
});
