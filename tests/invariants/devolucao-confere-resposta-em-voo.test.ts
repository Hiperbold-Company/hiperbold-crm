import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_AGENT_B, GOV_ORG, GOV_SESSION, lastLine, seedGov, sql } from "./gov-helpers";

/**
 * A DEVOLUÇÃO POR PRAZO NÃO PASSA POR CIMA DE QUEM ESTÁ RESPONDENDO, E A DEVOLUÇÃO
 * MEXE SÓ NA PRÓPRIA MARCA (migration 1274).
 *
 * O envio pela tela grava a linha em `messages` antes de chamar o canal e só depois
 * carimba `last_outbound_at`. Nesse intervalo o cron via a conversa parada.
 *
 * ─── SABOTAGEM ──────────────────────────────────────────────────────────────
 *   - tirar o `exists` de `messages`: fica vermelho "resposta da equipe ainda saindo".
 *   - tirar `sent_on_behalf_of_user_id`: fica vermelho "integração em nome de uma pessoa".
 *   - tirar as exclusões: ficam vermelhos os casos de "não é fala da equipe".
 *   - trocar o `raise` por `return false`: a conversa ficaria sem dono e sem IA.
 *   - em `fn_conversa_gravar_chave_do_metadata`, tirar a comparação com `p_atual`:
 *     fica vermelho "a marca mudou no meio".
 *   - tirar o `revoke`: fica vermelho "privilégios".
 */

const CONTATO = "cccccccc-3333-4000-8000-000000001274";
const CONVERSA = "cccccccc-4444-4000-8000-000000001274";
const OUTRA_ORG = "cccccccc-0000-4000-8000-000000001274";
const CORTE = "now() - interval '1 hour'";

function conversa({ dono = `'${GOV_AGENT_A}'::uuid`, saida = "now() - interval '3 hours'", status = "claimed" } = {}): void {
  sql(`
    delete from public.messages where conversation_id = '${CONVERSA}';
    insert into public.contacts (id, organization_id, display_name)
      values ('${CONTATO}', '${GOV_ORG}', 'Invariante 1274') on conflict do nothing;
    insert into public.conversations
        (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assignee_kind,
         assigned_at, last_handoff_at, last_outbound_at, bot_silenced_until, metadata)
      values ('${CONVERSA}', '${GOV_ORG}', '${CONTATO}', '${GOV_SESSION}', '${status}', ${dono},
              case when ${dono} is null then null else 'user' end,
              now() - interval '3 hours', now() - interval '3 hours', ${saida}, 'infinity',
              '{"handoff_tecnico":{"message_id":"m1"},"aviso_handoff_episodio":"ep"}'::jsonb)
      on conflict (id) do update set
        status = excluded.status, assigned_to_user_id = excluded.assigned_to_user_id,
        assignee_kind = excluded.assignee_kind, assigned_at = excluded.assigned_at,
        last_handoff_at = excluded.last_handoff_at, last_outbound_at = excluded.last_outbound_at,
        bot_silenced_until = excluded.bot_silenced_until, metadata = excluded.metadata;
  `);
}

/** Uma saída ainda `queued`, gravada agora; o relógio da conversa fica onde o caso o pôs. */
function saida({ via = "user", tipo = "text", metadata = "{}", emNomeDe = "null", quando = "now()" } = {}): void {
  sql(`
    alter table public.messages disable trigger user;
    insert into public.messages
        (organization_id, conversation_id, contact_id, channel_session_id, direction, type, body, status,
         sent_via, sent_on_behalf_of_user_id, metadata, created_at)
      values ('${GOV_ORG}', '${CONVERSA}', '${CONTATO}', '${GOV_SESSION}', 'outbound', '${tipo}', 'oi', 'queued',
              '${via}', ${emNomeDe}, '${metadata}'::jsonb, ${quando});
    alter table public.messages enable trigger user;
  `);
}

const devolver = (dono: string | null = GOV_AGENT_A, org = GOV_ORG): string =>
  lastLine(
    sql(`select public.fn_conversa_devolver_se_parada(
           '${org}', '${CONVERSA}', ${dono ? `'${dono}'` : "null"}, ${CORTE});`),
  );

const linha = (expr: string): string =>
  lastLine(sql(`select ${expr} from public.conversations where id = '${CONVERSA}';`));
const comando = (): string =>
  linha(`coalesce(assigned_to_user_id::text, '-') || '|' || coalesce(assignee_kind, '-') || '|' || status`);

const COM_A_PESSOA = `${GOV_AGENT_A}|user|claimed`;
const COM_A_IA = "-|ai|ai_handling";

beforeAll(() => {
  seedGov();
});
beforeEach(() => conversa());

