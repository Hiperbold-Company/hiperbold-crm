/**
 * DEVOLVEU À IA, ELA RESPONDE O QUE FICOU SEM RESPOSTA (decisão do dono, 22/12/2026).
 *
 * A pessoa devolve a conversa: se a última mensagem do cliente tem até 10 minutos e ninguém
 * respondeu, a IA ganha UM turno para ela. Mais antiga, ou já respondida, nada acontece.
 *
 * Medido no PostgreSQL de `scripts/test-db.sh`, com o baseline inteiro: a devolução REAL, o
 * drain REAL e a guarda REAL do turno. Só o transporte do PostgREST é dublê (vira SQL, no
 * papel da sessão ou do serviço).
 */
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// O registro de auditoria abre a sessão do Next, que não existe aqui; não é o que se mede.
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));

import { drainTick } from "@/lib/agent-engine/edge/crm/drain";
import { ultimaInboundJaRespondida } from "@/lib/agent-engine/agent/turno-ja-respondido";
import { createLogger } from "@/lib/agent-engine/obs/logger";
import type { JobRow } from "@/lib/agent-engine/queue/queue";
import { requireCurrentAutonomousTurn, withServiceJob } from "@/lib/atendimento/fronteira-server";
import { pausarPelaSaidaRetomada } from "@/lib/channels/refazer-efeitos";
import { responderAoDevolver } from "@/lib/escalacao/responder-ao-devolver";
import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { GOV_AGENT_A, seedGov } from "./gov-helpers";
import { sql } from "./psql-transporte";

const ORG = "de701000-0000-4000-8000-000000000001";
const CONTATO = "de701000-0000-4000-8000-000000000002";
const CANAL = "de701000-0000-4000-8000-000000000003";
const CONV = "de701000-0000-4000-8000-000000000004";
const AGENTE = "de701000-0000-4000-8000-000000000005";
const VERSAO = "de701000-0000-4000-8000-000000000006";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});

type Cliente = Parameters<typeof devolverAtendimentoAoAgente>[0]["supabase"];
type Papel = "sessao" | "servico";

async function noPapel(papel: Papel, texto: string, params: unknown[]) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(`set local role ${papel === "sessao" ? "authenticated" : "service_role"}`);
    await c.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify(papel === "sessao" ? { sub: GOV_AGENT_A, role: "authenticated", aal: "aal1" } : { role: "service_role" }),
    ]);
    const { rows } = await c.query<{ r: unknown }>(texto, params);
    await c.query("commit");
    return { data: rows.map((l) => l.r), error: null };
  } catch (err) {
    await c.query("rollback");
    return { data: null, error: { message: (err as Error).message, code: (err as { code?: string }).code } };
  } finally {
    c.release();
  }
}

/** `a:metadata->x->>y` vira `metadata->'x'->>'y' as a`. */
const caminho = (c: string) => c.replace(/(->>?)([a-z_]+)/g, "$1'$2'");
const colunasSql = (lista: string) =>
  lista
    .split(",")
    .map((c) => c.trim())
    .map((c) => {
      const m = /^(\w+):(.+)$/.exec(c);
      return m ? `${caminho(m[2]!)} as ${m[1]}` : c;
    })
    .join(", ");

