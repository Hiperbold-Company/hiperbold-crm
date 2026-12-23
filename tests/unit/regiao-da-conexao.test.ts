import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type BancoEmMemoria, type Linha } from "../helpers/banco-em-memoria";

/**
 * A região (país e cidade) de onde a sessão do WhatsApp sai, do pedido da tela até o corpo que chega
 * ao servidor. O servidor é um dublê de `fetch` com o contrato documentado; o que se prova é o que ele
 * RECEBE em `/instance/create` (nunca a região) e `/instance/connect`, e que ela nunca impede a conexão.
 */

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

vi.mock("@/lib/automation/outbound-url", () => ({ assertSafeOutboundUrl: () => undefined }));
vi.mock("@/lib/automation/outbound-ip", () => ({ assertDestinoResolvidoSeguro: async () => undefined }));
vi.mock("@/lib/env", () => ({ env: { IA_DESTINOS_INTERNOS_PERMITIDOS: "" } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/ai/elegibilidade/pre-go-live", () => ({ metadataInicialDoCanal: () => ({}) }));
vi.mock("@/lib/channels/aviso-por-email", () => ({ avisarConexaoPorEmail: async () => undefined }));
vi.mock("@/lib/instalacao/config", () => ({
  valorDaInstalacao: async (chave: string) => ({
    valor: chave === "UAZAPI_SERVIDOR_URL" ? "https://qr.exemplo.com" : "admin-secreto-123",
    fonte: "banco",
  }),
}));
vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: async (_a: unknown, texto: string) => `\\xenc(${texto})`,
  decryptWebhookSecret: async (_a: unknown, cifrado: string) => /^\\xenc\((.*)\)$/.exec(cifrado)?.[1] ?? null,
}));

import { iniciarPareamento, PRAZO_DO_FLUXO_COM_REGIAO_MS, renovarPareamento } from "@/lib/channels/uazapi/pareamento";
import { iniciarReconexao } from "@/lib/channels/uazapi/reconexao";
import { lugarDoTelefone, PRAZO_DA_REGIAO_MS } from "@/lib/channels/uazapi/regiao";
import { logger } from "@/lib/logger";

const SERVIDOR = "https://qr.exemplo.com";
const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const TOKEN = "tok-instancia-abc";
const QR = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
const FLORIDA = "14075550123";
const BRASIL = "5511999999999";

type Corpo = Record<string, unknown>;
type Chamada = { metodo: string; url: string; cabecalhos: Record<string, string>; corpo: Corpo };

const CATALOGO: Array<{ value: string; state?: string; pais: string }> = [
  ...["miami", "orlando", "tampa", "naples", "ocala"].map((value) => ({ value, state: "fl", pais: "us" })),
  ...["dallas", "austin"].map((value) => ({ value, state: "tx", pais: "us" })),
  ...["toronto", "ottawa"].map((value) => ({ value, state: "on", pais: "ca" })),
  { value: "campinas", state: "sp", pais: "br" },
  { value: "singapore", pais: "sg" },
];

let banco: BancoEmMemoria;
let chamadas: Chamada[];
let proxy: () => Response;
let criar: (corpo: Corpo) => Response | Promise<Response>;
let conectar: (corpo: Corpo) => Response | Promise<Response>;
let catalogo: (() => Promise<Response>) | null;
/** Estados sucessivos do `/instance/status` ("caiu" = 500); o último se repete. */
let estados: string[];
/** O que mais o `/instance/status` traz (QR, código). */
let doFluxo: Corpo;

const resposta = (status: number, json: unknown = {}) =>
  new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
const temRegiao = (c: Corpo) => Object.keys(c).some((k) => k.startsWith("proxy_managed_"));
const corpos = (url: string) => chamadas.filter((c) => c.url === url).map((c) => c.corpo);
const doCatalogo = () => chamadas.filter((c) => c.url.startsWith("/proxy-managed/"));
const admin = () => banco as unknown as Parameters<typeof iniciarPareamento>[0];