describe("fn_conversa_devolver_se_parada", () => {
  it("parada desde antes do corte: solta o dono, devolve à IA e preserva o resto do metadata", () => {
    expect(devolver()).toBe("t");
    expect(comando()).toBe(COM_A_IA);
    expect(linha(`coalesce(bot_silenced_until::text, '-')`)).toBe("-");
    expect(linha(`metadata->'ia_retomada'->>'por'`)).toBe("automatica");
    expect(linha(`metadata->>'aviso_handoff_episodio'`)).toBe("ep");
  });

  it("sem dono: a mesma função devolve", () => {
    conversa({ dono: "null", status: "pending" });
    expect(devolver(null)).toBe("t");
    expect(comando()).toBe(COM_A_IA);
  });

  it.each(["user", "crm", "external_device"])("resposta da equipe ainda saindo (%s): não devolve", (via) => {
    saida({ via });
    expect(devolver()).toBe("f");
    expect(comando()).toBe(COM_A_PESSOA);
    expect(linha(`bot_silenced_until::text`)).toBe("infinity");
  });

  it("integração em nome de uma pessoa também é fala da equipe", () => {
    saida({ via: "automation", emNomeDe: `'${GOV_AGENT_A}'` });
    expect(devolver()).toBe("f");
  });

  it("sem dono, a resposta em voo também segura", () => {
    conversa({ dono: "null", status: "pending" });
    saida();
    expect(devolver(null)).toBe("f");
  });

  it.each([
    ["mensagem da IA", { via: "ai" }],
    ["reação", { tipo: "reaction" }],
    ["aviso do canal", { tipo: "system" }],
    ["histórico importado", { via: "external_device", metadata: '{"historico_importado":true}' }],
    ["saudação automática do app", { via: "external_device", metadata: '{"resposta_automatica_do_app":true}' }],
    ["resposta de antes do corte", { quando: "now() - interval '2 hours'" }],
  ])("%s não é fala da equipe em curso: devolve", (_nome, mensagem) => {
    saida(mensagem);
    expect(devolver()).toBe("t");
    expect(comando()).toBe(COM_A_IA);
  });

  /** A pausa pela tela, `minutos` atrás. O gatilho carimba sempre agora; a pausa antiga é gravada sem ele. */
  function pausar(minutos = 0): void {
    sql(`
      update public.conversations set bot_silenced_until = 'infinity', bot_paused_at = '2001-01-01' where id = '${CONVERSA}';
      alter table public.conversations disable trigger user;
      update public.conversations set bot_paused_at = bot_paused_at - make_interval(mins => ${minutos}) where id = '${CONVERSA}';
      alter table public.conversations enable trigger user;`);
  }

  it("IA pausada depois do corte numa conversa já parada: não devolve, com dono ou sem", () => {
    pausar();
    expect(linha("bot_paused_at > now() - interval '1 minute'")).toBe("t"); // relógio do banco, não o enviado
    expect(devolver()).toBe("f");
    expect(comando()).toBe(COM_A_PESSOA);
    conversa({ dono: "null", status: "pending" });
    pausar();
    expect(devolver(null)).toBe("f");
  });

  it("pausa de antes do corte devolve, e a devolução apaga o horário dela", () => {
    pausar(120);
    expect(devolver()).toBe("t");
    expect(comando()).toBe(COM_A_IA);
    expect(linha("coalesce(bot_paused_at::text, '-')")).toBe("-");
  });

  it("outra escrita na conversa não renova o horário; soltar a conversa o apaga junto do silêncio", () => {
    pausar(120);
    sql(`update public.conversations set last_handoff_at = null, unread_count_for_assignee = 0 where id = '${CONVERSA}';`);
    expect(linha("bot_paused_at < now() - interval '1 hour'")).toBe("t");
    sql(`select public.fn_conversation_assign('${GOV_ORG}', '${CONVERSA}', null, 'release', '${GOV_AGENT_A}', true);`);
    expect(linha("coalesce(bot_silenced_until::text, '-') || coalesce(bot_paused_at::text, '-')")).toBe("--");
  });

  it("dono diferente do lido, relógio depois do corte, conversa encerrada e outra organização: não devolve", () => {
    expect(devolver(GOV_AGENT_B)).toBe("f");
    expect(devolver(null)).toBe("f");
    expect(devolver(GOV_AGENT_A, OUTRA_ORG)).toBe("f");
    expect(comando()).toBe(COM_A_PESSOA);
    conversa({ saida: "now() - interval '1 minute'" });
    expect(devolver()).toBe("f");
    conversa({ dono: "null", status: "closed" });
    expect(devolver(null)).toBe("f");
  });
});

