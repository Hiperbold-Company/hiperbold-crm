/**
 * O aviso ao contato quando a LIGAÇÃO remarca o compromisso dele.
 *
 * O banco é um dublê em memória que APLICA os filtros (`eq`, `is` em caminho
 * JSON): uma consulta sem `organization_id` enxerga as duas organizações. As
 * dependências de saída (remetente, janela de disparo, envio) são dublês das
 * peças do lembrete, que têm testes próprios; o que se mede aqui é a régua do
 * handler e da emissão.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { CanalDoLembrete } from "@/lib/agenda/remetente-do-lembrete";
import { PROVIDERS_DE_TELEFONE } from "@/lib/channels/capabilities";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { OrgNaoOperanteError } from "@/lib/organizacao/operante";

import {
  ACAO_AVISO_ENVIADO,
  ACAO_AVISO_NAO_ENVIADO,
  CHAVE_DA_FALHA,
  CHAVE_DA_RESERVA,
  CHAVE_DO_ENVIO,
  EVENTO_AVISO_DE_REMARCACAO_POR_VOZ,
  KIND_AVISO_DE_REMARCACAO_NAO_ENTREGUE,
  MOTIVO_ABRE_ITEM_NA_CENTRAL,
  aplicaAvisoDeRemarcacaoPorVoz,
  gravarItemNaCentral,
  textoDoItemNaCentral,
  type ItemNaCentral,
  publicarAvisoDeRemarcacaoPorVoz,
  textoDoAvisoDeRemarcacaoPorVoz,
  type DepsDoAvisoDeRemarcacao,
  type EnvioDoAviso,
} from "./aviso-de-remarcacao-por-voz";

// ─── banco em memória ───────────────────────────────────────────────────────

type Linha = Record<string, unknown>;
interface Banco {
  tabelas: Record<string, Linha[]>;
  consultas: Array<{ tabela: string; op: string; filtros: Array<[string, unknown]> }>;
  falhaNoInsert?: boolean;
  /** Código do erro devolvido pelo insert (ex.: '23505' do índice único). */
  codigoNoInsert?: string;
}

function valor(linha: Linha, coluna: string): unknown {
  const [base, chave] = coluna.split("->>");
  const v = linha[base!];
  if (chave === undefined) return v;
  return v && typeof v === "object" ? ((v as Linha)[chave] ?? null) : null;
}