function montar(pais: string | null, linha: Linha | null = null) {
  banco = criarBancoEmMemoria(
    {
      organizations: [
        { id: OUTRA_ORG, country: "SG" },
        { id: ORG, country: pais },
      ],
      channel_sessions: linha ? [linha] : [],
      channel_session_health: [],
      agent_inbox_items: [],
    },
    {
      rpc: {
        fn_channel_pareamento_qr_reservar: (a) => {
          banco.tabelas.channel_sessions!.push({
            ...sessao(null),
            id: a.p_session_id,
            organization_id: a.p_organization_id,
            uazapi_instance_id: `pendente-${String(a.p_session_id)}`,
            uazapi_token_encrypted: null,
          });
          return { data: { ok: true, id: a.p_session_id } };
        },
      },
    },
  );
}

/** Conexão com aquele número; sem número, um pareamento ainda pendente. */
function sessao(telefone: string | null): Linha {
  return {
    id: ID,
    organization_id: ORG,
    provider: "uazapi",
    status: telefone ? "SCAN_QR_CODE" : "STARTING",
    display_name: "WhatsApp",
    phone_number: telefone ? `+${telefone}` : null,
    uazapi_base_url: SERVIDOR,
    uazapi_instance_id: "inst-1",
    uazapi_token_encrypted: `\\xenc(${TOKEN})`,
    webhook_path_token: "caminho",
    archived_at: null,
    pareamento_qr_estado: telefone ? null : "pendente",
    pareamento_qr_iniciado_em: new Date().toISOString(),
    criada_pelo_crm: true,
    pareamento_qr_falhas: 0,
    pareamento_qr_codigos: 0,
    pareamento_qr_codigo_em: null,
    metadata: {},
  };
}

const iniciar = (telefone: string | null = null) => iniciarPareamento(admin(), { organizationId: ORG, telefone });
const reconectar = (telefone: string | null = null) =>
  iniciarReconexao(admin(), { organizationId: ORG, id: ID, telefone, urlDoWebhook: null });
const renovar = (telefone: string | null = null) =>
  renovarPareamento(admin(), { organizationId: ORG, id: ID, telefone });

beforeEach(() => {
  vi.mocked(logger.warn).mockClear();
  chamadas = [];
  catalogo = null;
  estados = ["disconnected"];
  doFluxo = {};
  proxy = () => resposta(200, { mode: "internal", proxy_managed_country: "br", proxy_managed_city: "recife" });
  criar = () => resposta(200, { token: TOKEN, instance: { id: "inst-1", token: TOKEN } });
  conectar = () => resposta(200, { instance: { status: "connecting", qrcode: QR } });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: string | URL, init?: RequestInit) => {
    const url = String(input).replace(SERVIDOR, "");
    const corpo = init?.body ? (JSON.parse(String(init.body)) as Corpo) : {};
    chamadas.push({ metodo: init?.method ?? "GET", url, cabecalhos: init?.headers as Record<string, string>, corpo });
    if (url === "/instance/create") return criar(corpo);
    if (url === "/instance/connect") return conectar(corpo);
    if (url === "/instance/proxy") return proxy();
    if (url === "/instance/disconnect") return resposta(200);
    if (url === "/instance/all") return resposta(200, []);
    if (url === "/instance/status") {
      const status = estados.length > 1 ? estados.shift() : estados[0];
      if (status === "caiu") return resposta(500);
      return resposta(200, { instance: { id: "inst-1", ...doFluxo, status, owner: status === "connected" ? FLORIDA : "" } });
    }
    if (url.startsWith("/proxy-managed/cities?")) {
      if (catalogo) return catalogo();
      const filtro = new URLSearchParams(url.split("?")[1]);
      const estado = filtro.get("state");
      return resposta(200, {
        cities: CATALOGO.filter((c) => c.pais === filtro.get("country") && (!estado || c.state === estado)),
      });
    }
    throw new Error(`rota não prevista: ${url}`);
  });
});
afterEach(() => vi.useRealTimers());

