/**
 * Migration 1072: várias chaves de `organizations.settings` num UPDATE só
 * (`fn_atualizar_settings_da_organizacao_em_lote`) e o servidor MCP externo pelo
 * banco (`fn_definir_servidor_mcp_externo`). Contra o banco que o self-host
 * instala.
 *
 * Roda via `pnpm test:db tests/invariants/settings-da-organizacao-em-lote.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

if (!process.env.TEST_DB_CONTAINER) throw new Error("Rode via pnpm test:db");
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 4,
});

const org = randomUUID();
const outraOrg = randomUUID();
const INICIAL = { conversions: { report_via_channel: true }, crm: { cliente_pela_agenda: true }, mfa: "x" };

async function lote(pares: unknown, organizationId = org): Promise<number> {
  const { rows } = await pool.query("select public.fn_atualizar_settings_da_organizacao_em_lote($1,$2::jsonb) as n", [
    organizationId,
    JSON.stringify(pares),
  ]);
  return rows[0].n as number;
}
async function linha(organizationId = org) {
  const { rows } = await pool.query(
    `select settings, encode(mcp_externo_chave_encrypted,'hex') as enc, encode(mcp_externo_chave_iv,'hex') as iv,
            encode(mcp_externo_chave_tag,'hex') as tag, mcp_externo_chave_last4 as last4
       from organizations where id=$1`,
    [organizationId],
  );
  return rows[0] as { settings: Record<string, unknown>; enc: string | null; iv: string | null; tag: string | null; last4: string | null };
}
async function mcp(endpoint: string | null, chave: [string, string, string, string] | null, organizationId = org) {
  const { rows } = await pool.query(
    `select public.fn_definir_servidor_mcp_externo($1,$2,decode($3,'hex'),decode($4,'hex'),decode($5,'hex'),$6) as n`,
    [organizationId, endpoint, chave?.[0] ?? null, chave?.[1] ?? null, chave?.[2] ?? null, chave?.[3] ?? null],
  );
  return rows[0].n as number;
}
async function privilegios(assinatura: string) {
  const { rows } = await pool.query(
    `select has_function_privilege('anon',$1,'execute') as anon,
            has_function_privilege('authenticated',$1,'execute') as membro,
            has_function_privilege('service_role',$1,'execute') as servidor`,
    [assinatura],
  );
  return rows[0];
}

beforeAll(async () => {
  for (const id of [org, outraOrg]) {
    await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Teste','Teste')", [id]);
  }
});
beforeEach(async () => {
  await pool.query(
    `update organizations set settings=$2::jsonb, mcp_externo_chave_encrypted=null, mcp_externo_chave_iv=null,
            mcp_externo_chave_tag=null, mcp_externo_chave_last4=null where id = any($1::uuid[])`,
    [[org, outraOrg], JSON.stringify(INICIAL)],
  );
});
afterAll(async () => {
  await pool.end();
});

describe("1072: fn_atualizar_settings_da_organizacao_em_lote", () => {
  it("grava todos os pares numa chamada e preserva as outras chaves", async () => {
    const n = await lote([
      { caminho: ["conversions", "meta_page_id"], valor: "123" },
      { caminho: ["conversions", "meta_whatsapp_business_account_id"], valor: "456" },
      { caminho: ["proposals", "enabled"], valor: true },
    ]);
    expect(n).toBe(1);
    expect((await linha()).settings).toEqual({
      ...INICIAL,
      conversions: { report_via_channel: true, meta_page_id: "123", meta_whatsapp_business_account_id: "456" },
      proposals: { enabled: true },
    });
    expect((await linha(outraOrg)).settings).toEqual(INICIAL);
  });

  it("valor nulo remove a folha; pares aplicados em ordem", async () => {
    await lote([
      { caminho: ["crm", "pos_venda_dias"], valor: 2 },
      { caminho: ["crm", "cliente_pela_agenda"], valor: null },
      { caminho: ["crm", "pos_venda_dias"], valor: 5 },
    ]);
    expect((await linha()).settings.crm).toEqual({ pos_venda_dias: 5 });
  });

  it.each([
    ["atravessa valor que não é objeto", [{ caminho: ["mfa", "x"], valor: 1 }], "atravessa_valor_que_nao_e_objeto"],
    ["item vazio", [{ caminho: ["crm", " "], valor: 1 }], "caminho_invalido"],
    ["caminho vazio", [{ caminho: [], valor: 1 }], "caminho_invalido"],
    ["fundo demais", [{ caminho: ["a", "b", "c", "d", "e"], valor: 1 }], "caminho_invalido"],
    ["item que não é texto", [{ caminho: ["crm", 1], valor: 1 }], "pares_invalidos"],
    ["par sem a chave valor", [{ caminho: ["crm", "y"] }], "pares_invalidos"],
    ["par que não é objeto", ["crm"], "pares_invalidos"],
  ])("um par inválido (%s) desfaz os outros: nada é gravado", async (_nome, invalido, erro) => {
    const antes = await linha();
    await expect(
      lote([{ caminho: ["conversions", "meta_page_id"], valor: "999" }, ...invalido, { caminho: ["novo"], valor: 1 }]),
    ).rejects.toThrow(erro);
    expect((await linha()).settings).toEqual(antes.settings);
  });

  it("recusa lista vazia, objeto no lugar da lista e lote grande demais", async () => {
    await expect(lote([])).rejects.toThrow("pares_invalidos");
    await expect(lote({ caminho: ["x"], valor: 1 })).rejects.toThrow("pares_invalidos");
    const muitos = Array.from({ length: 33 }, (_, i) => ({ caminho: [`k${i}`], valor: i }));
    await expect(lote(muitos)).rejects.toThrow("pares_invalidos");
    expect((await linha()).settings).toEqual(INICIAL);
  });

  it("organização inexistente devolve 0 linhas, sem criar nada", async () => {
    const fantasma = randomUUID();
    expect(await lote([{ caminho: ["x"], valor: 1 }], fantasma)).toBe(0);
    const { rows } = await pool.query("select count(*)::int as n from organizations where id=$1", [fantasma]);
    expect(rows[0].n).toBe(0);
  });

  it("dois lotes concorrentes de chaves diferentes não se apagam", async () => {
    await Promise.all([
      lote([{ caminho: ["a", "um"], valor: 1 }, { caminho: ["a", "dois"], valor: 2 }]),
      lote([{ caminho: ["b", "um"], valor: 1 }, { caminho: ["b", "dois"], valor: 2 }]),
    ]);
    const s = (await linha()).settings;
    expect(s.a).toEqual({ um: 1, dois: 2 });
    expect(s.b).toEqual({ um: 1, dois: 2 });
    expect(s.mfa).toBe("x");
  });

  it("só o servidor executa: anon e authenticated não têm EXECUTE", async () => {
    expect(await privilegios("fn_atualizar_settings_da_organizacao_em_lote(uuid,jsonb)")).toEqual({
      anon: false,
      membro: false,
      servidor: true,
    });
  });
});

describe("1072: fn_definir_servidor_mcp_externo", () => {
  const CHAVE: [string, string, string, string] = ["aa01", "bb02", "cc03", "abcd"];

  it("grava o bolso e as colunas juntos, sem tocar nas outras chaves", async () => {
    expect(await mcp("https://erp.loja/mcp", CHAVE)).toBe(1);
    const l = await linha();
    expect(l.settings).toEqual({ ...INICIAL, mcp_externo: { endpoint: "https://erp.loja/mcp" } });
    expect([l.enc, l.iv, l.tag, l.last4]).toEqual(CHAVE);
    expect((await linha(outraOrg)).settings).toEqual(INICIAL);
  });

  it("substitui o bolso inteiro (nada de chave antiga dentro do jsonb)", async () => {
    await pool.query(
      `update organizations set settings = settings || '{"mcp_externo":{"endpoint":"https://velho","chave":"vazada"}}' where id=$1`,
      [org],
    );
    await mcp("https://novo/mcp", CHAVE);
    expect((await linha()).settings.mcp_externo).toEqual({ endpoint: "https://novo/mcp" });
  });

  it("endpoint nulo apaga bolso e colunas juntos", async () => {
    await mcp("https://erp.loja/mcp", CHAVE);
    expect(await mcp(null, null)).toBe(1);
    const l = await linha();
    expect(l.settings).toEqual(INICIAL);
    expect([l.enc, l.iv, l.tag, l.last4]).toEqual([null, null, null, null]);
  });

  it("meio-estado é recusado e nada muda", async () => {
    await mcp("https://erp.loja/mcp", CHAVE);
    const antes = await linha();
    await expect(mcp("https://outro/mcp", null)).rejects.toThrow("servidor_mcp_externo_meio_estado");
    await expect(mcp(null, CHAVE)).rejects.toThrow("servidor_mcp_externo_meio_estado");
    await expect(
      pool.query(
        "select public.fn_definir_servidor_mcp_externo($1,'https://x/mcp',decode('aa','hex'),null,decode('cc','hex'),'abcd')",
        [org],
      ),
    ).rejects.toThrow("servidor_mcp_externo_meio_estado");
    expect(await linha()).toEqual(antes);
  });

  it("organização inexistente devolve 0 linhas", async () => {
    expect(await mcp("https://erp.loja/mcp", CHAVE, randomUUID())).toBe(0);
  });

  it("só o servidor executa: anon e authenticated não têm EXECUTE", async () => {
    expect(await privilegios("fn_definir_servidor_mcp_externo(uuid,text,bytea,bytea,bytea,text)")).toEqual({
      anon: false,
      membro: false,
      servidor: true,
    });
  });
});

describe("1072: núcleos comuns", () => {
  it("nenhum dos dois é executável por anon ou authenticated", async () => {
    for (const assinatura of [
      "fn_settings_da_organizacao_aplicar(jsonb,text[],jsonb)",
      "fn_settings_da_organizacao_exigir_permissao(uuid)",
    ]) {
      const p = await privilegios(assinatura);
      expect({ assinatura, anon: p.anon, membro: p.membro }).toEqual({ assinatura, anon: false, membro: false });
    }
  });

  it("a função de uma chave usa o mesmo núcleo: mesma recusa que o lote", async () => {
    await expect(
      pool.query("select public.fn_atualizar_setting_da_organizacao($1,$2,'1'::jsonb)", [org, ["mfa", "x"]]),
    ).rejects.toThrow("atravessa_valor_que_nao_e_objeto");
    const { rows } = await pool.query(
      "select pg_get_functiondef('public.fn_atualizar_setting_da_organizacao(uuid,text[],jsonb)'::regprocedure) as d",
    );
    expect(rows[0].d).toContain("fn_settings_da_organizacao_aplicar");
    expect(rows[0].d).toContain("fn_settings_da_organizacao_exigir_permissao");
  });
});
