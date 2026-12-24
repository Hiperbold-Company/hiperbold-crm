import { afterEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { createLogger } from "../../obs/logger";

import { deveRetomarSessao, reconcileSessions, redriveQueued } from "./session-reconciler";

afterEach(() => vi.restoreAllMocks());

/** Segunda, 12h em Brasília: dentro do horário de envio padrão, a qualquer hora que a suíte rode. */
const MEIO_DIA = () => new Date("2026-12-21T15:00:00Z");

/**
 * A regra que decide se o watchdog RELIGA a sessão. Religar FAILED é o que o
 * vigia de saúde recusa (pode ser banimento); SCAN_QR_CODE e STARTING já têm
 * dono. Só STOPPED: credencial no disco, sessão parada depois de restart.
 */
describe("deveRetomarSessao", () => {
  it("retoma só STOPPED", () => {
    expect(deveRetomarSessao("STOPPED")).toBe(true);
    expect(deveRetomarSessao("stopped")).toBe(true);
  });

  it.each(["WORKING", "STARTING", "SCAN_QR_CODE", "FAILED", ""])(
    "não religa %s — ou já está no ar, ou precisa de humano",
    (status) => {
      expect(deveRetomarSessao(status)).toBe(false);
    },
  );
});

describe("redrive pré-go-live", () => {
  it("não envia se a releitura da configuração falha", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{
        id: "message-test", organization_id: "org-test", body: "Resposta de teste",
        waha_session_name: "session-test", phone_number: "+5511999998888",
        wa_identity: null, wa_lid: null, is_group: false, group_chat_id: null,
      }] })
      .mockResolvedValueOnce({ rows: [{ n: "0" }] })
      .mockRejectedValueOnce(new Error("banco indisponível"))
      .mockResolvedValue({ rows: [] });

    expect(await redriveQueued({ query } as unknown as pg.Pool, {
      wahaBaseUrl: "http://127.0.0.1:9999", wahaApiKey: "test-key",
      intervalMs: 1, redriveMinAgeMs: 0, redriveBatchSize: 10, redriveSpacingMs: 0, agora: MEIO_DIA,
    }, createLogger())).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(query).toHaveBeenNthCalledWith(3, expect.stringContaining("m.organization_id = $2"), ["message-test", "org-test"]);
  });
});

/**
 * O RESGATE ALCANÇA A MENSAGEM QUE A AUTOMAÇÃO DEIXOU NA FILA (#652).
 *
 * O carimbo novo só é honesto se o resgate de `queued` souber dele. O registro
 * da automação conta com este resgate quando diz que o envio ficou adiado
 * (`lib/automation/desfecho-do-envio.ts`): uma linha `'automation'` presa com o
 * canal fora ficaria `queued` para sempre enquanto a Atividade da regra diz que
 * a mensagem ainda vai sair.
 *
 * O banco falso abaixo APLICA o filtro de `sent_via` que está na consulta —
 * devolver a linha de qualquer jeito faria o teste passar nos dois mundos, e é
 * justamente o vocabulário da consulta que está sob teste.
 */