function clienteDe(banco: Banco): never {
  return {
    from(tabela: string) {
      const filtros: Array<[string, unknown]> = [];
      let op: "select" | "insert" | "update" = "select";
      let patch: Linha = {};
      let limite = Infinity;
      const linhas = () => (banco.tabelas[tabela] ??= []);
      const casa = (l: Linha) => filtros.every(([c, v]) => (v === null ? valor(l, c) == null : valor(l, c) === v));
      const executar = () => {
        banco.consultas.push({ tabela, op, filtros: [...filtros] });
        if (op === "update") {
          const alvo = linhas().filter(casa);
          for (const l of alvo) Object.assign(l, structuredClone(patch));
          return { data: alvo.map((l) => ({ id: l.id })), error: null };
        }
        return { data: linhas().filter(casa).slice(0, limite).map((l) => structuredClone(l)), error: null };
      };
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
        is: (c: string, v: unknown) => (filtros.push([c, v]), q),
        limit: (n: number) => ((limite = n), q),
        update: (p: Linha) => ((op = "update"), (patch = p), q),
        insert: async (l: Linha) => {
          banco.consultas.push({ tabela, op: "insert", filtros: [] });
          if (banco.falhaNoInsert) return { error: { message: "insert falhou", code: banco.codigoNoInsert } };
          linhas().push({ id: `ev-${linhas().length + 1}`, metadata: {}, ...structuredClone(l) });
          return { error: null };
        },
        maybeSingle: async () => {
          const r = executar();
          return { data: (r.data as Linha[])[0] ?? null, error: null };
        },
        then: (ok: (r: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(executar()).then(ok, ko),
      };
      return q;
    },
  } as never;
}

// ─── cenário ────────────────────────────────────────────────────────────────

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const COMPROMISSO = "33333333-3333-4333-8333-333333333333";
const CONTATO = "44444444-4444-4444-8444-444444444444";
const LIGACAO = "55555555-5555-4555-8555-555555555555";
const ANTIGO = "2030-01-07T17:00:00.000Z";
const NOVO = "2030-01-08T12:00:00.000Z";

const CANAL: CanalDoLembrete = {
  id: "canal-1",
  provider: PROVIDERS_DE_TELEFONE[0] as string,
  status: "WORKING",
  archived_at: null,
  metadata: null,
  lastInboundAt: null,
};

function bancoPadrao(ajuste: (t: Record<string, Linha[]>) => void = () => undefined): Banco {
  const tabelas: Record<string, Linha[]> = {
    calendar_appointments: [
      {
        id: COMPROMISSO,
        organization_id: ORG,
        contact_id: CONTATO,
        conversation_id: null,
        title: "Retorno — exame de HIV",
        starts_at: NOVO,
        status: "confirmed",
        revision: 3,
        time_zone: "America/Sao_Paulo",
        calendar_event_types: { name: "Consulta inicial", reminder_channel_session_id: null },
      },
    ],
    voice_calls: [{ id: LIGACAO, organization_id: ORG, contact_id: CONTATO }],
    contacts: [{ id: CONTATO, organization_id: ORG, phone_number: "+5511999990000", is_blocked: false, is_personal: false, is_anonymized: false }],
    organizations: [{ id: ORG, timezone: "America/Sao_Paulo", locale: "pt-BR" }],
    event_log: [],
  };
  ajuste(tabelas);
  return { tabelas, consultas: [] };
}

function evento(banco: Banco, payload: Linha = {}, org = ORG): EventRow {
  const row: EventRow = {
    id: `ev-${banco.tabelas.event_log!.length + 1}`,
    organization_id: org,
    event_type: EVENTO_AVISO_DE_REMARCACAO_POR_VOZ,
    entity_kind: "calendar_appointment",
    entity_id: COMPROMISSO,
    payload: {
      appointment_id: COMPROMISSO,
      contact_id: CONTATO,
      voice_call_id: LIGACAO,
      starts_at_antigo: ANTIGO,
      starts_at_novo: NOVO,
      ...payload,
    },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
  banco.tabelas.event_log!.push({ ...row });
  return row;
}

function depsDe(banco: Banco, ajuste: Partial<DepsDoAvisoDeRemarcacao> = {}) {
  const enviados: EnvioDoAviso[] = [];
  const auditoria: Array<{ action: string; metadata: Record<string, unknown> }> = [];
  const itens: ItemNaCentral[] = [];
  const deps: DepsDoAvisoDeRemarcacao = {
    admin: clienteDe(banco),
    clock: () => new Date("2030-01-06T15:00:00.000Z"),
    remetente: vi.fn(async () => ({ canal: CANAL, motivo: null })) as never,
    janelaDeDisparo: async () => null,
    modoLeitura: async () => false,
    enviar: async (e) => {
      enviados.push(e);
    },
    abrirItemNaCentral: async (item) => {
      itens.push(item);
    },
    audita: (e) => auditoria.push({ action: e.action, metadata: e.metadata }),
    ...ajuste,
  };
  return { deps, enviados, auditoria, itens };
}

// ─── o texto ────────────────────────────────────────────────────────────────

describe("texto do aviso", () => {
  it("leva o tipo, o antes e o agora no fuso, e a frase de 'se não foi você'", () => {
    const texto = textoDoAvisoDeRemarcacaoPorVoz({
      tipoNome: "Consulta inicial",
      antigo: new Date(ANTIGO),
      novo: new Date(NOVO),
      fuso: "America/Sao_Paulo",
    });
    expect(texto).toContain("Seu horário foi remarcado na ligação.");
    expect(texto).toContain("Atendimento: Consulta inicial");
    expect(texto).toMatch(/Antes: segunda-feira, 07\/01 às 14:00/);
    expect(texto).toMatch(/\*Agora:\* terça-feira, 08\/01 às 09:00/);
    expect(texto).toContain("Se você não pediu essa mudança, responda esta mensagem.");
  });

  it("texto completo, linha a linha, com negrito do WhatsApp só no Agora", () => {
    const texto = textoDoAvisoDeRemarcacaoPorVoz({
      tipoNome: "Consulta inicial",
      antigo: new Date(ANTIGO),
      novo: new Date(NOVO),
      fuso: "America/Sao_Paulo",
    });
    expect(texto.split("\n")).toEqual([
      "Seu horário foi remarcado na ligação.",
      "Atendimento: Consulta inicial",
      "Antes: segunda-feira, 07/01 às 14:00",
      "*Agora:* terça-feira, 08/01 às 09:00",
      "Se você não pediu essa mudança, responda esta mensagem.",
    ]);
  });

  it("sem tipo e sem horário antigo: só as linhas que existem", () => {
    const texto = textoDoAvisoDeRemarcacaoPorVoz({
      tipoNome: null,
      antigo: null,
      novo: new Date(NOVO),
      fuso: "America/Sao_Paulo",
    });
    expect(texto.split("\n")).toEqual([
      "Seu horário foi remarcado na ligação.",
      "*Agora:* terça-feira, 08/01 às 09:00",
      "Se você não pediu essa mudança, responda esta mensagem.",
    ]);
  });

  it("segue o idioma da organização", () => {
    const texto = textoDoAvisoDeRemarcacaoPorVoz({
      tipoNome: "Consulta",
      antigo: null,
      novo: new Date(NOVO),
      fuso: "America/Sao_Paulo",
      idioma: "es",
    });
    expect(texto).toContain("Tu horario fue reprogramado en la llamada.");
    expect(texto).toContain("Si no pediste este cambio, responde a este mensaje.");
    expect(texto).not.toContain("Antes:");
  });
});

// ─── o handler ──────────────────────────────────────────────────────────────

describe("handler do aviso de remarcação por voz", () => {
  it("remarcação válida: envia UM aviso com o texto certo e audita sem conteúdo pessoal", async () => {
    const banco = bancoPadrao();
    const { deps, enviados, auditoria } = depsDe(banco);
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco));

    expect(r.status).toBe("ok");
    expect(enviados).toHaveLength(1);
    expect(enviados[0]).toMatchObject({ organizationId: ORG, contactId: CONTATO, canalId: "canal-1" });
    expect(enviados[0]!.corpo).toContain("Consulta inicial");
    expect(enviados[0]!.corpo).toMatch(/07\/01 às 14:00/);
    expect(enviados[0]!.corpo).toMatch(/08\/01 às 09:00/);
    // O título livre (pode ter dado de saúde) nunca vai na mensagem.
    expect(enviados[0]!.corpo).not.toContain("HIV");
    expect(auditoria).toEqual([{ action: ACAO_AVISO_ENVIADO, metadata: expect.any(Object) }]);
    const metadataAuditada = JSON.stringify(auditoria[0]!.metadata);
    expect(metadataAuditada).not.toContain("+5511");
    expect(metadataAuditada).not.toContain("Consulta inicial");
    // Toda leitura e a reserva filtraram a organização do evento (service role ignora RLS).
    for (const c of banco.consultas.filter((c) => c.tabela !== "organizations")) {
      expect(c.filtros).toContainEqual(["organization_id", ORG]);
    }
  });

  it("o mesmo evento entregue de novo pelo dreno não envia outra vez", async () => {
    const banco = bancoPadrao();
    const { deps, enviados } = depsDe(banco);
    const row = evento(banco);
    await aplicaAvisoDeRemarcacaoPorVoz(deps, row);
    const segunda = await aplicaAvisoDeRemarcacaoPorVoz(deps, row);

    expect(segunda).toMatchObject({ status: "skipped", detail: "ja_reservado" });
    expect(enviados).toHaveLength(1);
    expect(banco.tabelas.event_log![0]!.metadata).toHaveProperty(CHAVE_DA_RESERVA);
  });

  it.each([
    ["contato bloqueado (opt-out)", (t: Record<string, Linha[]>) => (t.contacts![0]!.is_blocked = true), "contato_bloqueado"],
    ["contato pessoal", (t: Record<string, Linha[]>) => (t.contacts![0]!.is_personal = true), "contato_pessoal"],
    ["compromisso cancelado", (t: Record<string, Linha[]>) => (t.calendar_appointments![0]!.status = "cancelled"), "compromisso_cancelado"],
    [
      "remarcado de novo depois",
      (t: Record<string, Linha[]>) => (t.calendar_appointments![0]!.starts_at = "2030-01-09T12:00:00.000Z"),
      "compromisso_mudou_de_novo",
    ],
    ["ligação que não é deste contato", (t: Record<string, Linha[]>) => (t.voice_calls![0]!.contact_id = "outro"), "ligacao_nao_confere"],
  ])("%s: não envia e registra o motivo", async (_nome, ajuste, motivo) => {
    const banco = bancoPadrao(ajuste);
    const { deps, enviados, auditoria } = depsDe(banco);
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco));

    expect(r).toMatchObject({ status: "skipped", detail: motivo });
    expect(enviados).toHaveLength(0);
    expect(auditoria).toEqual([{ action: ACAO_AVISO_NAO_ENVIADO, metadata: expect.objectContaining({ motivo }) }]);
  });

  it("sem canal de WhatsApp utilizável: não envia, não falha e registra o motivo", async () => {
    const banco = bancoPadrao();
    const { deps, enviados, auditoria } = depsDe(banco, {
      remetente: vi.fn(async () => ({ canal: null, motivo: "sem_canal" as const })) as never,
    });
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco));

    expect(r).toMatchObject({ status: "skipped", detail: "sem_canal" });
    expect(enviados).toHaveLength(0);
    expect(auditoria[0]).toMatchObject({ action: ACAO_AVISO_NAO_ENVIADO, metadata: { motivo: "sem_canal" } });
  });

  it("janela de 24 h da API oficial fechada: não envia (não há modelo aprovado para este texto)", async () => {
    const banco = bancoPadrao();
    const { deps, enviados } = depsDe(banco, {
      remetente: vi.fn(async () => ({ canal: null, motivo: "canal_fora_da_janela_24h" as const, foraDaJanela: CANAL })) as never,
    });
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco));
    expect(r).toMatchObject({ status: "skipped", detail: "canal_fora_da_janela_24h" });
    expect(enviados).toHaveLength(0);
  });

  it("janela de disparo fechada: adia o evento sem consumir a reserva", async () => {
    const banco = bancoPadrao();
    const { deps, enviados } = depsDe(banco, { janelaDeDisparo: async () => "2030-01-07T10:00:00.000Z" });
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco));

    expect(r).toMatchObject({ status: "retry", retry_at: "2030-01-07T10:00:00.000Z" });
    expect(enviados).toHaveLength(0);
    expect(banco.tabelas.event_log![0]!.metadata).not.toHaveProperty(CHAVE_DA_RESERVA);
  });

  it("falha no envio: não lança, não reenvia na volta do dreno e registra", async () => {
    const banco = bancoPadrao();
    const { deps, auditoria } = depsDe(banco, {
      enviar: async () => {
        throw new Error("provedor fora");
      },
    });
    const row = evento(banco);
    await expect(aplicaAvisoDeRemarcacaoPorVoz(deps, row)).resolves.toMatchObject({
      status: "skipped",
      detail: "erro_no_envio",
    });
    expect(auditoria[0]).toMatchObject({ metadata: { motivo: "erro_no_envio" } });
    expect(banco.tabelas.event_log![0]!.metadata).toHaveProperty(CHAVE_DA_FALHA);
    await expect(aplicaAvisoDeRemarcacaoPorVoz(deps, row)).resolves.toMatchObject({ detail: "ja_reservado" });
  });

  it("organização parada no meio do envio vira motivo, não erro", async () => {
    const banco = bancoPadrao();
    const { deps } = depsDe(banco, {
      enviar: async () => {
        throw new OrgNaoOperanteError(ORG, "suspended" as never);
      },
    });
    await expect(aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco))).resolves.toMatchObject({
      detail: "org_nao_operante",
    });
  });

  it("isolamento: evento de outra organização não alcança o compromisso, o contato nem a ligação desta", async () => {
    const banco = bancoPadrao();
    const { deps, enviados } = depsDe(banco);
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco, {}, OUTRA_ORG));

    expect(r).toMatchObject({ status: "skipped", detail: "compromisso_nao_encontrado" });
    expect(enviados).toHaveLength(0);
    // Toda leitura de tabela de organização filtrou a organização DO EVENTO.
    for (const c of banco.consultas.filter((c) => c.tabela !== "organizations")) {
      expect(c.filtros).toContainEqual(["organization_id", OUTRA_ORG]);
    }
  });

  it("payload inválido não envia", async () => {
    const banco = bancoPadrao();
    const { deps, enviados } = depsDe(banco);
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco, { appointment_id: "nao-e-uuid" }));
    expect(r).toMatchObject({ status: "skipped", detail: "payload_invalido" });
    expect(enviados).toHaveLength(0);
  });
});