describe("de onde é o número", () => {
  it.each([
    ["Flórida", "+1 (407) 555-0123", { pais: "us", estado: "fl" }],
    ["Washington, DC", "12025550123", { pais: "us", estado: "dc" }],
    ["Toronto", "14165550123", { pais: "ca", estado: null }],
    ["Porto Rico", "17875550123", { pais: "pr", estado: null }],
    ["Jamaica", "18765550123", { pais: "jm", estado: null }],
    ["República Dominicana", "18095550123", { pais: "do", estado: null }],
    ["Brasil", BRASIL, { pais: "br", estado: null }],
    ["Portugal", "351912345678", { pais: "pt", estado: null }],
    ["Rússia", "+79161234567", { pais: "ru", estado: null }],
    ["Cazaquistão", "+77011234567", { pais: "kz", estado: null }],
    ["Singapura, com o +", "+65 8123 4567", { pais: "sg", estado: null }],
    ["Holanda, com o +", "+31988887777", { pais: "nl", estado: null }],
    ["Minas sem DDI", "31988887777", null],
    ["Minas sem DDI, com máscara", "(31) 98888-7777", null],
    ["São Paulo sem DDI", "11988887777", null],
    ["Flórida sem DDI", "4075550123", null],
    ["Singapura sem o + (10 dígitos, ambíguo)", "6581234567", null],
    ["+1 gratuito (vários países)", "18005550123", null],
    ["+1 com código que não existe", "19995550123", null],
    ["vazio", null, null],
  ])("%s", (_nome, telefone, esperado) => {
    expect(lugarDoTelefone(telefone)).toEqual(esperado);
  });
});