/** O client do PostgREST traduzido para SQL. O valor sai por `to_jsonb`, como o PostgREST devolve. */
function cliente(papel: Papel): Cliente {
  const consulta = (tabela: string) => {
    let modo: "select" | "update" | "insert" = "select";
    let dados: Record<string, unknown> = {};
    let colunas = "*";
    let ordem: string[] = [];
    let limite = "";
    const filtros: string[] = [];
    const params: unknown[] = [];
    const p = (v: unknown) => `$${params.push(v !== null && typeof v === "object" && !Array.isArray(v) ? JSON.stringify(v) : v)}`;
    const executar = () => {
      const chaves = Object.keys(dados);
      const valores = chaves.map((c) => p(dados[c]));
      const onde = filtros.length ? ` where ${filtros.join(" and ")}` : "";
      const cols = colunasSql(colunas);
      const texto =
        modo === "select"
          ? `select to_jsonb(q) r from (select ${cols} from public.${tabela}${onde}${ordem.length ? ` order by ${ordem.join(",")}` : ""}${limite}) q`
          : modo === "update"
            ? `with q as (update public.${tabela} set ${chaves.map((c, i) => `${c}=${valores[i]}`).join(",")}${onde} returning ${cols}) select to_jsonb(q) r from q`
            : `with q as (insert into public.${tabela} (${chaves.join(",")}) values (${valores.join(",")}) returning ${cols}) select to_jsonb(q) r from q`;
      return noPapel(papel, texto, params);
    };
    const op = (sinal: string) => (c: string, v: unknown) => (filtros.push(`${caminho(c)} ${sinal} ${p(v)}`), q);
    const q = {
      select: (c = "*") => ((colunas = c), q),
      update: (d: Record<string, unknown>) => ((modo = "update"), (dados = d), q),
      insert: (d: Record<string, unknown>) => ((modo = "insert"), (dados = d), q),
      eq: op("="),
      neq: op("<>"),
      gt: op(">"),
      gte: op(">="),
      filter: (c: string, _o: "eq", v: unknown) => op("=")(c, v),
      is: (c: string) => (filtros.push(`${caminho(c)} is null`), q),
      in: (c: string, v: unknown[]) => (filtros.push(`${c} = any(${p(v)})`), q),
      not: (c: string, o: string, v: string) => {
        if (o !== "in") throw new Error(`dublê: not não traduzido ${o}`);
        filtros.push(`not (${c} = any(${p(v.slice(1, -1).split(","))}))`);
        return q;
      },
      or: (texto: string) => {
        if (texto === "metadata->>historico_importado.is.null,metadata->>historico_importado.neq.true") {
          filtros.push("metadata->>'historico_importado' is distinct from 'true'");
          return q;
        }
        const m = /^(\w+)\.is\.null,\1\.(lte|lt)\."(.+)"$/.exec(texto);
        if (!m) throw new Error(`dublê: or não traduzido ${texto}`);
        filtros.push(`(${m[1]} is null or ${m[1]} ${m[2] === "lt" ? "<" : "<="} ${p(m[3])}::timestamptz)`);
        return q;
      },
      order: (c: string, o?: { ascending?: boolean }) => (ordem.push(`${c}${o?.ascending === false ? " desc" : ""}`), q),
      limit: (n: number) => ((limite = ` limit ${n}`), q),
      maybeSingle: async () => {
        const r = await executar();
        return r.error ? r : { data: r.data![0] ?? null, error: null };
      },
      then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) => executar().then(ok, falha),
    };
    ordem = [];
    return q;
  };
  return {
    from: consulta,
    rpc: async (nome: string, args: Record<string, unknown>) => {
      const chaves = Object.keys(args);
      const lista = chaves.map((c, i) => `${c} => $${i + 1}`).join(", ");
      const valores = chaves.map((c) => (args[c] !== null && typeof args[c] === "object" ? JSON.stringify(args[c]) : args[c]));
      const conjunto = nome === "fn_conversation_assign";
      const r = await noPapel(
        papel,
        conjunto ? `select to_jsonb(q) r from public.${nome}(${lista}) q` : `select to_jsonb(public.${nome}(${lista})) r`,
        valores,
      );
      return r.error || conjunto ? r : { data: r.data![0] ?? null, error: null };
    },
  } as unknown as Cliente;
}