// ─── a emissão ──────────────────────────────────────────────────────────────

describe("aviso que não sai: item na Central", () => {
  it.each([
    ["sem_canal"],
    ["canal_fora_da_janela_24h"],
    ["remetente_ambiguo"],
    ["canal_indicado_indisponivel"],
  ] as const)("%s: abre UM item ligado ao compromisso e à revisão", async (motivo) => {
    const banco = bancoPadrao();
    const { deps, enviados, itens } = depsDe(banco, {
      remetente: vi.fn(async () => ({ canal: null, motivo })) as never,
    });
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco));
    expect(r).toMatchObject({ status: "skipped", detail: motivo });
    expect(enviados).toHaveLength(0);
    expect(itens).toEqual([{ organizationId: ORG, appointmentId: COMPROMISSO, contactId: CONTATO, revision: 3, motivo }]);
  });

  it("erro no envio abre o item uma vez, e a volta do dreno não abre outro", async () => {
    const banco = bancoPadrao();
    const { deps, itens } = depsDe(banco, {
      enviar: async () => {
        throw new Error("provedor fora");
      },
    });
    const row = evento(banco);
    await aplicaAvisoDeRemarcacaoPorVoz(deps, row);
    await aplicaAvisoDeRemarcacaoPorVoz(deps, row);
    expect(itens).toEqual([{ organizationId: ORG, appointmentId: COMPROMISSO, contactId: CONTATO, revision: 3, motivo: "erro_no_envio" }]);
  });

  it.each([
    ["contato bloqueado", (t: Record<string, Linha[]>) => (t.contacts![0]!.is_blocked = true)],
    ["contato pessoal", (t: Record<string, Linha[]>) => (t.contacts![0]!.is_personal = true)],
    ["contato anonimizado", (t: Record<string, Linha[]>) => (t.contacts![0]!.is_anonymized = true)],
    ["compromisso cancelado", (t: Record<string, Linha[]>) => (t.calendar_appointments![0]!.status = "cancelled")],
    [
      "remarcado de novo depois",
      (t: Record<string, Linha[]>) => (t.calendar_appointments![0]!.starts_at = "2030-01-09T12:00:00.000Z"),
    ],
  ])("%s: não abre item (não enviar é o certo)", async (_nome, ajuste) => {
    const banco = bancoPadrao(ajuste);
    const { deps, itens } = depsDe(banco, {
      remetente: vi.fn(async () => ({ canal: null, motivo: "sem_canal" as const })) as never,
    });
    await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco));
    expect(itens).toHaveLength(0);
  });

  it("modo leitura não abre item", async () => {
    const banco = bancoPadrao();
    const { deps, itens } = depsDe(banco, { modoLeitura: async () => true });
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco));
    expect(r).toMatchObject({ detail: "assinatura_suspensa" });
    expect(itens).toHaveLength(0);
  });

  it("organização parada no meio do envio não abre item", async () => {
    const banco = bancoPadrao();
    const { deps, itens } = depsDe(banco, {
      enviar: async () => {
        throw new OrgNaoOperanteError(ORG, "suspended" as never);
      },
    });
    await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco));
    expect(itens).toHaveLength(0);
  });

  it("o mapa de motivos segue o briefing do dono: os de contramedida abrem, os de 'não enviar é o certo' não", () => {
    for (const m of ["canal_fora_da_janela_24h", "remetente_ambiguo", "sem_canal", "erro_no_envio", "reservado_sem_envio"] as const) {
      expect(MOTIVO_ABRE_ITEM_NA_CENTRAL[m], m).toBe(true);
    }
    for (const m of [
      "contato_bloqueado",
      "contato_pessoal",
      "contato_anonimizado",
      "assinatura_suspensa",
      "compromisso_cancelado",
    ] as const) {
      expect(MOTIVO_ABRE_ITEM_NA_CENTRAL[m], m).toBe(false);
    }
  });
});

