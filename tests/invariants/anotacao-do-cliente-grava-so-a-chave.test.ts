import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";

import { patchContactHandler } from "@/app/api/v1/contacts/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";

import { pgComoSupabase } from "../pg-como-supabase";

// Mesmo recorte de `contato-consent-e-auditoria.test.ts`: o CPF não é o que se mede aqui.
vi.mock("@/lib/contacts/cpf-do-contato", () => ({
  cifrarCpfDoContato: async (cpf: string) => `cifrado(${cpf})`,
  idsComCpf: async () => ({ ids: new Set<string>(), error: null }),
  idsPorHashDeCpf: async () => ({ ids: [], error: null }),
  gravarCpfDoContatoPorUsuario: async () => null,
}));

/**
 * ANOTAÇÃO DO CLIENTE — o servidor troca SÓ a chave, e recusa a escrita velha.
 *
 * O defeito: a lateral do Inbox relia a ficha e mandava `custom_fields` INTEIRO
 * no PATCH, que SUBSTITUI o mapa. Duas pessoas editando a anotação: a última
 * gravação vencia e a primeira sumia; e o que outro caminho gravasse entre a
 * releitura e o PATCH também sumia.
 *
 * O conserto (`patchContactHandler`, campo `anotacao`): o servidor monta o mapa a
 * partir da ficha que ELE lê, troca só a chave, e devolve 409
 * `conflito_de_edicao` quando a anotação já não é a que a tela abriu
 * (`anterior`) — ou quando a linha mudou entre a leitura e a escrita
 * (`updated_at` na condição do UPDATE).
 *
 * Roda a FUNÇÃO contra Postgres real (`pgComoSupabase` troca só o transporte).
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

// O PostgREST devolve `timestamptz` como TEXTO, com microssegundos; o `pg` cru
// devolveria `Date` (milissegundos) e a trava por `updated_at` nunca casaria —
// um artefato do transporte, não do código. Aqui o transporte imita o PostgREST.
pg.types.setTypeParser(1184, (valor: string) => valor);

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 3,
});
const db = pgComoSupabase(pool);

const ORG = "a7a7a7a7-0000-4000-8000-000000000001";
const USUARIO = "a7a7a7a7-0000-4000-8000-0000000000a1";

function ctx(): HandlerCtx {
  return { organization_id: ORG, actor: { type: "user", id: USUARIO }, requestId: "req-anotacao" };
}

async function criarContato(customFields: Record<string, unknown>): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, display_name, source, custom_fields)
     values ($1, 'Cliente da Anotação', 'manual', $2::jsonb) returning id`,
    [ORG, JSON.stringify(customFields)],
  );
  return rows[0]!.id;
}

async function camposDe(id: string): Promise<Record<string, unknown>> {
  const { rows } = await pool.query<{ custom_fields: Record<string, unknown> }>(
    "select custom_fields from contacts where id = $1",
    [id],
  );
  return rows[0]!.custom_fields ?? {};
}

async function erroDe(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
  throw new Error("esperava ApiError, a chamada passou");
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'org-anotacao', 'Anotação LTDA', 'Anotação') on conflict (id) do nothing`,
    [ORG],
  );
});

afterAll(async () => {
  await pool.query("delete from organizations where id = $1", [ORG]);
  await pool.end();
});

describe("anotação do cliente — o servidor troca só a chave", () => {
  // SABOTAGEM: montar o mapa a partir do corpo (e não da ficha lida) apaga `tamanho`.
  it("grava a anotação e preserva o campo que outro caminho gravou depois que a tela abriu", async () => {
    const id = await criarContato({ diag_observacoes: "Antiga." });
    // Outro caminho grava um campo DEPOIS que a lateral abriu a edição.
    await pool.query(
      `update contacts set custom_fields = custom_fields || '{"tamanho":"M"}'::jsonb where id = $1`,
      [id],
    );

    await patchContactHandler(db, ctx(), id, { anotacao: { texto: "Nova.", anterior: "Antiga." } } as never);

    expect(await camposDe(id)).toEqual({ tamanho: "M", diag_observacoes: "Nova." });
  });

  // SABOTAGEM: tirar a comparação com `anterior` → a escrita velha vence e a da colega some.
  it("409 quando outra pessoa salvou a anotação no meio — e nada é gravado", async () => {
    const id = await criarContato({ diag_observacoes: "Escrita pela colega.", tamanho: "G" });

    const err = await erroDe(
      patchContactHandler(db, ctx(), id, { anotacao: { texto: "Minha.", anterior: "Antiga." } } as never),
    );

    expect(err.status).toBe(409);
    expect(err.code).toBe("conflito_de_edicao");
    expect(await camposDe(id)).toEqual({ diag_observacoes: "Escrita pela colega.", tamanho: "G" });
  });

  it("texto vazio tira a chave e deixa o resto", async () => {
    const id = await criarContato({ diag_observacoes: "Antiga.", tamanho: "G" });

    await patchContactHandler(db, ctx(), id, { anotacao: { texto: "  ", anterior: "Antiga." } } as never);

    expect(await camposDe(id)).toEqual({ tamanho: "G" });
  });

  it("anotação junto com custom_fields é recusada (400), sem gravar", async () => {
    const id = await criarContato({ tamanho: "G" });

    const err = await erroDe(
      patchContactHandler(db, ctx(), id, {
        anotacao: { texto: "x", anterior: "" },
        custom_fields: { tamanho: "P" },
      } as never),
    );

    expect(err.status).toBe(400);
    expect(await camposDe(id)).toEqual({ tamanho: "G" });
  });

  it("contato de OUTRA organização: 404, nunca grava", async () => {
    const id = await criarContato({});
    const err = await erroDe(
      patchContactHandler(
        db,
        { ...ctx(), organization_id: "a7a7a7a7-0000-4000-8000-0000000000ff" },
        id,
        { anotacao: { texto: "x", anterior: "" } } as never,
      ),
    );
    expect(err.status).toBe(404);
    expect(await camposDe(id)).toEqual({});
  });
});
