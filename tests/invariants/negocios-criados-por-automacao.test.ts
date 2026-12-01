import { beforeAll, describe, expect, it } from "vitest";

import { GOV_MANAGER, GOV_ORG, countAs, lastLine, seedGov, sql } from "./gov-helpers";

/**
 * `fn_negocios_criados_por_automacao` (migration 1041) — B38/B39 da tela Automações.
 *
 * Conta, por automação (`followup_enrollments.pointer_id`), os negócios que o bloco "Criar negócio"
 * ABRIU (`payload.detalhes[]` com `tipo = create_deal` e `resultado = criado`) no mês e no mês
 * anterior. Congela: só `criado` conta (`ja_existia` e `movido` não); só `effect_done`; `lead_id`
 * DISTINTO (replay não conta em dobro); a janela do mês e a do anterior não se misturam e o que é
 * mais antigo fica de fora; e a função é SECURITY INVOKER — outra organização não aparece, nem
 * informando o `p_org` dela.
 */
const ORG_B = "cccccccc-1041-4000-8000-00000000000b";
const CONTATO_A = "cccccccc-1041-4000-8000-0000000000ca";
const CONTATO_A2 = "cccccccc-1041-4000-8000-0000000000c2";
const CONTATO_B = "cccccccc-1041-4000-8000-0000000000cb";
const VERSAO = "cccccccc-1041-4000-8000-000000000001";
const VERSAO_B = "cccccccc-1041-4000-8000-00000000000c";
const FLUXO = "cccccccc-1041-4000-8000-000000000003";
const FLUXO_2 = "cccccccc-1041-4000-8000-000000000004";
const FLUXO_B = "cccccccc-1041-4000-8000-00000000000d";
const INSCRICAO = "cccccccc-1041-4000-8000-000000000011";
const INSCRICAO_2 = "cccccccc-1041-4000-8000-000000000012";
const INSCRICAO_B = "cccccccc-1041-4000-8000-000000000013";
const MARCA = "neg-1041";

const MES = "2026-12-01T03:00:00Z";
const ANTERIOR = "2026-11-01T03:00:00Z";

function evento(org: string, inscricao: string, quando: string, tipo: string, detalhes: string): string {
  return `('${org}', '${inscricao}', 'n1', '${tipo}', '{"marca":"${MARCA}","detalhes":${detalhes}}'::jsonb, '${quando}')`;
}
const criado = (lead: string) => `{"tipo":"create_deal","resultado":"criado","lead_id":"${lead}","ok":true}`;
const L = (n: number) => `cccccccc-1041-4000-8000-0000000001${String(n).padStart(2, "0")}`;

function funcao(org: string): string {
  return `public.fn_negocios_criados_por_automacao('${org}', '${MES}', '${ANTERIOR}')`;
}
const mesDe = (org: string, ponteiro: string) =>
  `select coalesce((select mes from ${funcao(org)} where pointer_id = '${ponteiro}'), 0);`;
const anteriorDe = (org: string, ponteiro: string) =>
  `select coalesce((select mes_anterior from ${funcao(org)} where pointer_id = '${ponteiro}'), 0);`;