describe("contato anonimizado (LGPD)", () => {
  it("não recebe aviso e registra o motivo", async () => {
    const banco = bancoPadrao((t) => (t.contacts![0]!.is_anonymized = true));
    const { deps, enviados, auditoria } = depsDe(banco);
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco));
    expect(r).toMatchObject({ status: "skipped", detail: "contato_anonimizado" });
    expect(enviados).toHaveLength(0);
    expect(auditoria[0]).toMatchObject({ metadata: { motivo: "contato_anonimizado" } });
  });
});

describe("reserva sem confirmação de envio", () => {
  const AGORA = new Date("2030-01-06T15:00:00.000Z");
  function reservadoHa(banco: Banco, minutos: number, extra: Linha = {}): EventRow {
    const row = evento(banco);
    const meta = { [CHAVE_DA_RESERVA]: new Date(AGORA.getTime() - minutos * 60_000).toISOString(), ...extra };
    banco.tabelas.event_log![0]!.metadata = meta;
    return { ...row, metadata: meta };
  }

  it("o envio que deu certo grava a marca de envio", async () => {
    const banco = bancoPadrao();
    const { deps } = depsDe(banco);
    await aplicaAvisoDeRemarcacaoPorVoz(deps, evento(banco));
    expect(banco.tabelas.event_log![0]!.metadata).toHaveProperty(CHAVE_DO_ENVIO);
  });

  it("reserva antiga sem envio vira item na Central (o envio morreu no meio)", async () => {
    const banco = bancoPadrao();
    const { deps, enviados, itens } = depsDe(banco);
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, reservadoHa(banco, 30));
    expect(r).toMatchObject({ status: "skipped", detail: "reservado_sem_envio" });
    expect(enviados).toHaveLength(0);
    expect(itens).toEqual([{ organizationId: ORG, appointmentId: COMPROMISSO, contactId: CONTATO, revision: 3, motivo: "reservado_sem_envio" }]);
  });

  it("reserva recente sem envio: volta depois, sem item (o outro dreno pode estar enviando)", async () => {
    const banco = bancoPadrao();
    const { deps, itens } = depsDe(banco);
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, reservadoHa(banco, 2));
    expect(r).toMatchObject({ status: "retry", retry_at: "2030-01-06T15:08:00.000Z" });
    expect(itens).toHaveLength(0);
  });

  it("reserva antiga com a mensagem gravada (a marca se perdeu): não abre item", async () => {
    const banco = bancoPadrao((t) => {
      t.messages = [{ id: "m-1", organization_id: ORG, metadata: { aviso_de_remarcacao_por_voz: "ev-1" } }];
    });
    const { deps, itens } = depsDe(banco);
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, reservadoHa(banco, 30));
    expect(r).toMatchObject({ status: "skipped", detail: "ja_reservado" });
    expect(itens).toHaveLength(0);
  });

  it("mensagem de OUTRA organização com o mesmo id não conta como envio", async () => {
    const banco = bancoPadrao((t) => {
      t.messages = [{ id: "m-1", organization_id: OUTRA_ORG, metadata: { aviso_de_remarcacao_por_voz: "ev-1" } }];
    });
    const { deps, itens } = depsDe(banco);
    await aplicaAvisoDeRemarcacaoPorVoz(deps, reservadoHa(banco, 30));
    expect(itens).toHaveLength(1);
  });

  it("reserva com marca de envio: não abre item", async () => {
    const banco = bancoPadrao();
    const { deps, itens } = depsDe(banco);
    const r = await aplicaAvisoDeRemarcacaoPorVoz(deps, reservadoHa(banco, 30, { [CHAVE_DO_ENVIO]: AGORA.toISOString() }));
    expect(r).toMatchObject({ detail: "ja_reservado" });
    expect(itens).toHaveLength(0);
  });
});