let n = 0;
/** Mensagem escrita há `segundos` (e gravada junto, ou há `gravadaHa`), pelo relógio do BANCO. */
function mensagem(direcao: "inbound" | "outbound", segundos: number, extra: { via?: string; metadata?: object; status?: string; texto?: string; gravadaHa?: number } = {}) {
  const id = `de701000-0000-4000-9000-${String(++n).padStart(12, "0")}`;
  sql(`insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id,
      type, direction, status, body, sent_via, sent_at, created_at, metadata)
    values ('${id}','${ORG}','${CONV}','${CANAL}','${CONTATO}','text','${direcao}',
      '${extra.status ?? (direcao === "inbound" ? "delivered" : "sent")}','${extra.texto ?? "Qual o valor?"}',
      '${extra.via ?? (direcao === "inbound" ? "external_device" : "user")}',
      now() - interval '${segundos} seconds', now() - interval '${extra.gravadaHa ?? segundos} seconds',
      '${JSON.stringify(extra.metadata ?? {})}'::jsonb);`);
  return id;
}

/** O pedido da chegada: consumido pelo drain sem turno, porque a pessoa estava no comando. */
const pedidoDaChegadaConsumido = (id: string) =>
  sql(`insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
    values ('${ORG}','ai_agent.dispatch_requested','message','${id}','{}'::jsonb,'done');`);

const comAPessoa = () =>
  sql(`update public.conversations set status='claimed', assigned_to_user_id='${GOV_AGENT_A}', assigned_at=now(),
    assignee_kind='user', bot_silenced_until='infinity' where id='${CONV}';`);

const devolver = (input: Partial<Parameters<typeof devolverAtendimentoAoAgente>[1]> = { responderPendente: {} }) =>
  devolverAtendimentoAoAgente(
    {
      supabase: cliente("sessao"),
      servico: (() => cliente("servico")) as never,
      organizationId: ORG,
      actor: { type: "user", id: GOV_AGENT_A },
      requestId: "req-devolver",
    },
    { conversationId: CONV, ...input },
  );

const pedidos = () =>
  sql(`select coalesce(string_agg(entity_id::text, ',' order by created_at),'') from public.event_log
    where organization_id='${ORG}' and event_type='ai_agent.dispatch_requested' and status='pending';`);

const drenar = (debounceMs = 0) =>
  drainTick(pool, { batchSize: 20, intervalMs: 100, idleIntervalMs: 100, debounceMs, reapTimeoutMs: 300_000 }, createLogger());

const turnos = async () =>
  (
    await pool.query<JobRow>("select * from job_queue where organization_id=$1 and kind='inbound_turn' order by created_at", [ORG])
  ).rows;

/** O worker pegou o job agora. */
async function pegar(id: string): Promise<JobRow> {
  const { rows } = await pool.query<JobRow>(
    `update job_queue set status='running', locked_by='w-devolver', locked_at=clock_timestamp()
      where id=$1 returning *, locked_at::text as claim_acquired_at`,
    [id],
  );
  return rows[0]!;
}

beforeAll(() => {
  seedGov();
  sql(`insert into public.organizations (id,slug,legal_name,display_name) values ('${ORG}','devolver-pendente','D','D') on conflict do nothing;
    insert into public.user_organizations (organization_id,user_id,role,accepted_at) values ('${ORG}','${GOV_AGENT_A}','agent',now()) on conflict do nothing;
    insert into public.channel_sessions (id,organization_id,waha_session_name,status,webhook_secret_encrypted)
      values ('${CANAL}','${ORG}','devolver-pendente','WORKING','\\x00'::bytea) on conflict do nothing;
    insert into public.ai_agents (id,organization_id,name,system_prompt,kind) values ('${AGENTE}','${ORG}','Agente','x','mcp_agent') on conflict do nothing;
    insert into public.ai_agent_versions (id,organization_id,agent_id,version_number,system_prompt,provider,model,channel_session_id,status,published_at)
      values ('${VERSAO}','${ORG}','${AGENTE}',1,'x','anthropic','claude-sonnet-4-6','${CANAL}','published',now()) on conflict do nothing;
    update public.ai_agents set published_version_id='${VERSAO}' where id='${AGENTE}';`);
});