beforeAll(() => {
  seedGov();
  sql(`
    delete from public.followup_enrollment_events where payload->>'marca' = '${MARCA}';
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_B}', 'negocios-1041-b', 'Negocios 1041 B', 'Negocios 1041 B')
      on conflict (id) do nothing;
    insert into public.contacts (id, organization_id, display_name) values
      ('${CONTATO_A}', '${GOV_ORG}', 'Negocios 1041 A'),
      ('${CONTATO_A2}', '${GOV_ORG}', 'Negocios 1041 A2'),
      ('${CONTATO_B}', '${ORG_B}', 'Negocios 1041 B')
      on conflict (id) do nothing;
    insert into public.followup_flow_versions (id, organization_id, graph) values
      ('${VERSAO}', '${GOV_ORG}', '{}'::jsonb),
      ('${VERSAO_B}', '${ORG_B}', '{}'::jsonb)
      on conflict (id) do nothing;
    insert into public.followup_flow_pointers (id, organization_id, name, status, active_version_id) values
      ('${FLUXO}', '${GOV_ORG}', 'neg-1041 fluxo', 'active', '${VERSAO}'),
      ('${FLUXO_2}', '${GOV_ORG}', 'neg-1041 fluxo 2', 'active', '${VERSAO}'),
      ('${FLUXO_B}', '${ORG_B}', 'neg-1041 fluxo B', 'active', '${VERSAO_B}')
      on conflict (id) do nothing;
    insert into public.followup_enrollments (id, organization_id, pointer_id, version_id, contact_id, current_node_id, status) values
      ('${INSCRICAO}', '${GOV_ORG}', '${FLUXO}', '${VERSAO}', '${CONTATO_A}', 'start', 'paused_handoff'),
      ('${INSCRICAO_2}', '${GOV_ORG}', '${FLUXO_2}', '${VERSAO}', '${CONTATO_A2}', 'start', 'paused_handoff'),
      ('${INSCRICAO_B}', '${ORG_B}', '${FLUXO_B}', '${VERSAO_B}', '${CONTATO_B}', 'start', 'paused_handoff')
      on conflict (id) do nothing;
    insert into public.followup_enrollment_events (organization_id, enrollment_id, node_id, event_type, payload, created_at) values
      -- FLUXO, mês: 2 negócios distintos + o MESMO lead repetido (replay) + ja_existia + movido + outro tipo
      ${evento(GOV_ORG, INSCRICAO, "2026-12-05T12:00:00Z", "effect_done", `[${criado(L(1))}]`)},
      ${evento(GOV_ORG, INSCRICAO, "2026-12-06T12:00:00Z", "effect_done", `[${criado(L(2))},${criado(L(1))}]`)},
      ${evento(GOV_ORG, INSCRICAO, "2026-12-07T12:00:00Z", "effect_done", `[{"tipo":"create_deal","resultado":"ja_existia","lead_id":"${L(3)}"}]`)},
      ${evento(GOV_ORG, INSCRICAO, "2026-12-08T12:00:00Z", "effect_done", `[{"tipo":"create_deal","resultado":"movido","lead_id":"${L(4)}"}]`)},
      ${evento(GOV_ORG, INSCRICAO, "2026-12-09T12:00:00Z", "effect_done", `[{"tipo":"add_tags","ok":true}]`)},
      -- FLUXO, só 'effect_failed' não conta
      ${evento(GOV_ORG, INSCRICAO, "2026-12-10T12:00:00Z", "effect_failed", `[${criado(L(5))}]`)},
      -- FLUXO, mês anterior: 1 (e um na fronteira: 01/12 02:59Z ainda é novembro no fuso de SP)
      ${evento(GOV_ORG, INSCRICAO, "2026-11-20T12:00:00Z", "effect_done", `[${criado(L(6))}]`)},
      ${evento(GOV_ORG, INSCRICAO, "2026-12-01T02:59:00Z", "effect_done", `[${criado(L(7))}]`)},
      -- FLUXO, dois meses atrás: fora das duas janelas
      ${evento(GOV_ORG, INSCRICAO, "2026-10-15T12:00:00Z", "effect_done", `[${criado(L(8))}]`)},
      -- FLUXO_2, só no mês
      ${evento(GOV_ORG, INSCRICAO_2, "2026-12-02T12:00:00Z", "effect_done", `[${criado(L(9))}]`)},
      -- outra organização
      ${evento(ORG_B, INSCRICAO_B, "2026-12-03T12:00:00Z", "effect_done", `[${criado(L(10))}]`)};
  `);
});

describe("fn_negocios_criados_por_automacao", () => {
  it("conta só 'criado' de create_deal em effect_done, com lead_id distinto, na janela do mês", () => {
    expect(countAs(GOV_MANAGER, mesDe(GOV_ORG, FLUXO))).toBe(2);
    expect(countAs(GOV_MANAGER, mesDe(GOV_ORG, FLUXO_2))).toBe(1);
  });

  it("o mês anterior é [início do anterior, início do mês): a fronteira entra, dois meses atrás não", () => {
    expect(countAs(GOV_MANAGER, anteriorDe(GOV_ORG, FLUXO))).toBe(2);
    expect(countAs(GOV_MANAGER, anteriorDe(GOV_ORG, FLUXO_2))).toBe(0);
  });

  it("não devolve linha de automação sem negócio criado nas duas janelas", () => {
    expect(countAs(GOV_MANAGER, `select count(*) from ${funcao(GOV_ORG)} where pointer_id not in ('${FLUXO}', '${FLUXO_2}') and pointer_id::text like 'cccccccc-1041%';`)).toBe(0);
  });

  it("SECURITY INVOKER: outra organização não aparece, nem pedindo o p_org dela", () => {
    expect(countAs(GOV_MANAGER, mesDe(ORG_B, FLUXO_B))).toBe(0);
    expect(countAs(GOV_MANAGER, `select count(*) from ${funcao(ORG_B)};`)).toBe(0);
    // controle positivo: o dado de B existe para quem não passa pela RLS
    expect(lastLine(sql(`select mes::text from ${funcao(ORG_B)} where pointer_id = '${FLUXO_B}';`))).toBe("1");
  });

  it("não é alcançável por anon e não é definer", () => {
    expect(
      lastLine(
        sql(`select has_function_privilege('anon', 'public.fn_negocios_criados_por_automacao(uuid, timestamptz, timestamptz)', 'execute')::text;`),
      ),
    ).toBe("false");
    expect(
      lastLine(sql(`select prosecdef::text from pg_proc where proname = 'fn_negocios_criados_por_automacao';`)),
    ).toBe("false");
  });
});