describe("texto e gravação do item da Central", () => {
  it("diz o que aconteceu e o motivo legível, sem nome, telefone nem título", () => {
    const { titulo, corpo } = textoDoItemNaCentral("canal_fora_da_janela_24h");
    expect(titulo).toBe("Aviso de remarcação não entregue");
    expect(corpo).toBe(
      "Compromisso remarcado por ligação; o contato não recebeu o aviso.\nMotivo: o WhatsApp do contato está fora da janela de 24 horas",
    );
  });

  it("segue o idioma da organização", () => {
    const { titulo, corpo } = textoDoItemNaCentral("sem_canal", "es");
    expect(titulo).toBe("Aviso de reprogramación no entregado");
    expect(corpo).toBe(
      "Cita reprogramada por llamada; el contacto no recibió el aviso.\nMotivo: no hay conexión de WhatsApp activa para enviar",
    );
  });

  it("grava o kind da Central ligado ao compromisso e à revisão, no idioma da organização", async () => {
    const banco = bancoPadrao((t) => (t.organizations![0]!.locale = "es"));
    await gravarItemNaCentral(clienteDe(banco), {
      organizationId: ORG,
      appointmentId: COMPROMISSO,
      contactId: CONTATO,
      revision: 3,
      motivo: "erro_no_envio",
    });
    expect(banco.tabelas.agent_inbox_items).toEqual([
      expect.objectContaining({
        organization_id: ORG,
        kind: KIND_AVISO_DE_REMARCACAO_NAO_ENTREGUE,
        ref_kind: "appointment",
        ref_id: COMPROMISSO,
        appointment_revision: 3,
        status: "open",
        title: "Aviso de reprogramación no entregado",
        body: "Cita reprogramada por llamada; el contacto no recibió el aviso.\nMotivo: el envío falló",
      }),
    ]);
  });

  it("contato anonimizado na hora de gravar: não grava item (LGPD, #701)", async () => {
    const banco = bancoPadrao((t) => (t.contacts![0]!.is_anonymized = true));
    await gravarItemNaCentral(clienteDe(banco), {
      organizationId: ORG,
      appointmentId: COMPROMISSO,
      contactId: CONTATO,
      revision: 3,
      motivo: "sem_canal",
    });
    expect(banco.tabelas.agent_inbox_items ?? []).toHaveLength(0);
  });

  it("item repetido (23505 do índice da revisão) e falha do banco não lançam", async () => {
    const item = { organizationId: ORG, appointmentId: COMPROMISSO, contactId: CONTATO, revision: 3, motivo: "sem_canal" as const };
    const repetido = { ...bancoPadrao(), falhaNoInsert: true, codigoNoInsert: "23505" };
    await expect(gravarItemNaCentral(clienteDe(repetido), item)).resolves.toBeUndefined();
    const quebrado = { ...bancoPadrao(), falhaNoInsert: true };
    await expect(gravarItemNaCentral(clienteDe(quebrado), item)).resolves.toBeUndefined();
  });
});

