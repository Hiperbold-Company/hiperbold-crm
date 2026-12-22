/**
 * O aviso de caso não pede para ninguém digitar um id de 36 caracteres: o caso
 * é nomeado por um código curto, e o comando com esse código o resolve pelas
 * entregas feitas àquele número.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { codigoCurtoDoCaso } from "@/lib/escalacao/codigo-curto-do-caso";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { consumirComResultado, TENTATIVAS_DE_CODIGO } from "@/lib/escalacao/resposta-whatsapp-ao-caso";
import { montarAvisoDeCaso, montarAvisoDeTeste } from "@/lib/escalacao/texto-do-aviso";
import { FalhaPermanenteDeIngestao, FalhaTransitoriaDeIngestao } from "@/lib/waha/falha-transitoria";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const PHONE = "+5531992220002";
const CASE = "0b1f7a2e-0000-4000-8000-000000000001";
const OUTRO_COM_MESMO_CODIGO = "0b1f9999-0000-4000-8000-000000000002";

const mocks = vi.hoisted(() => ({ send: vi.fn(async () => ({ externalId: "ack" })) }));

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/escalacao/aviso-ao-suporte.handler", () => ({
  criarTransporteDoAviso: async () => ({
    configurado: async () => true,
    resolveDestino: async () => ({ to: PHONE }),
    envia: mocks.send,
  }),
}));
vi.mock("@/lib/agent-engine/pacing/ledger-supabase", () => ({
  criarPacingDoCanal: async () => ({
    decide: async () => ({ liberado: true }),
    registraEnvio: async () => undefined,
  }),
}));

type Linha = Record<string, unknown>;

function entrega(over: Linha = {}): Linha {
  return {
    organization_id: ORG,
    channel_session_id: SESSION,
    destino: PHONE,
    status: "enviado",
    case_id: CASE,
    created_at: "2026-12-21T10:00:00.000Z",
    ...over,
  };
}

type Opcoes = {
  membro?: boolean;
  modo?: "fixo" | "responsavel";
  /** `config_aviso_de_caso.ligado`. */
  ligado?: boolean;
  /** `agent_cases.status` por caso; ausente = esperando a equipe. */
  status?: Record<string, string>;
  org?: string;
  resultado?: string;
  /** Tabela (ou "rpc") que devolve erro, e o erro. */
  falha?: { em: string; erro: { code?: string; message: string } };
};

/** Aplica `eq` e `in` de verdade: sem isso o isolamento não seria medido. */
function db(entregas: Linha[], opcoes: Opcoes = {}) {
  const org = opcoes.org ?? ORG;
  const recibos = new Set<string>();
  const rpc = vi.fn(async (nome: string, _args?: unknown) =>
    nome === "fn_responder_caso_por_whatsapp" && opcoes.falha?.em === "rpc"
      ? { data: null, error: opcoes.falha.erro }
      : { data: opcoes.resultado ?? "accepted", error: null },
  );
  const casos: Linha[] = entregas.map((e) => ({
    id: e.case_id,
    organization_id: org,
    status: opcoes.status?.[String(e.case_id)] ?? "awaiting_human",
  }));
  const from = (tabela: string) => {
    let linhas: Linha[] =
      tabela === "entregas_de_aviso_de_caso" ? [...entregas] : tabela === "agent_cases" ? [...casos] : [];
    const erro = opcoes.falha?.em === tabela ? opcoes.falha.erro : null;
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.order = () => b;
    b.is = () => b;
    b.not = () => b;
    b.limit = () => b;
    b.eq = (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), b);
    b.in = (c: string, v: unknown[]) => ((linhas = linhas.filter((l) => v.includes(l[c]))), b);
    // O índice único de verdade: a segunda gravação da mesma chave leva 23505.
    b.insert = async (linha: Linha) => {
      const chave = `${tabela}:${linha.organization_id}:${linha.key}:${linha.endpoint}`;
      if (recibos.has(chave)) return { error: { code: "23505", message: "duplicate key" } };
      recibos.add(chave);
      return { error: null };
    };
    b.maybeSingle = async () => ({
      data:
        tabela === "config_aviso_de_caso"
          ? {
              telefone_destino: PHONE,
              destino_jid: null,
              resposta_whatsapp_habilitada: true,
              channel_session_id: SESSION,
              destino_modo: opcoes.modo ?? "fixo",
              ligado: opcoes.ligado ?? true,
            }
          : null,
      error: null,
    });
    b.then = (resolve: (x: unknown) => unknown) =>
      resolve({
        data: erro
          ? null
          : tabela === "user_organizations" && opcoes.membro
            ? [{ whatsapp_e164: PHONE }]
            : linhas,
        error: erro,
      });
    return b;
  };
  return { rpc, client: { rpc, from } as never };
}

