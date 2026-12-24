import { createHash, createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * D-240, rota `POST /api/v1/webhooks/waha/[token]`:
 *
 *   (2) o arquivo (`webhook_events_log`, legível por gerente+) não serve de reenvio: a assinatura vai
 *       como hash sha256, o token do caminho não é gravado e os cabeçalhos saem sem a assinatura e sem
 *       a chave da API;
 *   (3) token desconhecido é recusado SEM ler o corpo, e tokens desconhecidos seguidos do mesmo IP
 *       levam 429; entrega cujo token resolve nunca leva 429, nem com o balde do IP cheio (o WAHA
 *       entrega tudo de um IP só, e o IP pode ser forjado).
 *
 * A autenticação e o contador são os reais (sem Redis no teste: contador em memória). Dublês: o
 * banco, a auditoria e a ingestão.
 */

const SEGREDO = "a".repeat(64);
const TOKEN = "token-valido-0000001";
const SESSAO = {
  id: "sess-a", organization_id: "org-a", waha_session_name: "sessao-a",
  webhook_secret_encrypted: "\\xcifrado-a", status: "WORKING", is_warmup_complete: true, warmup_started_at: null,
};

const arquivados: Array<Record<string, unknown>> = [];
let consultas = 0;

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      if (tabela === "webhook_events_log") {
        return {
          insert: (linha: Record<string, unknown>) => {
            arquivados.push(linha);
            return { select: () => ({ maybeSingle: async () => ({ data: { id: "log-1" }, error: null }) }) };
          },
        };
      }
      let token: unknown = null;
      const b = {
        select: () => b,
        eq: (coluna: string, valor: unknown) => { if (coluna === "webhook_path_token") token = valor; return b; },
        is: () => b,
        maybeSingle: async () => {
          consultas++;
          return { data: token === TOKEN ? SESSAO : null, error: null };
        },
      };
      return b;
    },
    rpc: async () => ({ data: SEGREDO, error: null }),
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/instalacao/comportamento-servidor", () => ({ carregarComportamentoDaInstalacao: async () => undefined }));
vi.mock("@/lib/waha/desfecho-do-webhook", () => ({
  REENTREGA_EM_SEGUNDOS: 5,
  processarEventoWaha: async () => "processado",
}));

import { POST } from "@/app/api/v1/webhooks/waha/[token]/route";
import { limparMemoriaDeSessoes } from "@/lib/waha/sessao-do-webhook";

const assinar = (corpo: string) => createHmac("sha512", SEGREDO).update(corpo, "utf8").digest("hex");
const evento = JSON.stringify({
  event: "message.any", session: "sessao-a",
  payload: { id: "false_5531988887777@c.us_ABC", from: "5531988887777@c.us", fromMe: false, body: "oi", timestamp: 1763400000 },
});

let ipSeq = 0;
/** Um IP novo por teste: o contador em memória é por IP e vive entre os testes. */
const novoIp = () => `203.0.113.${++ipSeq}`;

function entregar(token: string, corpo: string, opcoes: { ip: string; assinatura?: string; corpoLido?: { lido: boolean } }) {
  const headers = new Headers({
    "x-forwarded-for": opcoes.ip,
    "content-type": "application/json",
    "x-api-key": "chave-que-nao-pode-ir-ao-arquivo",
    // o proxy grava o caminho inteiro (com o token) em toda requisição
    "x-pathname": `/api/v1/webhooks/waha/${token}`,
    "x-forwarded-uri": `/api/v1/webhooks/waha/${token}?a=1`,
    ...(opcoes.assinatura ? { "x-webhook-hmac": opcoes.assinatura, "x-webhook-hmac-algorithm": "sha512" } : {}),
  });
  const marca = opcoes.corpoLido;
  const req = {
    get body() {
      if (marca) marca.lido = true;
      return new Response(corpo).body;
    },
    text: async () => {
      if (marca) marca.lido = true;
      return corpo;
    },
    headers,
  } as never;
  return POST(req, { params: Promise.resolve({ token }) });
}

beforeEach(() => {
  limparMemoriaDeSessoes();
  arquivados.length = 0;
  consultas = 0;
});