beforeEach(() => {
  limparCacheDoNumeroInterno();
  sql(`delete from public.send_ledger where organization_id='${ORG}';
    delete from public.job_queue where organization_id='${ORG}';
    delete from public.messages where organization_id='${ORG}';
    delete from public.conversations where organization_id='${ORG}';
    delete from public.demandas where organization_id='${ORG}';
    delete from public.contacts where organization_id='${ORG}';
    insert into public.contacts (id,organization_id,display_name,phone_number) values ('${CONTATO}','${ORG}','Cliente','+5511900000701');
    insert into public.conversations (id,organization_id,contact_id,channel_session_id,status,is_group)
      values ('${CONV}','${ORG}','${CONTATO}','${CANAL}','open',false);
    delete from public.event_log where organization_id='${ORG}';`);
});

afterAll(async () => {
  await pool.query("delete from job_queue where organization_id=$1", [ORG]);
  await pool.query("delete from event_log where organization_id=$1", [ORG]);
  await pool.end();
});

describe("pessoa devolve com mensagem do cliente sem resposta", () => {
  it("até 10 minutos: um turno, que a guarda do atendimento aceita", async () => {
    const id = mensagem("inbound", 9 * 60);
    pedidoDaChegadaConsumido(id);
    comAPessoa();

    expect(await devolver()).toMatchObject({ ok: true });
    expect(pedidos()).toBe(id);

    await drenar();
    const jobs = await turnos();
    expect(jobs).toHaveLength(1);
    const job = await pegar(jobs[0]!.id);
    await expect(withServiceJob(pool, job, async () => "rodou")).resolves.toBe("rodou");
  });

  it("a equipe mexeu na demanda enquanto atendia: o turno nasce com o atendimento de AGORA", async () => {
    mensagem("inbound", 120);
    comAPessoa();
    sql(`update public.demandas set proximo_passo='Mandar o orçamento' where organization_id='${ORG}';`);

    await devolver();
    await drenar();
    const job = await pegar((await turnos())[0]!.id);
    await expect(withServiceJob(pool, job, async () => "rodou")).resolves.toBe("rodou");
  });

  it.each([
    ["mais de 10 minutos", () => mensagem("inbound", 10 * 60 + 5)],
    ["a equipe respondeu depois", () => (mensagem("inbound", 120), mensagem("outbound", 60))],
    ["a última mensagem é da equipe e o cliente nunca escreveu", () => mensagem("outbound", 60)],
    ["histórico importado", () => mensagem("inbound", 60, { metadata: { historico_importado: "true" } })],
    ["contato pessoal", () => (mensagem("inbound", 60), sql(`update public.contacts set is_personal=true where id='${CONTATO}';`))],
    ["contato bloqueado (pediu para sair)", () => (mensagem("inbound", 60, { texto: "parar" }),
      sql(`update public.contacts set is_blocked=true where id='${CONTATO}';`))],
    ["contato anonimizado", () => (mensagem("inbound", 60), sql(`update public.contacts set is_anonymized=true, anonymized_at=now() where id='${CONTATO}';`))],
    ["a equipe falou do #off no meio de uma frase", () => (mensagem("inbound", 120),
      mensagem("outbound", 60, { via: "external_device", texto: "já mandei o #off" }))],
    ["a demanda foi encerrada", () => (mensagem("inbound", 60),
      sql(`update public.demandas set desfecho='resolvida', fechada_em=now() where organization_id='${ORG}';`))],
  ])("%s: a IA não responde", async (_n, preparar) => {
    preparar();
    comAPessoa();
    expect(await devolver()).toMatchObject({ ok: true });
    expect(pedidos()).toBe("");
  });

  it.each([
    ["envio que falhou", { status: "failed" }],
    ["saudação automática do app", { via: "external_device", metadata: { resposta_automatica_do_app: true } }],
  ])("%s não conta como resposta", async (_n, extra) => {
    const id = mensagem("inbound", 120);
    mensagem("outbound", 118, extra);
    comAPessoa();
    await devolver();
    expect(pedidos()).toBe(id);
  });

  it("`#off` digitado no celular não é resposta: o turno nasce e não se cala", async () => {
    const id = mensagem("inbound", 120);
    mensagem("outbound", 60, { via: "external_device", texto: " #OFF " });
    comAPessoa();
    await devolver();
    expect(pedidos()).toBe(id);
    await drenar();
    const [job] = await turnos();
    expect(
      await ultimaInboundJaRespondida(pool, { organizationId: ORG, contactId: CONTATO, conversationId: CONV, jobId: job!.id }),
    ).toBe(false);
  });

  it("histórico importado gravado depois não esconde a mensagem de verdade", async () => {
    const id = mensagem("inbound", 120);
    mensagem("inbound", 100, { gravadaHa: 5, metadata: { historico_importado: "true" } });
    comAPessoa();
    await devolver();
    expect(pedidos()).toBe(id);
  });

  it("a última é a que o cliente escreveu por último, não a que foi gravada por último", async () => {
    const id = mensagem("inbound", 60);
    mensagem("inbound", 11 * 60, { gravadaHa: 5 });
    comAPessoa();
    await devolver();
    expect(pedidos()).toBe(id);
  });

  it("`#on` pelo celular: a linha do comando não é resposta ao cliente", async () => {
    const id = mensagem("inbound", 120);
    const comando = mensagem("outbound", 1, { via: "external_device", texto: "#on" });
    comAPessoa();
    await devolver({ responderPendente: { ignorarMensagemId: comando } });
    expect(pedidos()).toBe(id);
  });

  it.each([
    ["sempre atendimento humano", "ai_opt_out=true", false],
    ["só com humano na hora do drain", "force_human=true", true],
  ])("contato marcado (%s): nenhum turno", async (_n, marca, depois) => {
    mensagem("inbound", 60);
    comAPessoa();
    const marcar = () => sql(`update public.contacts set ${marca} where id='${CONTATO}';`);
    if (!depois) marcar();
    await devolver();
    if (depois) marcar();
    await drenar();
    expect(await turnos()).toHaveLength(0);
  });

  it("canal sem agente publicado: o pedido é consumido sem turno", async () => {
    mensagem("inbound", 60);
    comAPessoa();
    sql(`update public.ai_agents set published_version_id=null where id='${AGENTE}';`);
    try {
      await devolver();
      await drenar();
      expect(await turnos()).toHaveLength(0);
    } finally {
      sql(`update public.ai_agents set published_version_id='${VERSAO}' where id='${AGENTE}';`);
    }
  });

  it("CONTROLE: sem o pedido de quem chama (cron, fechar), a devolução não aciona a IA", async () => {
    mensagem("inbound", 60);
    comAPessoa();
    expect(await devolver({})).toMatchObject({ ok: true });
    expect(pedidos()).toBe("");
  });
});