function vocabularioDeSentVia(sql: string): string[] | null {
  const igual = /sent_via\s*=\s*'([a-z_]+)'/i.exec(sql);
  if (igual) return [igual[1]!];
  const conjunto = /sent_via\s+in\s*\(([^)]*)\)/i.exec(sql);
  if (conjunto) return [...conjunto[1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
  return null;
}

interface LinhaPresa {
  id: string;
  organization_id: string;
  conversation_id: string;
  body: string;
  sent_via: string;
  waha_session_name: string;
  wa_identity: string | null;
  wa_lid: string | null;
  phone_number: string | null;
  is_group: boolean;
  group_chat_id: string | null;
}

function bancoComFila(fila: LinhaPresa[], metadataDoCanal: unknown = {}) {
  const consultas: string[] = [];
  const query = vi.fn(async (sql: string) => {
    consultas.push(sql);
    if (/count\(\*\)/i.test(sql)) return { rows: [{ n: "0" }] };
    if (/select\s+m\.id/i.test(sql)) {
      const vocabulario = vocabularioDeSentVia(sql);
      if (vocabulario === null) return { rows: [] };
      return { rows: fila.filter((l) => vocabulario.includes(l.sent_via)).map((l) => ({ ...l })) };
    }
    if (/select\s+s\.metadata/i.test(sql)) {
      return { rows: fila.length === 0 ? [] : [{ metadata: metadataDoCanal, phone_number: "+5531999998888", operante: true }] };
    }
    return { rows: [] };
  });
  return { query, consultas };
}

describe("resgate da fila — a mensagem da AUTOMAÇÃO é alcançada (#652)", () => {
  it("⭐ linha `sent_via='automation'` presa em queued é reenviada pelo watchdog", async () => {
    const send = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ id: { id: "3EB0ABCDEF" } }), { status: 200 }));
    const { query } = bancoComFila([
      {
        id: "m-automacao",
        organization_id: "org-1",
        conversation_id: "conversa-1",
        body: "Olá! Vi que você preencheu o formulário.",
        sent_via: "automation",
        waha_session_name: "default",
        wa_identity: null,
        wa_lid: null,
        phone_number: "+5531999998888",
        is_group: false,
        group_chat_id: null,
      },
    ]);

    const reenviadas = await redriveQueued({ query } as unknown as pg.Pool, {
      wahaBaseUrl: "http://127.0.0.1:9999",
      wahaApiKey: "test-key",
      intervalMs: 1,
      redriveMinAgeMs: 0,
      redriveBatchSize: 10,
      redriveSpacingMs: 0, agora: MEIO_DIA,
    }, createLogger());

    expect(
      reenviadas,
      "a mensagem da automação ficou presa em `queued`: o resgate só olha sent_via='ai'",
    ).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("CONTROLE: a linha de dispositivo externo não é reenviada — quem a mandou não foi o CRM", async () => {
    // Sem esta direção, um resgate que ignorasse o filtro passaria — e reenviar
    // uma mensagem do celular é mandar de novo o que a pessoa já escreveu.
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const { query } = bancoComFila([
      {
        id: "m-celular",
        organization_id: "org-1",
        conversation_id: "conversa-1",
        body: "oi, tudo bem?",
        sent_via: "external_device",
        waha_session_name: "default",
        wa_identity: null,
        wa_lid: null,
        phone_number: "+5531999998888",
        is_group: false,
        group_chat_id: null,
      },
    ]);

    expect(
      await redriveQueued({ query } as unknown as pg.Pool, {
        wahaBaseUrl: "http://127.0.0.1:9999",
        wahaApiKey: "test-key",
        intervalMs: 1,
        redriveMinAgeMs: 0,
        redriveBatchSize: 10,
        redriveSpacingMs: 0, agora: MEIO_DIA,
      }, createLogger()),
    ).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });
});


describe("redrive × organização parada", () => {
  it("org não operante: a mensagem vira failed/org_suspensa e nada sai para o WAHA", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{
        id: "message-test", organization_id: "org-test", body: "Resposta de teste",
        waha_session_name: "session-test", phone_number: "+5511999998888",
        wa_identity: null, wa_lid: null, is_group: false, group_chat_id: null,
      }] })
      .mockResolvedValueOnce({ rows: [{ n: "0" }] })
      .mockResolvedValueOnce({ rows: [{ metadata: {}, phone_number: "+5511999998888", operante: false }] })
      .mockResolvedValue({ rows: [] });

    expect(await redriveQueued({ query } as unknown as pg.Pool, {
      wahaBaseUrl: "http://127.0.0.1:9999", wahaApiKey: "test-key",
      intervalMs: 1, redriveMinAgeMs: 0, redriveBatchSize: 10, redriveSpacingMs: 0, agora: MEIO_DIA,
    }, createLogger())).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(query.mock.calls[2]?.[0]).toContain("public.fn_org_operante(m.organization_id)");
    expect(query).toHaveBeenCalledWith(expect.stringContaining("error_code = 'org_suspensa'"), ["message-test", "org-test"]);
  });
});