describe("conectar um número novo", () => {
  it("número da Flórida: cria só com o nome e pede a conexão numa cidade da Flórida; o catálogo não recebe token", async () => {
    montar("BR");
    expect(await iniciar(FLORIDA)).toMatchObject({ ok: true });

    expect(corpos("/instance/create")).toEqual([{ name: expect.any(String) }]);
    const [corpo] = corpos("/instance/connect");
    expect(corpo).toMatchObject({ phone: FLORIDA, proxy_managed_country: "us", proxy_managed_state: "fl" });
    expect(CATALOGO.filter((c) => c.state === "fl").map((c) => c.value)).toContain(corpo!.proxy_managed_city);
    expect(corpos("/instance/connect")).toHaveLength(1);
    expect(doCatalogo()).toHaveLength(1);
    expect(doCatalogo()[0]!.cabecalhos).toEqual({ accept: "application/json" });
  });

  it("número do Canadá: Canadá, nunca EUA, mesmo com a empresa nos EUA", async () => {
    montar("US");
    await iniciar("14165550123");
    expect(corpos("/instance/connect")[0]).toMatchObject({ proxy_managed_country: "ca", proxy_managed_state: "on" });
  });

  it("Porto Rico não está no catálogo: conecta sem região, e não vira EUA", async () => {
    montar("US");
    expect(await iniciar("17875550123")).toMatchObject({ ok: true });
    expect(corpos("/instance/connect").map(temRegiao)).toEqual([false]);
  });

  it("cidade sem estado no catálogo: o estado não vai", async () => {
    montar(null);
    await iniciar("+6581234567");
    const [corpo] = corpos("/instance/connect");
    expect(corpo).toMatchObject({ proxy_managed_country: "sg", proxy_managed_city: "singapore" });
    expect(corpo).not.toHaveProperty("proxy_managed_state");
  });

  it.each([
    ["número do Brasil, empresa nos EUA", "US", BRASIL],
    ["número de Minas sem DDI, empresa do Brasil", "BR", "31988887777"],
    ["sem número, empresa do Brasil", "BR", null],
    ["sem número, empresa sem país", null, null],
  ])("%s: nada é informado nem consultado", async (_nome, pais, telefone) => {
    montar(pais);
    await iniciar(telefone);
    expect(corpos("/instance/connect").map(temRegiao)).toEqual([false]);
    expect(doCatalogo()).toHaveLength(0);
  });

  it.each([
    ["sem número", null],
    ["número +1 gratuito", "18005550123"],
    ["número da Flórida sem DDI", "4075550123"],
  ])("%s: vale o país da empresa da sessão, com o estado da cidade escolhida", async (_nome, telefone) => {
    montar("US");
    await iniciar(telefone);
    const [corpo] = corpos("/instance/connect");
    expect(corpo!.proxy_managed_country).toBe("us");
    const cidade = CATALOGO.find((c) => c.value === corpo!.proxy_managed_city);
    expect(cidade).toMatchObject({ pais: "us", state: corpo!.proxy_managed_state });
  });

  it("conexões diferentes se espalham pelas cidades", async () => {
    montar("US");
    for (let i = 0; i < 40; i++) await iniciar(FLORIDA);
    expect(new Set(corpos("/instance/connect").map((c) => c.proxy_managed_city)).size).toBeGreaterThan(2);
  });

  it.each([
    ["responde 503", async () => resposta(503)],
    ["cai", async () => Promise.reject(new Error(`ECONNRESET ${FLORIDA}`))],
    ["responde outra coisa", async () => resposta(200, { nada: true })],
    ["só traz nomes fora do padrão", async () =>
      resposta(200, { cities: [{ value: "São Paulo" }, { value: "x".repeat(61) }, { value: "ok", state: "a b" }, { value: 1 }, null] })],
  ])("o catálogo %s: conecta sem região, e o log não leva número, token nem o texto do erro", async (_nome, falha) => {
    montar("US");
    catalogo = falha;
    expect(await iniciar(FLORIDA)).toMatchObject({ ok: true, qr: QR });
    expect(corpos("/instance/connect").map(temRegiao)).toEqual([false]);
    const log = JSON.stringify(vi.mocked(logger.warn).mock.calls);
    for (const proibido of [FLORIDA, TOKEN, "admin-secreto-123", "ECONNRESET"]) expect(log).not.toContain(proibido);
  });

  it("catálogo gigante: só as primeiras 5.000 cidades contam", async () => {
    montar("US");
    const cidades = Array.from({ length: 6_000 }, (_v, i) => ({ value: `c${i}`, state: "fl" }));
    catalogo = async () => resposta(200, { cities: cidades });
    for (let i = 0; i < 25; i++) await iniciar(FLORIDA);
    const numeros = corpos("/instance/connect").map((c) => Number(String(c.proxy_managed_city).slice(1)));
    expect(Math.max(...numeros)).toBeLessThan(5_000);
  });

  it("o catálogo não responde: espera só o prazo e conecta sem região", async () => {
    vi.useFakeTimers();
    montar("US");
    catalogo = () => new Promise(() => undefined);
    const pedido = iniciar(FLORIDA);
    await vi.advanceTimersByTimeAsync(PRAZO_DA_REGIAO_MS - 1);
    expect(corpos("/instance/connect")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pedido).toMatchObject({ ok: true });
    expect(corpos("/instance/connect").map(temRegiao)).toEqual([false]);
    expect(PRAZO_DA_REGIAO_MS).toBeLessThanOrEqual(5_000);
  });

  it.each([
    ["queda de rede", () => { throw new Error("ECONNRESET"); }],
    ["500", () => resposta(500)],
    ["503", () => resposta(503)],
    ["400", () => resposta(400)],
    ["200 sem token", () => resposta(200, {})],
  ])("%s na criação: nunca cria de novo", async (_nome, falha) => {
    montar("US");
    criar = falha;
    expect(await iniciar(FLORIDA)).toMatchObject({ ok: false });
    expect(corpos("/instance/create")).toHaveLength(1);
    expect(corpos("/instance/connect")).toHaveLength(0);
  });

  it("a região falha e o estado não se deixa ler: repete mesmo assim, porque a instância acabou de nascer", async () => {
    montar("US");
    estados = ["caiu"];
    const aceita = conectar;
    conectar = (c) => (temRegiao(c) ? resposta(503) : aceita(c));
    expect(await iniciar(FLORIDA)).toMatchObject({ ok: true, qr: QR });
    expect(corpos("/instance/connect").map(temRegiao)).toEqual([true, false]);
    expect(chamadas.some((c) => c.metodo === "DELETE")).toBe(false);
  });

  it("a criação demorou: não sobra tempo para tentar com região e repetir, então vai direto sem ela", async () => {
    vi.useFakeTimers();
    montar("US");
    const aceita = criar;
    criar = (c) => new Promise((pronto) => setTimeout(() => pronto(aceita(c)), 15_000));
    const pedido = iniciar(FLORIDA);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await pedido).toMatchObject({ ok: true, qr: QR });
    expect(corpos("/instance/connect").map(temRegiao)).toEqual([false]);
  });
});