describe("a fronteira do atendimento mudou com pedido ou turno na fila", () => {
  const pedir = (id: string) =>
    cliente("servico").rpc("emit_event" as never, {
      p_event_type: "ai_agent.dispatch_requested",
      p_entity_kind: "message",
      p_entity_id: id,
      p_payload: { organization_id: ORG, conversation_id: CONV, contact_id: CONTATO, channel_session_id: CANAL, inbound_message_id: id },
      p_metadata: {},
      p_organization_id: ORG,
    } as never);
  const mudarDemanda = () =>
    sql(`update public.demandas set proximo_passo='Mandar o orçamento' where organization_id='${ORG}';`);

  it("o turno velho na fila não leva o pedido novo de carona: só o novo roda", async () => {
    await pedir(mensagem("inbound", 60));
    await drenar(8_000);
    const [velho] = await turnos();
    sql(`update public.conversations set bot_silenced_until='infinity' where id='${CONV}';`);
    mudarDemanda();

    await devolver();
    await drenar(8_000);

    const jobs = await turnos();
    expect(jobs).toHaveLength(2);
    await expect(withServiceJob(pool, await pegar(velho!.id), async () => "rodou")).rejects.toThrow("service_boundary_stale");
    sql(`update public.job_queue set status='failed' where id='${velho!.id}';`);
    await expect(withServiceJob(pool, await pegar(jobs[1]!.id), async () => "rodou")).resolves.toBe("rodou");
  });

  it.each([
    ["mesma fronteira", () => undefined],
    ["o turno nasceu antes da primeira demanda", () =>
      sql(`update public.job_queue set payload=jsonb_set(jsonb_set(payload,'{service_boundary,demanda_id}','null'),'{service_boundary,demanda_revision}','null')
        where organization_id='${ORG}';`)],
  ])("CONTROLE: %s segue dando carona", async (_n, preparar) => {
    await pedir(mensagem("inbound", 60));
    await drenar(8_000);
    preparar();
    await pedir(mensagem("inbound", 1));
    await drenar(8_000);
    expect(await turnos()).toHaveLength(1);
  });

  it("o drain pega o pedido pendente no meio da devolução: o turno já nasce com o atendimento de agora", async () => {
    await pedir(mensagem("inbound", 60));
    mudarDemanda();
    const db = cliente("servico");
    const comDrainNoMeio = {
      rpc: db.rpc,
      from: (tabela: string) => {
        const q = db.from(tabela) as unknown as { then: (ok: (v: unknown) => unknown) => Promise<unknown> };
        if (tabela !== "event_log") return q;
        const ler = q.then;
        q.then = (ok) => ler(async (v) => (await drenar(), v)).then(ok);
        return q;
      },
    } as unknown as Cliente;

    expect(await responderAoDevolver(() => comDrainNoMeio, { organizationId: ORG, conversationId: CONV, requestId: "r" })).toBe("ja_na_fila");
    const jobs = await turnos();
    expect(jobs).toHaveLength(1);
    await expect(withServiceJob(pool, await pegar(jobs[0]!.id), async () => "rodou")).resolves.toBe("rodou");
  });
});