describe("arquivo do webhook sem material de reenvio (D-240.2)", () => {
  it("grava o hash da assinatura, sem o token do caminho e sem assinatura nem chave nos cabeçalhos", async () => {
    const assinatura = assinar(evento);
    const res = await entregar(TOKEN, evento, { ip: novoIp(), assinatura });
    expect(res.status).toBe(200);
    expect(arquivados).toHaveLength(1);
    const linha = arquivados[0]!;
    expect(linha.webhook_path_token).toBeNull();
    expect(linha.signature_header).toBe(`sha256:${createHash("sha256").update(assinatura, "utf8").digest("hex")}`);
    expect(JSON.stringify(linha)).not.toContain(assinatura);
    expect(JSON.stringify(linha)).not.toContain(TOKEN);
    const headers = linha.headers as Record<string, string>;
    expect(headers["x-webhook-hmac"]).toBeUndefined();
    expect(headers["x-api-key"]).toBeUndefined();
    expect(headers["x-pathname"]).toBeUndefined();
    expect(headers["x-forwarded-uri"]).toBeUndefined();
    expect(JSON.stringify(linha.headers)).not.toContain(TOKEN);
    expect(headers["content-type"]).toBe("application/json");
    // o corpo continua no arquivo (o reprocessamento lê `payload_parsed`)
    expect(linha.raw_body).toBe(evento);
    expect(linha.payload_parsed).toMatchObject({ event: "message.any" });
  });
});

describe("token antes do corpo e freio de recusas (D-240.3)", () => {
  it("token desconhecido: 404 sem ler o corpo", async () => {
    const corpoLido = { lido: false };
    const res = await entregar("token-que-nao-existe-1", evento, { ip: novoIp(), corpoLido });
    expect(res.status).toBe(404);
    expect(corpoLido.lido).toBe(false);
  });

  it("controle: token conhecido lê o corpo", async () => {
    const corpoLido = { lido: false };
    await entregar(TOKEN, evento, { ip: novoIp(), assinatura: assinar(evento), corpoLido });
    expect(corpoLido.lido).toBe(true);
  });

  it("depois de 30 tokens desconhecidos no minuto, o mesmo IP leva 429 sem ler o corpo", async () => {
    const ip = novoIp();
    for (let i = 0; i < 30; i++) {
      expect((await entregar(`token-chutado-${String(i).padStart(4, "0")}`, evento, { ip })).status).toBe(404);
    }
    const corpoLido = { lido: false };
    const res = await entregar("token-chutado-ultimo", evento, { ip, corpoLido });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(corpoLido.lido).toBe(false);
  });

  it("com o balde do IP cheio de tokens desconhecidos, a entrega válida do MESMO IP passa (IP forjado não para a entrada)", async () => {
    const ip = novoIp();
    for (let i = 0; i < 40; i++) await entregar(`token-chutado-c${String(i).padStart(4, "0")}`, evento, { ip });
    expect((await entregar("token-chutado-cfim", evento, { ip })).status).toBe(429);
    expect((await entregar(TOKEN, evento, { ip, assinatura: assinar(evento) })).status).toBe(200);
  });

  it("assinatura recusada (401) não enche o balde: o token já identificou a conexão", async () => {
    const ip = novoIp();
    for (let i = 0; i < 40; i++) {
      expect((await entregar(TOKEN, evento, { ip, assinatura: "f".repeat(128) })).status).toBe(401);
    }
    expect((await entregar("token-chutado-dfim", evento, { ip })).status).toBe(404);
  });

  it("entrega válida nunca leva 429: 60 entregas assinadas do mesmo IP passam todas", async () => {
    const ip = novoIp();
    for (let i = 0; i < 60; i++) {
      expect((await entregar(TOKEN, evento, { ip, assinatura: assinar(evento) })).status).toBe(200);
    }
  });

  it("o freio é por IP: outro IP segue recebendo depois de um IP estourar", async () => {
    const ip = novoIp();
    for (let i = 0; i < 30; i++) await entregar(`token-chutado-b${String(i).padStart(4, "0")}`, evento, { ip });
    expect((await entregar(TOKEN, evento, { ip: novoIp(), assinatura: assinar(evento) })).status).toBe(200);
  });
});

describe("tamanho do corpo", () => {
  it("9 MB assinado entra; acima de 10 MB é 413 e nada é arquivado", async () => {
    const com = (mb: number) => JSON.stringify({ ...JSON.parse(evento), folga: "x".repeat(mb * 1024 * 1024) });
    const mandar = async (corpo: string) => (await entregar(TOKEN, corpo, { ip: novoIp(), assinatura: assinar(corpo) })).status;
    expect(await mandar(com(9))).toBe(200);
    arquivados.length = 0;
    expect(await mandar(com(10))).toBe(413);
    expect(arquivados).toHaveLength(0);
  });
});