describe("reconectar", () => {
  it("número dos EUA numa instância no Brasil: a região vai no connect, sempre a mesma cidade", async () => {
    montar("BR", sessao(FLORIDA));
    await reconectar();
    await reconectar();
    const [a, b] = corpos("/instance/connect");
    expect(a).toMatchObject({ proxy_managed_country: "us", proxy_managed_state: "fl" });
    expect(b).toEqual(a);
  });

  it("instância sem região gravada conta como Brasil, o padrão do servidor", async () => {
    montar("BR", sessao(FLORIDA));
    proxy = () => resposta(200, { mode: "internal" });
    await reconectar();
    expect(corpos("/instance/connect")[0]).toMatchObject({ proxy_managed_country: "us" });
  });

  it.each([
    ["EUA com Orlando", FLORIDA, { mode: "internal", proxy_managed_country: "us", proxy_managed_city: "orlando" }],
    ["Brasil com Recife", BRASIL, { mode: "internal", proxy_managed_country: "br", proxy_managed_city: "recife" }],
    ["Brasil sem região", BRASIL, { mode: "internal" }],
    ["proxy próprio", FLORIDA, { mode: "custom" }],
    ["conexão direta", FLORIDA, { mode: "none" }],
    ["resposta sem modo", FLORIDA, {}],
  ])("%s: nada é enviado, e o catálogo nem é lido", async (_nome, telefone, atual) => {
    montar("US", sessao(telefone));
    proxy = () => resposta(200, atual);
    expect(await reconectar()).toMatchObject({ estado: "aguardando", qr: QR });
    expect(corpos("/instance/connect")).toEqual([{}]);
    expect(doCatalogo()).toHaveLength(0);
  });

  it("não deu para ler a configuração atual: não arrisca trocar, e conecta", async () => {
    montar("US", sessao(FLORIDA));
    proxy = () => resposta(500);
    expect(await reconectar()).toMatchObject({ qr: QR });
    expect(corpos("/instance/connect")).toEqual([{}]);
  });

  it("número do Brasil numa instância nos EUA: volta para o Brasil", async () => {
    montar("US", sessao(BRASIL));
    proxy = () => resposta(200, { mode: "internal", proxy_managed_country: "us" });
    await reconectar();
    expect(corpos("/instance/connect")[0]).toMatchObject({ proxy_managed_country: "br", proxy_managed_city: "campinas" });
  });

  it.each([
    ["400", () => resposta(400)],
    ["500", () => resposta(500)],
    ["503", () => resposta(503)],
    ["queda de rede", () => { throw new Error("ECONNRESET"); }],
  ])("%s com região: relê o estado e repete UMA vez sem ela, mantendo o número", async (_nome, falha) => {
    montar("US", sessao(FLORIDA));
    conectar = (c) =>
      temRegiao(c) ? falha() : resposta(200, { instance: { status: "connecting", paircode: "ABCD-1234" } });
    expect(await reconectar(FLORIDA)).toMatchObject({ codigo: "ABCD-1234" });
    expect(corpos("/instance/connect").map(temRegiao)).toEqual([true, false]);
    expect(corpos("/instance/connect")[1]).toEqual({ phone: FLORIDA });
    const urls = chamadas.map((c) => c.url);
    expect(urls.slice(urls.indexOf("/instance/connect"))).toEqual(["/instance/connect", "/instance/status", "/instance/connect"]);
  });

  it("falha com e sem região: para na segunda", async () => {
    montar("US", sessao(FLORIDA));
    conectar = () => resposta(500);
    expect(await reconectar()).toMatchObject({ ok: false, status: 502 });
    expect(corpos("/instance/connect")).toHaveLength(2);
  });

  it("sem região no pedido, a falha não é repetida", async () => {
    montar("BR", sessao(BRASIL));
    conectar = () => resposta(500);
    expect(await reconectar()).toMatchObject({ ok: false, status: 502 });
    expect(corpos("/instance/connect")).toHaveLength(1);
  });

  it.each([401, 403, 404, 429])("%i com região não é da região: não repete", async (status) => {
    montar("US", sessao(FLORIDA));
    conectar = () => resposta(status);
    expect(await reconectar()).toMatchObject({ ok: false, status: 502 });
    expect(corpos("/instance/connect")).toHaveLength(1);
  });

  it("caiu a resposta, mas o servidor tinha aceitado: usa o QR do fluxo, sem pedir outro", async () => {
    montar("US", sessao(FLORIDA));
    estados = ["disconnected", "disconnected", "connecting"];
    doFluxo = { qrcode: QR };
    conectar = () => { throw new Error("timeout"); };
    expect(await reconectar()).toMatchObject({ estado: "aguardando", qr: QR });
    expect(corpos("/instance/connect")).toHaveLength(1);
  });

  it.each([
    ["conectou", "connected", { estado: "aguardando", qr: null }],
    ["não se deixa ler", "caiu", { ok: false, status: 502 }],
  ])("depois da falha com região, a instância %s: não repete", async (_nome, estado, esperado) => {
    montar("US", sessao(FLORIDA));
    estados = ["disconnected", "disconnected", estado];
    conectar = () => resposta(500);
    expect(await reconectar()).toMatchObject(esperado);
    expect(corpos("/instance/connect")).toHaveLength(1);
  });

  it("região recusada e depois 409: o segundo pedido de código vai sem ela", async () => {
    montar("US", sessao(FLORIDA));
    estados = ["connecting"];
    let semRegiao = 0;
    conectar = (c) => {
      if (temRegiao(c)) return resposta(400);
      return ++semRegiao === 1
        ? resposta(409)
        : resposta(200, { instance: { status: "connecting", paircode: "ABCD-1234" } });
    };
    expect(await reconectar(FLORIDA)).toMatchObject({ codigo: "ABCD-1234" });
    expect(corpos("/instance/connect").map(temRegiao)).toEqual([true, false, false]);
  });

  it("servidor mudo no connect: tudo termina antes dos 30 s do navegador", async () => {
    montar("US", sessao(FLORIDA));
    const prazos: number[] = [];
    let agora = 1_000_000;
    const relogio = vi.spyOn(Date, "now").mockImplementation(() => agora);
    // Cada chamada gasta o prazo inteiro que recebeu.
    const prazo = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      prazos.push(ms);
      return new AbortController().signal;
    });
    conectar = () => {
      agora += prazos.at(-1)!;
      throw new Error("timeout");
    };
    try {
      expect(await reconectar()).toMatchObject({ ok: false, status: 502 });
    } finally {
      relogio.mockRestore();
      prazo.mockRestore();
    }
    expect(corpos("/instance/connect").map(temRegiao)).toEqual([true, false]);
    expect(agora - 1_000_000).toBeLessThanOrEqual(PRAZO_DO_FLUXO_COM_REGIAO_MS);
    expect(PRAZO_DO_FLUXO_COM_REGIAO_MS).toBeLessThan(30_000);
  });

  it("número digitado sem DDI: vale o número gravado da conexão", async () => {
    montar("BR", sessao(FLORIDA));
    await reconectar("4075550123");
    expect(corpos("/instance/connect")[0]).toMatchObject({ proxy_managed_country: "us", proxy_managed_state: "fl" });
  });

  it("número gravado curto e sem o +: ainda é internacional completo", async () => {
    montar("BR", { ...sessao("6581234567"), phone_number: "6581234567" });
    await reconectar();
    expect(corpos("/instance/connect")[0]).toMatchObject({ proxy_managed_country: "sg" });
  });

  it("código com um QR em andamento (409): a região vai de novo depois de encerrar o fluxo", async () => {
    montar("US", sessao(FLORIDA));
    estados = ["connecting"];
    let vezes = 0;
    conectar = () =>
      ++vezes === 1 ? resposta(409) : resposta(200, { instance: { status: "connecting", paircode: "ABCD-1234" } });
    expect(await reconectar(FLORIDA)).toMatchObject({ codigo: "ABCD-1234" });
    expect(corpos("/instance/connect").map(temRegiao)).toEqual([true, true]);
  });

  it("já conectada: nem lê a configuração nem pede conexão", async () => {
    montar("US", sessao(FLORIDA));
    estados = ["connected"];
    expect(await reconectar()).toMatchObject({ estado: "conectado" });
    expect(chamadas.map((c) => c.url)).toEqual(["/instance/status"]);
  });

  it.each([
    ["com região a mudar", FLORIDA],
    ["sem região a mudar", BRASIL],
  ])("%s, conectou no meio tempo: conclui sem pedir conexão", async (_nome, telefone) => {
    montar("BR", sessao(telefone));
    estados = ["disconnected", "connected"];
    expect(await reconectar()).toMatchObject({ estado: "conectado" });
    expect(corpos("/instance/connect")).toHaveLength(0);
  });

  it.each([
    ["com região a mudar", FLORIDA],
    ["sem região a mudar", BRASIL],
  ])("%s, a releitura do estado falhou: 502 sem pedir conexão", async (_nome, telefone) => {
    montar("BR", sessao(telefone));
    estados = ["disconnected", "caiu"];
    expect(await reconectar()).toMatchObject({ ok: false, status: 502 });
    expect(corpos("/instance/connect")).toHaveLength(0);
  });
});

