/**
 * C20 do v49 (migration 1046) — "IA aplica sozinha" por etiqueta.
 *
 * Contra os handlers REAIS (`crm_manage_tags`, `aplicarEtiquetas`, a régua pura e
 * o schema da rota), com o banco simulado na fronteira do Supabase:
 *   - agente de IA: marcada aplica, desmarcada vira sugestão, fora do vocabulário
 *     é recusada; remover só tira as marcadas (as demais voltam recusadas);
 *   - pessoa e token de integração aplicam como sempre;
 *   - a timeline do negócio diz que foi a IA;
 *   - a migration e o apêndice do baseline andam juntos e no lugar certo.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { crmManageTags } from "@/lib/mcp/tools/governance";
import type { McpContext } from "@/lib/mcp/types";
import { vocabularioDeTagsSchema } from "@/lib/schemas/tags";
import {
  chaveIaAplica,
  chavesDoVocabularioEmSettings,
  classificarEtiquetasDaIa,
  etiquetasQueAIaAplica,
} from "@/lib/tags/ia-aplica";

vi.mock("@/lib/audit", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

const ORG = "22222222-2222-4222-8222-222222222222";
const LEAD = "44444444-4444-4444-8444-444444444444";
const CONTATO = "55555555-5555-4555-8555-555555555555";
const AGENTE = "66666666-6666-4666-8666-666666666666";
const RUN = "77777777-7777-4777-8777-777777777777";

// ---------------------------------------------------------------------------
// banco simulado (fronteira do Supabase)
// ---------------------------------------------------------------------------

interface Banco {
  settings: Record<string, unknown>;
  /** Linha do alvo (`tags`, `contact_id`) por tabela. */
  alvos: Record<string, { id: string; tags: string[]; contact_id?: string | null }>;
  /** Etiquetas "em uso" que `fn_vocabulario_de_tags_pagina` devolve. */
  emUso: string[];
  /** Chaves (`alvo|tag`) que o índice único de pendente já tem. */
  pendentes: Set<string>;
  updates: Array<{ table: string; values: Record<string, unknown> }>;
  inserts: Array<{ table: string; values: Record<string, unknown> }>;
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
}

function novoBanco(over: Partial<Banco> = {}): Banco {
  return {
    alvos: {},
    emUso: [],
    pendentes: new Set(),
    updates: [],
    inserts: [],
    rpcs: [],
    ...over,
    // A régua só vale no novo visual: os casos ligam a empresa, salvo quando dizem o contrário.
    settings: { redesign: { ligado: true }, ...over.settings },
  };
}