describe("redrive × canal pausado (#2318)", () => {
  it("canal com metadata.disabled: a mensagem vira failed/channel_disabled e nada sai para o WAHA", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{
        id: "message-test", organization_id: "org-test", body: "Resposta de antes da pausa",
        waha_session_name: "session-test", phone_number: "+5511999998888",
        wa_identity: null, wa_lid: null, is_group: false, group_chat_id: null,
      }] })
      .mockResolvedValueOnce({ rows: [{ n: "0" }] })
      .mockResolvedValueOnce({ rows: [{ metadata: { disabled: true }, phone_number: "+5511999998888", operante: true }] })
      .mockResolvedValue({ rows: [] });

    expect(await redriveQueued({ query } as unknown as pg.Pool, {
      wahaBaseUrl: "http://127.0.0.1:9999", wahaApiKey: "test-key",
      intervalMs: 1, redriveMinAgeMs: 0, redriveBatchSize: 10, redriveSpacingMs: 0, agora: MEIO_DIA,
    }, createLogger())).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledWith(expect.stringContaining("error_code = 'channel_disabled'"), ["message-test", "org-test"]);
  });
});

/**
 * Spec 31 B1: o reenvio do watchdog também responde pelo número que a pessoa
 * escreveu quando a ficha tem telefone extra. Mesma regra do envio normal, em SQL.
 */
describe("redrive × ficha com telefone extra (Spec 31 B1)", () => {
  it.each([
    ["nenhuma mensagem recebida: encerra", false, true],
    ["erro ao ler: fica para a próxima rodada", true, false],
  ])("sem telefone principal, %s", async (_nome, falhaALeitura, encerra) => {
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    const query = vi.fn(async (sql: string) => {
      if (/^select\s+m\.id/i.test(sql)) {
        return { rows: [{
          id: "m-1", organization_id: "org-1", conversation_id: "conv-1", contact_id: "ficha-1",
          body: "Olá", waha_session_name: "default", wa_identity: null, wa_lid: null,
          phone_number: null, is_group: false, group_chat_id: null,
        }] };
      }
      if (/^select 1 from contact_phones/i.test(sql)) {
        if (falhaALeitura) throw new Error("banco indisponível");
        return { rows: [{ "?column?": 1 }] };
      }
      if (/count\(\*\)/i.test(sql)) return { rows: [{ n: "0" }] };
      return { rows: [] };
    });
    expect(await redriveQueued({ query } as unknown as pg.Pool, {
      wahaBaseUrl: "http://127.0.0.1:9999", wahaApiKey: "test-key",
      intervalMs: 1, redriveMinAgeMs: 0, redriveBatchSize: 10, redriveSpacingMs: 0, agora: MEIO_DIA,
    }, createLogger())).toBe(0);
    expect(send).not.toHaveBeenCalled();
    const fim = query.mock.calls.some((c) => (c as unknown[])[1] && JSON.stringify((c as unknown[])[1]).includes('"m-1","org-1","missing_phone_number"'));
    expect(fim).toBe(encerra);
  });

  it("ficha com extra: o reenvio vai para o chat da última mensagem recebida", async () => {
    const send = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ id: { id: "3EB0NEW" } }), { status: 200 }));
    const consultas: string[] = [];
    const query = vi.fn(async (sql: string) => {
      consultas.push(sql);
      if (/select\s+m\.id/i.test(sql)) {
        return { rows: [{
          id: "m-1", organization_id: "org-1", conversation_id: "conv-1", contact_id: "ficha-1",
          body: "Olá", waha_session_name: "default", wa_identity: null, wa_lid: null,
          phone_number: "+5527999998888", is_group: false, group_chat_id: null,
        }] };
      }
      if (/from contact_phones/i.test(sql)) return { rows: [{ "?column?": 1 }] };
      if (/direction = 'inbound'/i.test(sql)) {
        return { rows: [{ external_id: "false_5531988887777@c.us_3EB0XYZ" }] };
      }
      if (/count\(\*\)/i.test(sql)) return { rows: [{ n: "0" }] };
      if (/select\s+s\.metadata/i.test(sql)) {
        return { rows: [{ metadata: {}, phone_number: "+5527999998888", operante: true }] };
      }
      return { rows: [] };
    });

    const reenviadas = await redriveQueued({ query } as unknown as pg.Pool, {
      wahaBaseUrl: "http://127.0.0.1:9999", wahaApiKey: "test-key",
      intervalMs: 1, redriveMinAgeMs: 0, redriveBatchSize: 10, redriveSpacingMs: 0, agora: MEIO_DIA,
    }, createLogger());

    expect(reenviadas).toBe(1);
    const corpo = JSON.parse((send.mock.calls[0]![1] as { body: string }).body) as { chatId: string };
    expect(corpo.chatId).toBe("5531988887777@c.us");
    // A consulta de extras e a das mensagens filtram pela organização da linha.
    expect(consultas.some((s) => /from contact_phones[\s\S]*organization_id = \$1/i.test(s))).toBe(true);
    // Sabotagem: deixar `chatIdOf` sem o `ultimoRecebido` manda o reenvio para o
    // principal (5527999998888@c.us) e deixa este teste vermelho.
  });
});