describe("gerar outro QR ou código num pareamento", () => {
  it("empresa nos EUA e instância no Brasil: a região vai no connect", async () => {
    montar("US", sessao(null));
    expect(await renovar()).toMatchObject({ estado: "aguardando", qr: QR });
    expect(corpos("/instance/connect")[0]).toMatchObject({ proxy_managed_country: "us" });
  });

  it.each(["BR", null])("ficou nos EUA pela tentativa anterior, e agora sem número: volta ao país da empresa (%s)", async (pais) => {
    montar(pais, sessao(null));
    proxy = () => resposta(200, { mode: "internal", proxy_managed_country: "us" });
    await renovar();
    expect(corpos("/instance/connect")[0]).toMatchObject({ proxy_managed_country: "br", proxy_managed_city: "campinas" });
  });

  it("número de Minas sem DDI: fica no Brasil, nunca Holanda", async () => {
    montar("BR", sessao(null));
    await renovar("31988887777");
    expect(corpos("/instance/connect")).toEqual([{ phone: "31988887777" }]);
  });

  it("o estado não se deixa ler: pede o QR como sempre, só que sem região", async () => {
    montar("US", sessao(null));
    estados = ["caiu"];
    expect(await renovar()).toMatchObject({ estado: "aguardando", qr: QR });
    expect(corpos("/instance/connect")).toEqual([{}]);
  });

  it("o número conectou no meio tempo: não pede conexão, e nada é apagado", async () => {
    montar("US", sessao(null));
    estados = ["connected"];
    expect(await renovar()).toMatchObject({ estado: "aguardando", qr: null });
    expect(corpos("/instance/connect")).toHaveLength(0);
    expect(chamadas.some((c) => c.metodo === "DELETE")).toBe(false);
  });
});