const entrada = (texto: string, externalId = "msg-1", organizationId = ORG) => ({
  organizationId,
  channelSessionId: SESSION,
  identidade: { kind: "phone" as const, phone: PHONE, lid: null },
  direction: "inbound" as const,
  texto,
  externalId,
});

const respostas = (rpc: ReturnType<typeof db>["rpc"]) =>
  rpc.mock.calls.filter((c) => c[0] === "fn_responder_caso_por_whatsapp").map((c) => c[1]);

beforeEach(() => {
  vi.clearAllMocks();
  limparCacheDoNumeroInterno();
});

describe("o texto do aviso", () => {
  it("fora do link, não leva o id do caso e ensina o comando com o código", () => {
    const link = `https://crm.exemplo.com.br/app/ai/cases?caso=${CASE}`;
    const texto = montarAvisoDeCaso({
      marca: "Acme CRM",
      idioma: "pt-BR",
      kind: "financeiro",
      source: "agent",
      title: "Desconto",
      summary: null,
      blocker: null,
      caseId: CASE,
      nomeDoCliente: "Maria",
      link,
      respostaWhatsappHabilitada: true,
    });
    expect(codigoCurtoDoCaso(CASE)).toBe("#0B1F");
    expect(texto.replace(link, "")).not.toContain(CASE);
    expect(texto).toContain("Caso: #0B1F");
    expect(texto).toContain("RESPONDER #0B1F <resposta ou decisão>");
    expect(texto).toContain("PERGUNTAR #0B1F <pergunta ao cliente>");
  });

  it("a mensagem de teste mostra que o código leva o #", () => {
    const texto = montarAvisoDeTeste({
      marca: "Acme CRM",
      idioma: "pt-BR",
      link: "https://crm.exemplo.com.br/app/ai/cases",
      respostaWhatsappHabilitada: true,
    });
    expect(texto).toContain("#0B1F");
  });
});