describe("uma resposta só", () => {
  it("devolver duas vezes seguidas pede uma vez", async () => {
    mensagem("inbound", 60);
    comAPessoa();
    await devolver();
    await drenar();
    await devolver();
    await drenar();
    expect(await turnos()).toHaveLength(1);
  });

  it("dois cliques ao mesmo tempo, com o cliente escrevendo no meio: um turno", async () => {
    mensagem("inbound", 60);
    sql(`update public.conversations set bot_silenced_until='infinity' where id='${CONV}';`);
    await Promise.all([devolver(), devolver()]);
    const nova = mensagem("inbound", 0, { texto: "E tem entrega?" });
    await cliente("servico").rpc("emit_event" as never, {
      p_event_type: "ai_agent.dispatch_requested",
      p_entity_kind: "message",
      p_entity_id: nova,
      p_payload: { organization_id: ORG, conversation_id: CONV, contact_id: CONTATO, channel_session_id: CANAL, inbound_message_id: nova },
      p_metadata: {},
      p_organization_id: ORG,
    } as never);
    await drenar(8_000);
    expect((await turnos()).map((j) => j.payload.inbound_message_id)).toEqual([nova]);
  });

  it("sem espera de rajada, dois pedidos da mesma mensagem: o segundo turno se cala", async () => {
    mensagem("inbound", 60);
    sql(`update public.conversations set bot_silenced_until='infinity' where id='${CONV}';`);
    await devolver();
    await drenar();
    // A pessoa pausa e devolve de novo antes de o turno falar.
    sql(`update public.conversations set bot_silenced_until='infinity' where id='${CONV}';`);
    await devolver();
    await drenar();
    const [a, b] = await turnos();
    expect(b).toBeDefined();
    const resposta = mensagem("outbound", 0, { via: "ai" });
    sql(`update public.job_queue set payload = payload || jsonb_build_object('ultima_inbound_vista_em', now()), status='done' where id='${a!.id}';
      insert into public.send_ledger (organization_id,contact_id,job_id,seq,body_hash,status,crm_message_id)
      values ('${ORG}','${CONTATO}','${a!.id}',1,'h','accepted','${resposta}');`);
    expect(
      await ultimaInboundJaRespondida(pool, { organizationId: ORG, contactId: CONTATO, conversationId: CONV, jobId: b!.id }),
    ).toBe(true);
  });
});