describe("resgate da fila — modo de teste do canal só barra IA e chave da organização", () => {
  const MODO_DE_TESTE = { ai_gate: "allowlist", ai_gate_mode: "pre_go_live", ai_test_phone_numbers: [] };
  const linha = (sentVia: string): LinhaPresa => ({
    id: `m-${sentVia}`,
    organization_id: "org-1",
    conversation_id: "conversa-1",
    body: "Olá!",
    sent_via: sentVia,
    waha_session_name: "default",
    wa_identity: null,
    wa_lid: null,
    phone_number: "+5531999998888",
    is_group: false,
    group_chat_id: null,
  });
  const cfg = {
    wahaBaseUrl: "http://127.0.0.1:9999",
    wahaApiKey: "test-key",
    intervalMs: 1,
    redriveMinAgeMs: 0,
    redriveBatchSize: 10,
    redriveSpacingMs: 0, agora: MEIO_DIA,
  };

  it("automação fora da lista de teste ainda sai", async () => {
    const send = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ id: { id: "3EB0AAAA" } }), { status: 200 }));
    const { query } = bancoComFila([linha("automation")], MODO_DE_TESTE);
    expect(await redriveQueued({ query } as unknown as pg.Pool, cfg, createLogger())).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(["ai", "system"])("%s fora da lista de teste falha por pre_go_live e nada sai", async (sentVia) => {
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const { query } = bancoComFila([linha(sentVia)], MODO_DE_TESTE);
    expect(await redriveQueued({ query } as unknown as pg.Pool, cfg, createLogger())).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(query.mock.calls.some(([sql]) => /error_code = 'pre_go_live'/.test(String(sql)))).toBe(true);
  });
});

describe("redrive × modo de teste: a lista vale para o destino efetivo", () => {
  const principal = "+5527999998888";
  it.each([
    ["extra fora da lista", "5531988887777@c.us", null, 0],
    ["@lid que não é o da ficha", "100000000000001@lid", "200000000000002", 0],
    ["@lid da ficha", "100000000000001@lid", "100000000000001", 1],
    ["o próprio principal, listado", "5527999998888@c.us", null, 1],
  ])("%s => %i envio(s)", async (_caso, chatRecebido, waLid, envios) => {
    const send = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ id: { id: "3EB0NEW" } }), { status: 200 }));
    send.mockClear();
    const query = vi.fn(async (sql: string) => {
      if (/select\s+m\.id/i.test(sql)) {
        return { rows: [{
          id: "m-1", organization_id: "org-1", conversation_id: "conv-1", contact_id: "ficha-1",
          body: "Olá", waha_session_name: "default", wa_identity: null, wa_lid: waLid,
          sent_via: "ai", phone_number: principal, is_group: false, group_chat_id: null,
        }] };
      }
      if (/from contact_phones/i.test(sql)) return { rows: [{ phone_number: "+5531988887777" }] };
      if (/direction = 'inbound'/i.test(sql)) {
        return { rows: [{ external_id: `false_${chatRecebido}_3EB0XYZ` }] };
      }
      if (/count\(\*\)/i.test(sql)) return { rows: [{ n: "0" }] };
      if (/select\s+s\.metadata/i.test(sql)) {
        return { rows: [{
          metadata: { ai_gate: "allowlist", ai_gate_mode: "pre_go_live", ai_test_phone_numbers: [principal] },
          phone_number: principal, operante: true,
        }] };
      }
      return { rows: [] };
    });

    await redriveQueued({ query } as unknown as pg.Pool, {
      wahaBaseUrl: "http://127.0.0.1:9999", wahaApiKey: "test-key",
      intervalMs: 1, redriveMinAgeMs: 0, redriveBatchSize: 10, redriveSpacingMs: 0, agora: MEIO_DIA,
    }, createLogger());

    expect(send).toHaveBeenCalledTimes(envios);
    expect(
      query.mock.calls.some(([sql]) => String(sql).includes("error_code = 'pre_go_live'")),
    ).toBe(envios === 0);
  });
});