describe("o comando com o código", () => {
  it("resolve o caso pela entrega feita a este número", async () => {
    const banco = db([entrega()]);
    const r = await consumirComResultado(banco.client, entrada("responder #0b1f Pode dar 10%."));
    expect(r).toEqual({ consumed: true, result: "accepted" });
    expect(respostas(banco.rpc)).toEqual([
      expect.objectContaining({ p_case: CASE, p_action: "resolved", p_body: "Pode dar 10%." }),
    ]);
  });

  it.each([
    ["de outra organização", [entrega({ organization_id: "outra" })]],
    ["de outro número", [entrega({ destino: "+5511900000000" })]],
    ["que não chegou a sair", [entrega({ status: "falhou" })]],
    ["com o mesmo código em dois casos", [entrega(), entrega({ case_id: OUTRO_COM_MESMO_CODIGO })]],
  ])("não resolve caso %s: responde o formato", async (_nome, entregas) => {
    const banco = db(entregas);
    const r = await consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode."));
    expect(r).toEqual({ consumed: true, result: "malformed" });
    expect(respostas(banco.rpc)).toEqual([]);
    expect(mocks.send).toHaveBeenCalledWith(
      ORG,
      expect.anything(),
      { to: PHONE },
      expect.stringContaining("RESPONDER #0B1F"),
    );
  });

  it("frase de cliente da equipe que começa com o verbo segue como conversa", async () => {
    const banco = db([entrega()], { membro: true, modo: "responsavel" });
    const r = await consumirComResultado(banco.client, entrada("Responder com calma, por favor."));
    expect(r).toEqual({ consumed: false, result: null });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("fora da conexão dos avisos, \"Responder\" de um membro segue como mensagem dele", async () => {
    const banco = db([entrega()], { membro: true, modo: "responsavel" });
    const r = await consumirComResultado(banco.client, {
      ...entrada("Responder"),
      channelSessionId: "33333333-3333-4333-8333-333333333333",
    });
    expect(r).toEqual({ consumed: false, result: null });
  });

  it("dois casos com o mesmo código e só um esperando a equipe: responde o que espera", async () => {
    const banco = db([entrega(), entrega({ case_id: OUTRO_COM_MESMO_CODIGO })], {
      status: { [CASE]: "resolved" },
    });
    const r = await consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode."));
    expect(r).toEqual({ consumed: true, result: "accepted" });
    expect(respostas(banco.rpc)).toEqual([
      expect.objectContaining({ p_case: OUTRO_COM_MESMO_CODIGO }),
    ]);
  });

  it("caso já respondido: diz isso, e não que o formato está errado", async () => {
    const um = db([entrega()], { status: { [CASE]: "resolved" }, resultado: "case_unavailable" });
    expect(await consumirComResultado(um.client, entrada("RESPONDER #0B1F Pode."))).toEqual({
      consumed: true,
      result: "unavailable",
    });
    const dois = db([entrega(), entrega({ case_id: OUTRO_COM_MESMO_CODIGO })], {
      status: { [CASE]: "resolved", [OUTRO_COM_MESMO_CODIGO]: "cancelled" },
    });
    expect(await consumirComResultado(dois.client, entrada("RESPONDER #0B1F Pode.", "msg-2"))).toEqual({
      consumed: true,
      result: "unavailable",
    });
    expect(respostas(dois.rpc)).toEqual([]);
  });

  it.each([
    "Responder cada item da lista leva tempo, me ajuda?",
    "Perguntar cafe da manha está incluso?",
    "responder 0b1f sem o sinal",
  ])("sem o # é conversa de quem também é cliente: %s", async (texto) => {
    const banco = db([entrega()], { membro: true, modo: "responsavel" });
    expect(await consumirComResultado(banco.client, entrada(texto))).toEqual({
      consumed: false,
      result: null,
    });
    expect(respostas(banco.rpc)).toEqual([]);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each(["RESPONDER #0B1F Pode.", `RESPONDER ${CASE} Pode.`])(
    "com o aviso desligado não há comando: %s segue como mensagem do membro",
    async (texto) => {
      const banco = db([entrega()], { membro: true, modo: "responsavel", ligado: false });
      expect(await consumirComResultado(banco.client, entrada(texto))).toEqual({
        consumed: false,
        result: null,
      });
      expect(respostas(banco.rpc)).toEqual([]);
    },
  );
});

describe("a reentrega do mesmo webhook", () => {
  it("não repete a resposta de formato, e outra mensagem recebe a dela", async () => {
    const banco = db([]);
    await consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode."));
    await consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode."));
    expect(mocks.send).toHaveBeenCalledTimes(1);
    await consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode.", "msg-2"));
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it("não repete o \"Não consegui\"", async () => {
    const banco = db([entrega()], { resultado: "case_unavailable" });
    await consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode."));
    await consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode."));
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
});

describe("falha do banco não some com a resposta da equipe", () => {
  const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };

  it.each(["entregas_de_aviso_de_caso", "agent_cases", "rpc"])(
    "%s fora do ar: pede a reentrega em vez de responder que o formato está errado",
    async (em) => {
      const banco = db([entrega()], { falha: { em, erro: TIMEOUT } });
      await expect(
        consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode.")),
      ).rejects.toBeInstanceOf(FalhaTransitoriaDeIngestao);
      expect(mocks.send).not.toHaveBeenCalled();
    },
  );

  it("erro de dado não pede reentrega, mas sai como falha e não como mensagem ignorada", async () => {
    const banco = db([entrega()], { falha: { em: "rpc", erro: { code: "22023", message: "invalid" } } });
    await expect(
      consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode.")),
    ).rejects.toBeInstanceOf(FalhaPermanenteDeIngestao);
  });
});

describe("o limite de tentativas de código", () => {
  const codigo = (n: number) => `#${(0x1000 + n).toString(16).toUpperCase()}`;

  it("depois do teto, nem o código certo é procurado, e o aviso de espera sai uma vez", async () => {
    const org = "aaaaaaaa-0000-4000-8000-000000000001";
    const banco = db([entrega({ organization_id: org })], { org });
    for (let n = 0; n < TENTATIVAS_DE_CODIGO; n += 1) {
      const r = await consumirComResultado(banco.client, entrada(`RESPONDER ${codigo(n)} x`, `m-${n}`, org));
      expect(r.result).toBe("malformed");
    }
    mocks.send.mockClear();
    for (const id of ["certo-1", "certo-2"]) {
      const r = await consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode.", id, org));
      expect(r).toEqual({ consumed: true, result: "rate_limited" });
    }
    expect(respostas(banco.rpc)).toEqual([]);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledWith(
      org,
      expect.anything(),
      { to: PHONE },
      expect.stringContaining("Muitas tentativas"),
    );
  });

  it("código certo, reentrega e banco fora não gastam tentativa", async () => {
    const org = "aaaaaaaa-0000-4000-8000-000000000002";
    const banco = db([entrega({ organization_id: org })], { org });
    const fora = db([entrega({ organization_id: org })], {
      org,
      falha: { em: "agent_cases", erro: { code: "57014", message: "timeout" } },
    });
    for (let n = 0; n < TENTATIVAS_DE_CODIGO + 2; n += 1) {
      await consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode.", `ok-${n}`, org));
      await consumirComResultado(banco.client, entrada("RESPONDER #FFFF x", "sempre-a-mesma", org));
      await consumirComResultado(fora.client, entrada("RESPONDER #0B1F Pode.", `f-${n}`, org)).catch(() => {});
    }
    const r = await consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode.", "ultima", org));
    expect(r.result).toBe("accepted");
  });
});