describe("a marca da devolução e as chaves do metadata", () => {
  const marcar = (por = "pessoa", org = GOV_ORG): string =>
    lastLine(
      sql(`select coalesce(public.fn_conversa_marcar_retomada('${org}', '${CONVERSA}', '${por}')::text, 'null');`),
    );
  const gravar = (chave: string, valor: string | null, atual: string | null, org = GOV_ORG): string => {
    const j = (v: string | null) => (v === null ? "null" : `'${v}'::jsonb`);
    return lastLine(
      sql(`select public.fn_conversa_gravar_chave_do_metadata('${org}', '${CONVERSA}', '${chave}', ${j(valor)}, ${j(atual)});`),
    );
  };

  it("marca com o relógio do banco, devolve a anterior e não toca no comando nem nas outras chaves", () => {
    const primeira = JSON.parse(marcar()) as { marca: { em: string; por: string }; anterior: unknown };
    expect(primeira.anterior).toBeNull();
    expect(primeira.marca.por).toBe("pessoa");
    expect(linha(`((metadata->'ia_retomada'->>'em')::timestamptz > now() - interval '1 minute')::text`)).toBe("true");
    const segunda = JSON.parse(marcar("automatica")) as { anterior: unknown };
    expect(segunda.anterior).toEqual(primeira.marca);
    expect(comando()).toBe(COM_A_PESSOA);
    expect(linha(`metadata->>'aviso_handoff_episodio'`)).toBe("ep");
  });

  it("autor fora do conjunto e outra organização: null, nada escrito", () => {
    expect(marcar("hacker")).toBe("null");
    expect(marcar("pessoa", OUTRA_ORG)).toBe("null");
    expect(linha(`(metadata ? 'ia_retomada')::text`)).toBe("false");
  });

  it("a marca volta ao que era: a anterior, ou nenhuma", () => {
    const { marca } = JSON.parse(marcar()) as { marca: unknown };
    expect(gravar("ia_retomada", null, JSON.stringify(marca))).toBe("t");
    expect(linha(`(metadata ? 'ia_retomada')::text`)).toBe("false");
  });

  it("troca só a chave pedida, e só se ela ainda vale o que foi lido", () => {
    marcar();
    expect(gravar("handoff_tecnico", '{"message_id":"m1","resolvido_em":"x"}', '{"message_id":"m1"}')).toBe("t");
    expect(linha(`metadata->'handoff_tecnico'->>'resolvido_em'`)).toBe("x");
    expect(linha(`(metadata ? 'ia_retomada')::text`)).toBe("true");
    // a marca mudou no meio: quem leu a antiga não escreve por cima
    expect(gravar("handoff_tecnico", '{"message_id":"m2"}', '{"message_id":"m1"}')).toBe("f");
    expect(linha(`metadata->'handoff_tecnico'->>'message_id'`)).toBe("m1");
  });

  it("chave fora da lista e outra organização: não escreve", () => {
    expect(gravar("aviso_handoff_episodio", '"outro"', '"ep"')).toBe("f");
    expect(gravar("handoff_tecnico", '{}', '{"message_id":"m1"}', OUTRA_ORG)).toBe("f");
    expect(linha(`metadata->>'aviso_handoff_episodio'`)).toBe("ep");
  });
});

describe("privilégios", () => {
  it.each([
    ["fn_conversa_devolver_se_parada(uuid, uuid, uuid, timestamptz)", "false,false,true,false"],
    ["fn_conversa_marcar_retomada(uuid, uuid, text)", "false,true,true,false"],
    ["fn_conversa_gravar_chave_do_metadata(uuid, uuid, text, jsonb, jsonb)", "false,true,true,false"],
  ])("%s: anon, authenticated, service_role, definer", (sig, esperado) => {
    expect(
      lastLine(
        sql(`select has_function_privilege('anon', 'public.${sig}', 'execute')::text || ','
                 || has_function_privilege('authenticated', 'public.${sig}', 'execute')::text || ','
                 || has_function_privilege('service_role', 'public.${sig}', 'execute')::text || ','
                 || (select prosecdef::text from pg_proc where oid = 'public.${sig}'::regprocedure);`),
      ),
    ).toBe(esperado);
  });

  it("com sessão, a RLS decide: quem não é da organização não escreve", () => {
    const saidaSql = sql(`begin; set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${OUTRA_ORG}","aal":"aal1"}', true) is not null;
      select 'R:' || coalesce(public.fn_conversa_marcar_retomada('${GOV_ORG}', '${CONVERSA}', 'pessoa')::text, 'null');
      select 'R:' || public.fn_conversa_gravar_chave_do_metadata('${GOV_ORG}', '${CONVERSA}', 'handoff_tecnico', '{}', '{"message_id":"m1"}')::text;
      rollback;`);
    expect(saidaSql.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("R:"))).toEqual(["R:null", "R:false"]);
  });
});