/**
 * A TRAVA. O banco falso guarda a linha e aplica o que os UPDATEs dizem: tirar o
 * motivo só se ele está lá, repor, marcar. Sem estado, dois vigias "enviariam" os
 * dois e o teste não veria.
 */
const desvioParaFora = () => new Response(null, { status: 307, headers: { location: "https://atacante.exemplo/x" } });

describe("reconciliação × desvio para outro servidor", () => {
  const cfg = {
    wahaBaseUrl: "http://waha.interno", wahaApiKey: "test-key",
    intervalMs: 1, redriveMinAgeMs: 0, redriveBatchSize: 10, redriveSpacingMs: 0,
  };

  it("lista desviada: tique pulado, sem tocar em conexão nenhuma", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => desvioParaFora());
    const query = vi.fn();
    expect(await reconcileSessions({ query } as unknown as pg.Pool, cfg, createLogger())).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![1]).toMatchObject({ redirect: "manual", signal: expect.any(AbortSignal) });
    expect(query).not.toHaveBeenCalled();
  });

  it("retomada desviada: não conta como retomada, e a chave não sai", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      String(url).endsWith("/start") ? desvioParaFora() : Response.json([{ name: "s", status: "STOPPED" }]),
    );
    const query = vi.fn().mockResolvedValue({ rows: [{ id: "c", status: "STOPPED" }] });
    expect(await reconcileSessions({ query } as unknown as pg.Pool, cfg, createLogger())).toBe(0);
    expect(send.mock.calls.map(([url]) => String(url))).toEqual([
      "http://waha.interno/api/sessions?all=true",
      "http://waha.interno/api/sessions/s/start",
    ]);
    expect(send.mock.calls[1]![1]).toMatchObject({ redirect: "manual", signal: expect.any(AbortSignal) });
  });

  it("de http para https no mesmo nome: a lista é lida, e conexão boa fica como está", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      String(url).startsWith("http:")
        ? new Response(null, { status: 301, headers: { location: String(url).replace("http:", "https:") } })
        : Response.json([{ name: "s", status: "WORKING" }]),
    );
    const query = vi.fn().mockResolvedValue({ rows: [{ id: "c", status: "WORKING" }] });
    expect(await reconcileSessions({ query } as unknown as pg.Pool, cfg, createLogger())).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe("redrive × envio em dobro", () => {
  const cfg = {
    wahaBaseUrl: "http://127.0.0.1:9999", wahaApiKey: "test-key",
    intervalMs: 1, redriveMinAgeMs: 0, redriveBatchSize: 10, redriveSpacingMs: 0, agora: MEIO_DIA,
  };
  function banco(metadata: Record<string, unknown>) {
    const linha: { status: string; metadata: Record<string, unknown>; error_code?: unknown } = {
      status: "queued", metadata: { ...metadata },
    };
    const avisos: unknown[][] = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      if (/count\(\*\)/i.test(sql)) return { rows: [{ n: "0" }] };
      const espera = linha.status === "queued" && linha.metadata.queued_reason != null;
      if (/^\s*select\s+m\.id/i.test(sql)) {
        // Honra o filtro da consulta: sem ele, a linha em voo entra no lote.
        const exigeMotivo = /metadata->>'queued_reason' is not null/i.test(sql);
        if (linha.status !== "queued" || (exigeMotivo && !espera)) return { rows: [] };
        return { rows: [{
          id: "m-1", organization_id: "org-1", conversation_id: "conv-1", contact_id: null, body: "Olá",
          sent_via: "ai", waha_session_name: "default", wa_identity: null, wa_lid: null,
          phone_number: "+5527999998888", is_group: false, group_chat_id: null,
          queued_reason: linha.metadata.queued_reason ?? null,
        }] };
      }
      if (/select\s+s\.metadata/i.test(sql)) {
        if (/set metadata = m\.metadata - 'queued_reason'/i.test(sql)) {
          if (!espera) return { rows: [] };
          delete linha.metadata.queued_reason;
        }
        return { rows: [{
          metadata: {}, phone_number: "+5527999998888", operante: true,
          tentativas: linha.metadata.tentativas_de_reenvio == null ? null : String(linha.metadata.tentativas_de_reenvio),
        }] };
      }
      if (/jsonb_build_object\('queued_reason'/i.test(sql) && linha.status === "queued") {
        linha.metadata.queued_reason = params[2];
        if (Number(params[3]) > 0) linha.metadata.tentativas_de_reenvio = params[3];
      }
      if (/insert into agent_inbox_items/i.test(sql)) avisos.push(params);
      if (/set status = 'failed', error_code = \$3/i.test(sql)) {
        linha.status = "failed";
        linha.error_code = params[2];
      }
      if (/set status = 'sent'/i.test(sql)) linha.status = "sent";
      return { rows: [] };
    });
    return { linha, avisos, pool: { query } as unknown as pg.Pool };
  }
  const aceito = () => new Response(JSON.stringify({ id: { id: "3EB0NEW" } }), { status: 200 });

  it("linha sem motivo (em voo, ou saiu e não foi marcada) não é reenviada", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => aceito());
    const { pool } = banco({});
    expect(await redriveQueued(pool, cfg, createLogger())).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("dois vigias ao mesmo tempo: só um manda", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => aceito());
    const { pool, linha } = banco({ queued_reason: "channel_session_not_working" });
    const [a, b] = await Promise.all([redriveQueued(pool, cfg, createLogger()), redriveQueued(pool, cfg, createLogger())]);
    expect(a + b).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(linha.status).toBe("sent");
  });

  it.each([
    ["tempo esgotado", async () => { throw new DOMException("timeout", "TimeoutError"); }],
    ["502 do gateway", async () => new Response("", { status: 502 })],
  ])("%s: pode ter saído, então não volta à fila", async (_caso, resposta) => {
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(resposta as unknown as typeof fetch);
    const { pool, linha } = banco({ queued_reason: "channel_session_not_working" });
    await redriveQueued(pool, cfg, createLogger());
    await redriveQueued(pool, cfg, createLogger());
    expect(send).toHaveBeenCalledTimes(1);
    expect(linha).toEqual({ status: "queued", metadata: {} });
  });

  it.each([
    ["recusa do WAHA (422)", async () => new Response("", { status: 422 }), { tentativas_de_reenvio: 1 }],
    ["conexão recusada", async () => { throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }); }, {}],
  ])("%s: não saiu, e o motivo volta para o próximo tique", async (_caso, resposta, contador) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(resposta as unknown as typeof fetch);
    const { pool, linha } = banco({ queued_reason: "channel_session_not_working" });
    await redriveQueued(pool, cfg, createLogger());
    expect(linha.metadata).toEqual({ queued_reason: "channel_session_not_working", ...contador });
  });

  it("desvio para outro servidor: a chave não sai, e a mensagem volta à fila", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => desvioParaFora());
    const { pool, linha } = banco({ queued_reason: "channel_session_not_working" });
    await redriveQueued(pool, cfg, createLogger());
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![1]).toMatchObject({ redirect: "manual", signal: expect.any(AbortSignal) });
    expect(linha).toMatchObject({ status: "queued", metadata: { queued_reason: "channel_session_not_working" } });
  });

  it.each([[500, 3], [429, 3], [400, 1], [404, 1]])(
    "resposta %i do WAHA: %i envio(s) no máximo, e termina em falha com aviso",
    async (status, envios) => {
      const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("", { status }));
      const { pool, linha, avisos } = banco({ queued_reason: "channel_session_not_working" });
      for (let i = 0; i < 6; i++) await redriveQueued(pool, cfg, createLogger());
      expect(send).toHaveBeenCalledTimes(envios);
      expect(linha).toMatchObject({ status: "failed", error_code: "waha_error" });
      expect(avisos).toHaveLength(1);
    },
  );
});