function supabaseDe(db: Banco) {
  const from = (table: string) => {
    const filtros: Record<string, unknown> = {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select: () => chain,
      eq: (col: string, val: unknown) => {
        filtros[col] = val;
        return chain;
      },
      gte: () => chain,
      limit: () => chain,
      update: (values: Record<string, unknown>) => {
        db.updates.push({ table, values });
        return chain;
      },
      insert: (values: Record<string, unknown>) => {
        db.inserts.push({ table, values });
        if (table === "ai_tag_suggestions") {
          const alvo = (values.lead_id ?? values.contact_id ?? values.conversation_id) as string;
          const chave = `${alvo}|${String(values.tag)}`;
          if (db.pendentes.has(chave)) return Promise.resolve({ data: null, error: { code: "23505", message: "dup" } });
          db.pendentes.add(chave);
        }
        return Promise.resolve({ data: null, error: null });
      },
      maybeSingle: () => {
        // `organizations` filtra por `id`; as outras tabelas, por `organization_id`.
        if (table === "organizations")
          return Promise.resolve({ data: filtros.id === ORG ? { settings: db.settings } : null, error: null });
        if (filtros.organization_id !== ORG) return Promise.resolve({ data: null, error: null });
        const linha = db.alvos[table];
        return Promise.resolve({ data: linha && linha.id === filtros.id ? linha : null, error: null });
      },
      then: (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(res),
    };
    return chain;
  };
  return {
    from,
    rpc: (fn: string, args: Record<string, unknown>) => {
      db.rpcs.push({ fn, args });
      if (fn === "fn_vocabulario_de_tags_pagina") {
        const busca = String(args.p_busca ?? "");
        const items = db.emUso.filter((t) => t.toLowerCase().includes(busca)).map((tag) => ({ tag }));
        return Promise.resolve({ data: { total: items.length, items }, error: null });
      }
      // A escrita no CONTATO passa pelo módulo do contato (junção atômica no banco):
      // as funções da 0682 e da 1180, com a semântica do SQL.
      const contato = db.alvos.contacts;
      if (fn === "fn_contato_adicionar_etiquetas") {
        if (!contato || args.p_org !== ORG || args.p_contato !== contato.id) return Promise.resolve({ data: null, error: null });
        const adicionadas = (args.p_etiquetas as string[]).filter((t) => !contato.tags.includes(t));
        contato.tags = [...contato.tags, ...adicionadas];
        return Promise.resolve({ data: { tags: contato.tags, adicionadas }, error: null });
      }
      if (fn === "fn_contato_remover_etiquetas") {
        if (!contato || args.p_org !== ORG || args.p_contato !== contato.id) return Promise.resolve({ data: null, error: null });
        const pedidas = (args.p_etiquetas as string[]).map((t) => t.trim().toLowerCase());
        const removidas = contato.tags.filter((t) => pedidas.includes(t.trim().toLowerCase()));
        contato.tags = contato.tags.filter((t) => !removidas.includes(t));
        return Promise.resolve({ data: { tags: contato.tags, removidas }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
}

function ctxDe(db: Banco, actor: McpContext["actor"]): McpContext {
  return {
    organizationId: ORG,
    role: "ai_operator",
    actor,
    apiTokenId: "tok",
    requestId: RUN,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supabase: supabaseDe(db) as any,
  } as McpContext;
}

const IA: McpContext["actor"] = { type: "ai_agent", id: RUN, agent_id: AGENTE, role: "ai_operator" };

// ---------------------------------------------------------------------------
// a régua pura
// ---------------------------------------------------------------------------

describe("régua de 'IA aplica sozinha'", () => {
  const settings = {
    tags: ["antiga", { tag: "Lead Quente" }, { tag: "orcamento", ia_aplica: true }, { tag: "vip" }],
    canonical_conversation_tags: ["urgente"],
    // A marca mora À PARTE: "excluida" sobrou de uma etiqueta que saiu do vocabulário.
    tags_ia_aplica: ["Lead Quente ", "excluida", 7],
  };

  it("lê as marcadas do campo à parte, pela chave canônica; `ia_aplica` na entrada curada não vale mais", () => {
    expect([...etiquetasQueAIaAplica(settings)].sort()).toEqual(["excluida", "lead quente"]);
    expect([...etiquetasQueAIaAplica({ tags_ia_aplica: "lixo" })]).toEqual([]);
    expect([...etiquetasQueAIaAplica(null)]).toEqual([]);
  });

  it("a chave corta em 40 caracteres, como o `left(lower(btrim()), 40)` do banco", () => {
    const longa = "x".repeat(50);
    expect(chaveIaAplica(`  ${longa.toUpperCase()} `)).toBe("x".repeat(40));
    expect(etiquetasQueAIaAplica({ tags_ia_aplica: [longa] }).has(chaveIaAplica(longa))).toBe(true);
  });

  it("marca que sobrou de etiqueta excluída não autoriza a IA a recriá-la: fora do vocabulário é recusada", () => {
    const r = classificarEtiquetasDaIa(
      ["excluida"],
      etiquetasQueAIaAplica(settings),
      chavesDoVocabularioEmSettings(settings),
    );
    expect(r).toEqual({ aplicar: [], sugerir: [], recusar: ["excluida"] });
  });

  it("o vocabulário em settings junta texto, objeto e sementes — e não o campo das marcadas", () => {
    expect([...chavesDoVocabularioEmSettings(settings)].sort()).toEqual([
      "antiga",
      "lead quente",
      "orcamento",
      "urgente",
      "vip",
    ]);
  });

  it("classifica em aplicar / sugerir / recusar, sem duplicata e na ordem pedida", () => {
    const r = classificarEtiquetasDaIa(
      ["lead quente", "vip", "inventada", "LEAD QUENTE", "orcamento"],
      etiquetasQueAIaAplica(settings),
      chavesDoVocabularioEmSettings(settings),
    );
    expect(r).toEqual({ aplicar: ["lead quente"], sugerir: ["vip", "orcamento"], recusar: ["inventada"] });
  });
});

// ---------------------------------------------------------------------------
// crm_manage_tags com o agente de IA
// ---------------------------------------------------------------------------

describe("crm_manage_tags — agente de IA (1046)", () => {
  it("marcada aplica, desmarcada vira sugestão, fora do vocabulário é recusada", async () => {
    const db = novoBanco({
      settings: { tags: ["quente", { tag: "vip" }], tags_ia_aplica: ["quente"] },
      alvos: { crm_leads: { id: LEAD, tags: [], contact_id: CONTATO } },
    });
    const res = (await crmManageTags.handler(
      { target_kind: "lead", target_id: LEAD, add: ["Quente", "VIP", "inventada"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;

    expect(res).toMatchObject({ aplicadas: ["quente"], sugeridas: ["vip"], recusadas: ["inventada"], tags: ["quente"] });
    // Só a marcada foi gravada no negócio.
    expect(db.updates).toContainEqual({ table: "crm_leads", values: { tags: ["quente"] } });
    expect(db.updates.some((u) => JSON.stringify(u.values).includes("vip"))).toBe(false);
    // A desmarcada nasceu como sugestão, com o agente e o alvo certos.
    expect(db.inserts).toContainEqual({
      table: "ai_tag_suggestions",
      values: { organization_id: ORG, lead_id: LEAD, tag: "vip", proposed_by_agent_id: AGENTE },
    });
    expect(db.inserts.some((i) => i.table === "ai_tag_suggestions" && i.values.tag === "inventada")).toBe(false);
  });

  it("a timeline do negócio registra que foi a IA (actor_kind 'ai', agente e o run como lastro)", async () => {
    const db = novoBanco({
      settings: { tags: ["quente"], tags_ia_aplica: ["quente"] },
      alvos: { crm_leads: { id: LEAD, tags: [], contact_id: CONTATO } },
    });
    await crmManageTags.handler({ target_kind: "lead", target_id: LEAD, add: ["quente"] }, ctxDe(db, IA));

    const atividade = db.inserts.find((i) => i.table === "crm_lead_activities");
    expect(atividade?.values).toMatchObject({
      lead_id: LEAD,
      type: "lead_edited",
      actor_kind: "ai",
      actor_agent_id: AGENTE,
      evidence: { run_ids: [RUN] },
    });
  });

  it("etiqueta só 'em uso' (fora de settings) conta como vocabulário e vira sugestão", async () => {
    const db = novoBanco({
      alvos: { contacts: { id: CONTATO, tags: [] } },
      emUso: ["cliente-antigo", "cliente-antigo-2"],
    });
    const res = (await crmManageTags.handler(
      { target_kind: "contact", target_id: CONTATO, add: ["cliente-antigo"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;

    expect(res).toMatchObject({ aplicadas: [], sugeridas: ["cliente-antigo"], recusadas: [] });
    expect(db.rpcs).toContainEqual({
      fn: "fn_vocabulario_de_tags_pagina",
      args: { p_org: ORG, p_busca: "cliente-antigo", p_offset: 0, p_limit: 200 },
    });
    // Nada foi gravado no contato.
    expect(db.updates.filter((u) => u.table === "contacts")).toEqual([]);
  });

  it("sugestão repetida (já pendente) não quebra nem duplica", async () => {
    const db = novoBanco({
      settings: { tags: [{ tag: "vip" }] },
      alvos: { contacts: { id: CONTATO, tags: [] } },
      pendentes: new Set([`${CONTATO}|vip`]),
    });
    const res = (await crmManageTags.handler(
      { target_kind: "contact", target_id: CONTATO, add: ["vip"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;
    expect(res).toMatchObject({ sugeridas: ["vip"] });
    expect(db.pendentes.size).toBe(1);
  });

  it("etiqueta que o alvo já tem não vira sugestão", async () => {
    const db = novoBanco({
      settings: { tags: [{ tag: "vip" }] },
      alvos: { contacts: { id: CONTATO, tags: ["vip"] } },
    });
    const res = (await crmManageTags.handler(
      { target_kind: "contact", target_id: CONTATO, add: ["vip"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;
    expect(res).toMatchObject({ aplicadas: ["vip"], sugeridas: [] });
    expect(db.inserts.some((i) => i.table === "ai_tag_suggestions")).toBe(false);
  });

  it("pessoa pela MCP não ganha atividade na timeline (como antes)", async () => {
    const db = novoBanco({ alvos: { crm_leads: { id: LEAD, tags: [], contact_id: CONTATO } } });
    await crmManageTags.handler(
      { target_kind: "lead", target_id: LEAD, add: ["qualquer"] },
      ctxDe(db, { type: "user", id: "11111111-1111-4111-8111-111111111111" }),
    );
    expect(db.inserts.some((i) => i.table === "crm_lead_activities")).toBe(false);
  });

  it("sugestão para alvo de outra organização é recusada", async () => {
    const db = novoBanco({ settings: { tags: [{ tag: "vip" }] } });
    await expect(
      crmManageTags.handler({ target_kind: "contact", target_id: CONTATO, add: ["vip"] }, ctxDe(db, IA)),
    ).rejects.toThrow(/target_not_found/);
    expect(db.inserts.filter((i) => i.table === "ai_tag_suggestions")).toEqual([]);
  });

  it("remover: a IA só tira a marcada ia_aplica; a desmarcada é recusada e fica no contato", async () => {
    const db = novoBanco({
      settings: { tags: [{ tag: "vip" }, { tag: "quente" }], tags_ia_aplica: ["quente"] },
      alvos: { contacts: { id: CONTATO, tags: ["vip", "quente", "outra"] } },
    });
    const res = (await crmManageTags.handler(
      { target_kind: "contact", target_id: CONTATO, remove: ["vip", "quente"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;
    expect(res).toMatchObject({ target_kind: "contact", target_id: CONTATO, tags: ["vip", "outra"], remocoes_recusadas: ["vip"] });
    expect(res.aviso_remocao).toMatch(/IA aplica sozinha/);
    expect(db.alvos.contacts!.tags).toEqual(["vip", "outra"]);
  });

  it("remover só desmarcadas: nada sai, e o retorno diz que foi recusado", async () => {
    const db = novoBanco({
      settings: { tags: [{ tag: "vip" }] },
      alvos: { contacts: { id: CONTATO, tags: ["vip", "outra"] } },
    });
    const res = (await crmManageTags.handler(
      { target_kind: "contact", target_id: CONTATO, remove: ["vip"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;
    expect(res).toMatchObject({ removidas: [], remocoes_recusadas: ["vip"] });
    expect(db.alvos.contacts!.tags).toEqual(["vip", "outra"]);
    expect(db.rpcs.some((r) => r.fn === "fn_contato_remover_etiquetas")).toBe(false);
  });

  it("controle — pessoa remove qualquer etiqueta, marcada ou não", async () => {
    const db = novoBanco({
      settings: { tags: [{ tag: "vip" }] },
      alvos: { contacts: { id: CONTATO, tags: ["vip", "outra"] } },
    });
    const res = (await crmManageTags.handler(
      { target_kind: "contact", target_id: CONTATO, remove: ["vip"] },
      ctxDe(db, { type: "user", id: "11111111-1111-4111-8111-111111111111" }),
    )) as Record<string, unknown>;
    expect(res).toEqual({ target_kind: "contact", target_id: CONTATO, tags: ["outra"] });
  });
});

describe("crm_manage_tags — contato pessoal (spec 21)", () => {
  it("contato marcado como pessoal: 403 e nada gravado, nem pelo contato nem pelo negócio dele", async () => {
    const db = novoBanco({
      alvos: {
        contacts: { id: CONTATO, tags: [], is_personal: true } as never,
        crm_leads: { id: LEAD, tags: [], contact_id: CONTATO },
      },
    });
    const token = { type: "api_token", id: "tok" } as McpContext["actor"];
    await expect(
      crmManageTags.handler({ target_kind: "contact", target_id: CONTATO, add: ["vip"] }, ctxDe(db, token)),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      crmManageTags.handler({ target_kind: "lead", target_id: LEAD, add: ["vip"] }, ctxDe(db, token)),
    ).rejects.toMatchObject({ status: 403 });
    expect(db.rpcs.some((r) => r.fn.startsWith("fn_contato") || r.fn.startsWith("fn_lead"))).toBe(false);
    expect(db.updates).toEqual([]);
  });
});

describe("crm_manage_tags — empresa no visual antigo", () => {
  it("sem o novo visual a régua não vale: a IA aplica como antes, sem fila nem vocabulário", async () => {
    const db = novoBanco({
      settings: { redesign: { ligado: false }, tags: [{ tag: "vip" }] },
      alvos: { contacts: { id: CONTATO, tags: [] } },
    });
    const res = (await crmManageTags.handler(
      { target_kind: "contact", target_id: CONTATO, add: ["vip", "inventada"] },
      ctxDe(db, IA),
    )) as Record<string, unknown>;
    expect(res).toEqual({ target_kind: "contact", target_id: CONTATO, tags: ["vip", "inventada"] });
    expect(db.inserts.some((i) => i.table === "ai_tag_suggestions")).toBe(false);
  });
});

describe("crm_manage_tags — pessoa e integração aplicam como sempre", () => {
  it("token de integração aplica etiqueta desmarcada e até nova, sem passar pelo vocabulário", async () => {
    const db = novoBanco({
      settings: { tags: [{ tag: "vip" }] },
      alvos: { contacts: { id: CONTATO, tags: [] } },
    });
    const res = (await crmManageTags.handler(
      { target_kind: "contact", target_id: CONTATO, add: ["vip", "nova-do-n8n"] },
      ctxDe(db, { type: "api_token", id: "tok" }),
    )) as Record<string, unknown>;
    expect(res).toEqual({ target_kind: "contact", target_id: CONTATO, tags: ["vip", "nova-do-n8n"] });
    expect(db.rpcs.some((r) => r.fn === "fn_vocabulario_de_tags_pagina")).toBe(false);
    expect(db.inserts.some((i) => i.table === "ai_tag_suggestions")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// schema da rota do vocabulário
// ---------------------------------------------------------------------------

describe("vocabularioDeTagsSchema — definir_ia_aplica", () => {
  it("exige o booleano e recusa destino e cor", () => {
    expect(vocabularioDeTagsSchema.safeParse({ acao: "definir_ia_aplica", tag: "vip", ia_aplica: true }).success).toBe(true);
    expect(vocabularioDeTagsSchema.safeParse({ acao: "definir_ia_aplica", tag: "vip", ia_aplica: false }).success).toBe(true);
    expect(vocabularioDeTagsSchema.safeParse({ acao: "definir_ia_aplica", tag: "vip" }).success).toBe(false);
    expect(
      vocabularioDeTagsSchema.safeParse({ acao: "definir_ia_aplica", tag: "vip", ia_aplica: true, destino: "x" }).success,
    ).toBe(false);
    expect(
      vocabularioDeTagsSchema.safeParse({ acao: "definir_ia_aplica", tag: "vip", ia_aplica: true, cor: "#00ff00" }).success,
    ).toBe(false);
  });

  it("as outras ações não aceitam ia_aplica", () => {
    expect(vocabularioDeTagsSchema.safeParse({ acao: "excluir", tag: "vip", ia_aplica: true }).success).toBe(false);
    expect(vocabularioDeTagsSchema.safeParse({ acao: "excluir", tag: "vip" }).success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// migration × apêndice do baseline
// ---------------------------------------------------------------------------

describe("migration 1046 e o apêndice do baseline", () => {
  const raiz = process.cwd();
  const migration = readFileSync(
    join(raiz, "supabase/migrations/20261201121800_1046_ia_aplica_etiqueta.sql"),
    "utf8",
  );
  const baseline = readFileSync(join(raiz, "supabase/baseline.sql"), "utf8");
  const rotulo = "-- ---- \"IA aplica sozinha\" por etiqueta e sugestões de etiqueta da IA (migration 1046) ----";
  const varredura = "-- ---- VARREDURA anon:";

  it("o bloco existe uma vez, ANTES da varredura anon e do bloco final da 1008", () => {
    expect(baseline.split(rotulo).length - 1).toBe(1);
    const i = baseline.indexOf(rotulo);
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(baseline.indexOf(varredura));
    expect(i).toBeLessThan(baseline.indexOf("do $hb_1008_definer_pg_temp$"));
  });

  it("o apêndice é o corpo da migration (sem a linha de manifest)", () => {
    const corpo = migration.split("\n").slice(2).join("\n").trim();
    expect(baseline).toContain(corpo);
  });

  it("função nova: security definer com search_path, revogada das duas origens e só para o servidor", () => {
    expect(migration).toMatch(/fn_definir_ia_aplica_etiqueta[\s\S]*security definer\s+set search_path to 'public', 'pg_temp'/);
    expect(migration).toMatch(
      /revoke execute on function public\.fn_definir_ia_aplica_etiqueta\(uuid, text, boolean\)\s+from public, anon, authenticated;/,
    );
    expect(migration).toMatch(
      /grant execute on function public\.fn_definir_ia_aplica_etiqueta\(uuid, text, boolean\)\s+to service_role;/,
    );
    // A versão de 4 argumentos (que curava no backfill) sai.
    expect(migration).toContain("drop function if exists public.fn_definir_ia_aplica_etiqueta(uuid, text, boolean, integer);");
  });

  it("tabela nasce com RLS, policy de tenant e grant próprio", () => {
    expect(migration).toContain("alter table public.ai_tag_suggestions enable row level security;");
    expect(migration).toContain("create policy tenant_isolation_ai_tag_suggestions_select on public.ai_tag_suggestions");
    expect(migration).toContain("revoke all on public.ai_tag_suggestions from public, anon, authenticated, service_role;");
    expect(migration).toContain("grant select on public.ai_tag_suggestions to authenticated;");
    expect(migration).not.toMatch(/^\s*(begin|commit)\s*;/im);
  });

  it("M2: o marcador do backfill é gravado no MESMO `do` do backfill, e o comentário da função só é escrito ali", () => {
    const inicio = migration.indexOf("do $hb_1046_backfill$");
    const fim = migration.indexOf("$hb_1046_backfill$;", inicio + 10);
    expect(inicio).toBeGreaterThan(0);
    expect(fim).toBeGreaterThan(inicio);
    const bloco = migration.slice(inicio, fim);
    // A guarda lê o marcador; o mesmo bloco o grava, DEPOIS do backfill.
    const guarda = bloco.indexOf("not like '%[backfill_1046_feito]%'");
    const grava = bloco.indexOf("execute format('comment on function public.fn_definir_ia_aplica_etiqueta(uuid, text, boolean) is %L'");
    expect(guarda).toBeGreaterThan(0);
    expect(grava).toBeGreaterThan(bloco.indexOf("end loop;"));
    expect(bloco.slice(grava)).toContain("[backfill_1046_feito]");
    // Um `comment on function` solto apagaria o marcador e reabriria o backfill na passada seguinte.
    for (const sql of [migration, baseline]) {
      expect(sql.match(/^comment on function public\.fn_definir_ia_aplica_etiqueta/gim)).toBeNull();
    }
    // A função é criada uma vez só, antes do bloco que a comenta.
    const cria = "create or replace function public.fn_definir_ia_aplica_etiqueta";
    expect(migration.split(cria).length - 1).toBe(1);
    expect(baseline.split(cria).length - 1).toBe(1);
    expect(migration.indexOf(cria)).toBeLessThan(inicio);
  });

  it("M3: o backfill grava no campo à parte e nunca na lista curada", () => {
    const bloco = migration.slice(migration.indexOf("do $hb_1046_backfill$"), migration.indexOf("$hb_1046_backfill$;", migration.indexOf("do $hb_1046_backfill$") + 10));
    expect(bloco).toContain("'{tags_ia_aplica}'");
    expect(bloco).not.toContain("'{tags}'");
  });
});