describe("Liberar", () => {
  const liberar = async () => {
    sql(`select id from public.fn_conversation_assign('${ORG}','${CONV}',null,'release','${GOV_AGENT_A}',true);`);
    return responderAoDevolver(() => cliente("servico"), { organizationId: ORG, conversationId: CONV, requestId: "r" });
  };

  it("sem escalação a conversa volta à IA, e a pendente é respondida", async () => {
    const id = mensagem("inbound", 60);
    comAPessoa();
    expect(await liberar()).toBe("pedida");
    expect(pedidos()).toBe(id);
  });

  it("depois de uma escalação ela fica na fila de gente, e a IA não é acionada", async () => {
    mensagem("inbound", 60);
    comAPessoa();
    sql(`update public.conversations set last_handoff_at=now() where id='${CONV}';`);
    expect(await liberar()).toBe("conversa_nao_atendida_pela_ia");
    expect(pedidos()).toBe("");
  });
});

describe("devolver conversa que JÁ estava com a IA", () => {
  const comAIa = () => sql(`update public.conversations set status='ai_handling', assignee_kind='ai' where id='${CONV}';`);
  const silencio = () => sql(`select coalesce(bot_silenced_until::text,'nulo') from public.conversations where id='${CONV}';`);
  const pausarPor = (em: string) =>
    pausarPelaSaidaRetomada(cliente("servico"), { organizationId: ORG, conversationId: CONV, em });

  it("fica gravado quando foi, e a saída antiga retomada depois não pausa a IA de novo", async () => {
    comAIa();
    const antes = new Date(Date.now() - 60_000).toISOString();
    expect(await devolver()).toMatchObject({ ok: true, jaEstavaComOAgente: true });
    await pausarPor(antes);
    expect(silencio()).toBe("nulo");
    expect(pedidos()).toBe("");
  });

  it.each([
    ["nunca devolvida antes", false],
    ["já devolvida uma vez, com a marca antiga ao lado", true],
  ])("CONTROLE: resposta da equipe escrita depois da devolução pausa (%s)", async (_n, devolvidaAntes) => {
    comAIa();
    if (devolvidaAntes) {
      await cliente("servico").rpc("fn_conversa_marcar_retomada" as never, { p_organization_id: ORG, p_conversation_id: CONV, p_por: "pessoa" } as never);
    }
    await devolver();
    await pausarPor(new Date(Date.now() + 5_000).toISOString());
    expect(silencio()).not.toBe("nulo");
  });

  it("a resposta em andamento segue autorizada", async () => {
    mensagem("inbound", 5);
    comAIa();
    await cliente("servico").rpc("fn_conversa_marcar_retomada" as never, { p_organization_id: ORG, p_conversation_id: CONV, p_por: "pessoa" } as never);
    const id = sql(`select id from public.messages where organization_id='${ORG}';`);
    const { rows } = await pool.query<{ id: string }>(
      `insert into job_queue (organization_id,contact_id,kind,payload) values ($1,$2,'inbound_turn',$3) returning id`,
      [ORG, CONTATO, { conversation_id: CONV, inbound_message_id: id }],
    );
    const job = await pegar(rows[0]!.id);
    await devolver();
    await expect(requireCurrentAutonomousTurn(pool, job)).resolves.toBeUndefined();
    // A marca da devolução anterior continua lá, ao lado da confirmação.
    expect(sql(`select (metadata->'ia_retomada' ?& array['em','por','confirmada_em'])::text from public.conversations where id='${CONV}';`)).toBe("true");
  });
});