describe("publicação do pedido de aviso", () => {
  const remarcacao = {
    organizationId: ORG,
    appointmentId: COMPROMISSO,
    contactId: CONTATO,
    callId: LIGACAO,
    startsAtAntigo: ANTIGO,
    startsAtNovo: NOVO,
  };

  it("grava um evento só com ids e instantes, e não repete para o mesmo horário novo", async () => {
    const banco = bancoPadrao();
    const admin = clienteDe(banco);
    expect(await publicarAvisoDeRemarcacaoPorVoz(admin, remarcacao)).toBe(true);
    expect(await publicarAvisoDeRemarcacaoPorVoz(admin, remarcacao)).toBe(false);

    expect(banco.tabelas.event_log).toHaveLength(1);
    expect(banco.tabelas.event_log![0]).toMatchObject({
      organization_id: ORG,
      event_type: EVENTO_AVISO_DE_REMARCACAO_POR_VOZ,
      entity_id: COMPROMISSO,
      payload: {
        appointment_id: COMPROMISSO,
        contact_id: CONTATO,
        voice_call_id: LIGACAO,
        starts_at_antigo: ANTIGO,
        starts_at_novo: NOVO,
      },
    });
  });

  it("outra remarcação do mesmo compromisso para outro horário é outro aviso", async () => {
    const banco = bancoPadrao();
    const admin = clienteDe(banco);
    await publicarAvisoDeRemarcacaoPorVoz(admin, remarcacao);
    await publicarAvisoDeRemarcacaoPorVoz(admin, { ...remarcacao, startsAtAntigo: NOVO, startsAtNovo: "2030-01-09T12:00:00.000Z" });
    expect(banco.tabelas.event_log).toHaveLength(2);
  });

  it("outra ligação que volta a mover para o mesmo horário é outro aviso", async () => {
    const banco = bancoPadrao();
    const admin = clienteDe(banco);
    await publicarAvisoDeRemarcacaoPorVoz(admin, remarcacao);
    // a equipe devolveu pela tela; outra ligação move de novo para o mesmo horário
    await publicarAvisoDeRemarcacaoPorVoz(admin, { ...remarcacao, callId: "66666666-6666-4666-8666-666666666666" });
    expect(banco.tabelas.event_log).toHaveLength(2);
  });

  it("falha ao gravar não lança", async () => {
    const banco = { ...bancoPadrao(), falhaNoInsert: true };
    await expect(publicarAvisoDeRemarcacaoPorVoz(clienteDe(banco), remarcacao)).resolves.toBe(false);
  });

  it("só a ponte de voz emite o pedido: tela e agente de texto não alcançam este aviso", () => {
    const emissores: string[] = [];
    const varrer = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "node_modules") varrer(p);
        } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
          const s = readFileSync(p, "utf8");
          if (/publicarAvisoDeRemarcacaoPorVoz\(|voice_reschedule_notice_requested/.test(s)) emissores.push(p);
        }
      }
    };
    for (const raiz of ["app", "lib", "workers", "components"]) varrer(raiz);
    expect(emissores.sort()).toEqual(["lib/agenda/aviso-de-remarcacao-por-voz.ts", "workers/voice-agent/agenda-da-voz.ts"]);
  });
});
