import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as Sessao from "@/lib/channels/meta/session";

/**
 * MODELO DE MENSAGEM: CRIAR, EDITAR E APAGAR PELO CRM TAMBÉM NO CANAL OFICIAL
 * DIRETO (#3635, fatia 1).
 *
 * ─── O que estava quebrado ───────────────────────────────────────────────────
 *
 * Quem usa o canal oficial DIRETO saía do CRM, criava o modelo no Gerenciador do
 * WhatsApp, esperava a aprovação e voltava para "Sincronizar". Quem usa o canal
 * de PARCEIRO já criava, editava e apagava pela tela. O modelo pertence à CONTA
 * (WABA), não ao tipo de conexão.
 *
 * ─── O que este arquivo prova, caso a caso ───────────────────────────────────
 *
 * 1. criar sai para `/{waba_da_sessao}/message_templates` com o token DA SESSÃO
 *    (duble de `fetch`: a URL e o header são asseridos, não o "chamou a
 *    plataforma");
 * 2. editar resolve o id da VARIANTE (nome + idioma) e faz `POST /{id}`;
 * 3. apagar manda o `hsm_id` (uma variante, não todas) e tira do espelho;
 * 4. apagar modelo EM USO pede confirmação (409) e não toca a plataforma;
 * 5. conexão sem `whatsapp_business_management` devolve 403 com o nome do
 *    escopo, em vez de 500/502 "não deu";
 * 6. conexão sem WABA para o número NÃO chama a plataforma — o isolamento entre
 *    contas é isso, e o erro é claro (409);
 * 7. CONTROLE CRÍTICO: o canal de PARCEIRO continua usando o host e o token
 *    dele, com o mesmo cliente (`lib/channels/templates-graph.ts`), sem herdar
 *    nada desta fatia.
 *
 * Medir: `pnpm exec vitest run tests/unit/modelo-oficial-direto-crud.test.ts`
 */
const h = vi.hoisted(() => ({
  role: vi.fn(),
  audit: vi.fn(),
  sync: vi.fn(),
  sessao: vi.fn(),
  wabaDoNumero: vi.fn(),
  creds: vi.fn(),
  credsParceiro: vi.fn(),
  consultas: [] as string[],
  apagados: [] as string[],
  baixados: [] as string[],
  linhasApagadas: [] as string[],
  espelho: [] as Record<string, unknown>[],
  tabelas: {} as Record<string, unknown[]>,
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/channels/meta/template-sync", () => ({ syncTemplates: h.sync }));
vi.mock("@/lib/channels/meta/session", async (original) => ({
  ...(await original<typeof Sessao>()),
  metaSessionForOrg: h.sessao,
  metaWabaDoNumero: h.wabaDoNumero,
}));
vi.mock("@/lib/channels/meta/credentials", () => ({ resolveMetaCreds: h.creds }));
vi.mock("@/lib/channels/graph-parceiro/credentials", () => ({
  resolveGraphPartnerCreds: h.credsParceiro,
  graphPartnerGraphBase: () => "https://cloud.do-parceiro.test/v1",
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      h.consultas.push(tabela);
      // O espelho OBEDECE aos filtros: um duble que devolve toda linha a qualquer
      // `eq` deixava passar o apagar que filtrava pela coluna errada (as linhas do
      // canal oficial têm `channel_session_id` nulo) e o modelo de OUTRA conexão.
      const filtros: ((r: Record<string, unknown>) => boolean)[] = [];
      let apagando = false;
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => (filtros.push((r) => r[c] === v), q),
        is: (c: string, v: unknown) => (filtros.push((r) => (r[c] ?? null) === v), q),
        in: (c: string, vs: unknown[]) => (filtros.push((r) => vs.includes(r[c])), q),
        not: () => q,
        order: () => q,
        limit: () => q,
        delete: () => {
          h.apagados.push(tabela);
          apagando = true;
          return q;
        },
        maybeSingle: async () => ({ data: null, error: null }),
        upsert: async () => ({ error: null }),
        then: (ok: (r: unknown) => unknown) => {
          if (tabela !== "meta_templates") return ok({ data: h.tabelas[tabela] ?? [], error: null });
          const linhas = h.espelho.filter((r) => filtros.every((f) => f(r)));
          if (apagando) h.linhasApagadas.push(...linhas.map((r) => String(r.id)));
          return ok({ data: linhas, error: null });
        },
      };
      return q;
    },
    // O bucket privado: só o cabeçalho de imagem lê daqui (D-251).
    storage: {
      from: (bucket: string) => ({
        download: async (caminho: string) => {
          h.baixados.push(`${bucket}/${caminho}`);
          return { data: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9])], { type: "image/jpeg" }), error: null };
        },
      }),
    },
  }),
}));

import { GET, POST } from "@/app/api/v1/channels/templates/route";
import { graphPartnerTemplateOps } from "@/lib/channels/graph-parceiro/templates";

const URL_ROTA = "https://crm.test/api/v1/channels/templates";
const post = (body: unknown) => {
  // A rota sempre recebeu corpo (o "Sincronizar" manda `{}`).
  const texto = body === undefined ? undefined : JSON.stringify(body);
  return POST(new NextRequest(URL_ROTA, { method: "POST", body: texto }));
};

const CORPO = [{ type: "BODY", text: "Olá {{1}}", example: { body_text: [["Ana"]] } }];
const ALVO = { name: "boas_vindas", language: "pt_BR" };

const AUTORIZADO = {
  ok: true,
  org: { orgId: "org-da-sessao" },
  user: { id: "u-1", idioma: "pt-BR" },
};

/** A sessão oficial desta organização: número e conta amarrados na MESMA linha. */
const SESSAO = {
  id: "sess-oficial-1",
  organizationId: "org-da-sessao",
  wabaId: "WABA-DA-SESSAO",
  phoneNumberId: "PN-DA-SESSAO",
};

/**
 * As duas linhas do espelho com o MESMO nome e idioma, como o banco as grava: a
 * do canal oficial chaveia pela WABA e deixa a conexão nula
 * (`lib/channels/meta/template-sync.ts`); a do parceiro grava a conexão dele e a
 * conta do provedor no lugar da WABA (`partner/templates`).
 */
const LINHA_OFICIAL = {
  id: "tpl-oficial",
  organization_id: "org-da-sessao",
  channel_session_id: null,
  waba_id: "WABA-DA-SESSAO",
  ...ALVO,
};
const LINHA_DO_PARCEIRO = {
  id: "tpl-parceiro",
  organization_id: "org-da-sessao",
  channel_session_id: "sess-parceiro",
  waba_id: "WABA-DO-PARCEIRO",
  ...ALVO,
};

const fetchOk = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** A chamada que saiu de verdade, como URL + headers + corpo. */
function chamada(n: number) {
  const [url, init] = (fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[n]!;
  return { url: String(url), init, headers: (init?.headers ?? {}) as Record<string, string> };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.consultas = [];
  h.apagados = [];
  h.baixados = [];
  h.linhasApagadas = [];
  h.espelho = [];
  h.tabelas = {};
  h.role.mockResolvedValue(AUTORIZADO);
  h.sessao.mockResolvedValue(SESSAO);
  h.wabaDoNumero.mockResolvedValue("WABA-DA-SESSAO");
  // O duble responde pelo NÚMERO PEDIDO — e é isso que impede o teste de passar
  // por acidente: a rota resolve a credencial uma vez para o sync e o binding
  // resolve DE NOVO para a chamada de gestão. Se a segunda resolução pedir o
  // número do ambiente (o comportamento de antes da fatia), ela recebe o token de
  // OUTRA conta, e a asserção do header pega.
  h.creds.mockImplementation(
    async (_db: unknown, q: { phoneNumberId?: string }) =>
      q?.phoneNumberId === "PN-DA-SESSAO"
        ? {
            phoneNumberId: "PN-DA-SESSAO",
            token: "token-da-sessao",
            graphVersion: "v26.0",
            source: "session",
          }
        : {
            phoneNumberId: q?.phoneNumberId ?? "",
            token: "token-do-ambiente",
            graphVersion: "v26.0",
            source: "env",
          },
  );
  h.sync.mockResolvedValue({ inserted: 0, updated: 0, unchanged: 0, disabled: 0 });
  h.credsParceiro.mockResolvedValue({
    channelSessionId: "sess-parceiro",
    phoneNumberId: "PN-PARCEIRO",
    wabaId: "WABA-DO-PARCEIRO",
    token: "sk_live_do_parceiro",
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("canal oficial direto — criar", () => {
  it("⭐ cria na WABA da SESSÃO, com o token da sessão (não o do ambiente)", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(fetchOk({ id: "tpl-novo", name: "boas_vindas", status: "PENDING" }));

    const res = await post({ acao: "criar", ...ALVO, category: "UTILITY", components: CORPO });

    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const { url, init, headers } = chamada(0);
    // A CONTA sai da sessão oficial, e o caminho é o da coleção de modelos dela.
    expect(url).toContain("graph.facebook.com");
    expect(url).toContain("/WABA-DA-SESSAO/message_templates");
    expect(headers.Authorization).toBe("Bearer token-da-sessao");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toMatchObject({
      name: "boas_vindas",
      language: "pt_BR",
      category: "UTILITY",
      components: CORPO,
    });
    // A credencial foi pedida com o NÚMERO da sessão (não com id de conta), e a
    // ÚLTIMA resolução é a que assina a chamada — a rota resolve antes para o
    // sync, e é a segunda que importa aqui.
    expect(h.creds).toHaveBeenLastCalledWith(expect.anything(), {
      organizationId: "org-da-sessao",
      phoneNumberId: "PN-DA-SESSAO",
    });
    expect(h.wabaDoNumero).toHaveBeenCalledWith("org-da-sessao", "PN-DA-SESSAO");
    // A organização vem da SESSÃO: um corpo mandando outra não muda o dono.
    expect(h.creds.mock.calls.at(-1)![1]).toMatchObject({ organizationId: "org-da-sessao" });
    // E o espelho é atualizado depois da resposta da plataforma.
    expect(h.sync).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org-da-sessao", wabaId: "WABA-DA-SESSAO" }),
    );
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "template.created", actorUserId: "u-1" }),
    );
  });

  it("corpo inválido é 422 e não toca a plataforma nem a conta", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    for (const corpo of [
      { acao: "criar", name: "x", language: "pt_BR" },
      { acao: "criar", ...ALVO, category: "OUTRA", components: CORPO },
      { acao: "inventada", ...ALVO },
    ]) {
      expect((await post(corpo)).status, JSON.stringify(corpo)).toBe(422);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.sync).not.toHaveBeenCalled();
  });

  it("sem `acao` continua sendo SINCROZINAR — o botão antigo não muda", async () => {
    await post({});
    expect(h.sync).toHaveBeenCalledTimes(1);
    // Hiperbold: a sincronização deixa trilha na auditoria (d58a055a56, gerente
    // opera Conexões). Uma linha só, de SINCRONIZAÇÃO — nunca criar/editar/apagar.
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "template.updated", metadata: expect.objectContaining({ origem: "sincronizacao" }) }),
    );
  });
});

describe("canal oficial direto — editar", () => {
  it("⭐ edita a VARIANTE: resolve o id por nome+idioma e faz POST no nó dela", async () => {
    h.espelho = [LINHA_OFICIAL];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        fetchOk({
          data: [
            { id: "777", name: "boas_vindas", language: "pt_BR" },
            { id: "888", name: "boas_vindas", language: "en_US" },
          ],
        }),
      )
      .mockResolvedValueOnce(fetchOk({ success: true, id: "777", name: "boas_vindas" }));

    // O corpo tem variável, então leva a amostra: sem ela a régua da #3635
    // recusa o payload antes de chegar aqui — e o que este caso mede é o
    // caminho de EDIÇÃO (id da variante + POST no nó), não a validação.
    const NOVOS = [{ type: "BODY", text: "Oi {{1}}", example: { body_text: [["Ana"]] } }];
    const res = await post({ acao: "editar", ...ALVO, components: NOVOS });

    expect(res.status).toBe(200);
    expect(h.creds).toHaveBeenLastCalledWith(expect.anything(), {
      organizationId: "org-da-sessao",
      phoneNumberId: "PN-DA-SESSAO",
    });
    const consulta = chamada(0);
    // A busca da variante é escopada pela WABA da sessão e pelo nome.
    expect(consulta.url).toContain("/WABA-DA-SESSAO/message_templates");
    expect(consulta.url).toContain("&name=boas_vindas");
    const edicao = chamada(1);
    // O caminho da edição é SÓ o id (OpenAPI `editar-template`).
    expect(edicao.url).toMatch(/\/777$/);
    expect(edicao.init.method).toBe("POST");
    expect(JSON.parse(String(edicao.init.body))).toEqual({ components: NOVOS });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "template.updated", actorUserId: "u-1" }),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

describe("canal oficial direto — apagar", () => {
  it("⭐ apaga UMA variante (hsm_id) e tira a linha do espelho", async () => {
    h.espelho = [LINHA_OFICIAL, LINHA_DO_PARCEIRO];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(fetchOk({ data: [{ id: "5400801403478858", name: "boas_vindas", language: "pt_BR" }] }))
      .mockResolvedValueOnce(fetchOk({ success: true }));

    const res = await post({ acao: "apagar", ...ALVO, confirmado: true });

    expect(res.status).toBe(200);
    expect(h.creds).toHaveBeenLastCalledWith(expect.anything(), {
      organizationId: "org-da-sessao",
      phoneNumberId: "PN-DA-SESSAO",
    });
    const remocao = chamada(1);
    // Sem `hsm_id` o DELETE levaria TODOS os idiomas daquele nome (#1734).
    expect(remocao.url).toContain("/WABA-DA-SESSAO/message_templates?name=boas_vindas&hsm_id=5400801403478858");
    expect(remocao.init.method).toBe("DELETE");
    expect(h.apagados).toContain("meta_templates");
    // Sai do espelho a linha DA CONTA OFICIAL — e só ela: a do parceiro, com o
    // mesmo nome, é de outra conta e continua existindo lá.
    expect(h.linhasApagadas).toEqual(["tpl-oficial"]);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "template.deleted", actorUserId: "u-1" }),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("apagar modelo EM USO responde 409 com onde ele está, e não apaga", async () => {
    h.espelho = [LINHA_OFICIAL];
    h.tabelas.followup_flow_pointers = [
      { name: "Remarketing", active_version_id: null, draft_graph: { t: "tpl-oficial" } },
    ];
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const res = await post({ acao: "apagar", ...ALVO });

    expect(res.status).toBe(409);
    const j = (await res.json()) as { error: { code: string; details: { usos: string[] } } };
    expect(j.error.code).toBe("template_in_use");
    expect(j.error.details.usos).toEqual(["Follow-up «Remarketing»"]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.apagados).not.toContain("meta_templates");
  });
});

describe("canal oficial direto — só o modelo DESTA conexão", () => {
  // O espelho é da organização inteira, e a aba oficial o lista assim. Um modelo
  // da conexão do PARCEIRO aparece ali — e editar/apagar pela rota oficial mira
  // a WABA oficial pelo NOME: apagar é irreversível na plataforma.
  it("⭐ editar modelo de OUTRA conexão é recusado e não toca a plataforma", async () => {
    h.espelho = [LINHA_DO_PARCEIRO];
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const res = await post({ acao: "editar", ...ALVO, components: CORPO });

    expect(res.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.sync).not.toHaveBeenCalled();
  });

  it("⭐ apagar modelo de OUTRA conexão é recusado, mesmo confirmado", async () => {
    h.espelho = [LINHA_DO_PARCEIRO];
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const res = await post({ acao: "apagar", ...ALVO, confirmado: true });

    expect(res.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.apagados).not.toContain("meta_templates");
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("a lista marca quais modelos são DESTA conexão (os únicos com Editar/Apagar)", async () => {
    h.espelho = [
      { ...LINHA_OFICIAL, status: "APPROVED", components: [], parameter_format: "POSITIONAL" },
      { ...LINHA_DO_PARCEIRO, status: "APPROVED", components: [], parameter_format: "POSITIONAL" },
    ];

    const res = await GET(new NextRequest(URL_ROTA));

    expect(res.status).toBe(200);
    const j = (await res.json()) as { data: { templates: { daConexao: boolean }[] } };
    expect(j.data.templates.map((t) => t.daConexao)).toEqual([true, false]);
  });
});

describe("canal oficial direto — recusas que precisam ser claras", () => {
  it("⭐ sem whatsapp_business_management devolve 403 com o escopo, não 502", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            message: "(#200) The client does not have whatsapp_business_management permission",
            code: 200,
            type: "OAuthException",
          },
        }),
        { status: 403 },
      ),
    );

    const res = await post({ acao: "criar", ...ALVO, components: CORPO });

    expect(res.status).toBe(403);
    const j = (await res.json()) as { error: { code: string; message: string } };
    expect(j.error.message).toContain("whatsapp_business_management");
  });

  it("⭐ recusa da Meta ao criar sai como 422 com o motivo dela, não 502 (o Cloudflare engole o 502)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { message: "(#100) Invalid parameter: header_handle", code: 100, type: "OAuthException" },
        }),
        { status: 400 },
      ),
    );

    const res = await post({ acao: "criar", ...ALVO, components: CORPO });

    expect(res.status).toBe(422);
    const j = (await res.json()) as { error: { code: string; message: string } };
    expect(j.error.message).toContain("Invalid parameter");
  });

  it("⭐ cabeçalho com imagem do nosso storage chega à Meta como handle do upload, não como link", async () => {
    const supabase = String(process.env.NEXT_PUBLIC_SUPABASE_URL).replace(/\/$/, "");
    const link = `${supabase}/storage/v1/object/sign/whatsapp-media/org-da-sessao/templates/5f6010dc-e544-4ee7-bcf6-7f713897e40f.jpg?token=x`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith("/app")) return fetchOk({ id: "APP-1" });
      if (u.includes("/APP-1/uploads")) return fetchOk({ id: "upload:S1" });
      if (u.includes("/upload:S1")) return fetchOk({ h: "4::HANDLE" });
      return fetchOk({ id: "tpl-novo", name: "boas_vindas", status: "PENDING" });
    });
    const componentes = [{ type: "HEADER", format: "IMAGE", example: { header_handle: [link] } }, ...CORPO];

    const res = await post({ acao: "criar", ...ALVO, category: "MARKETING", components: componentes });

    expect(res.status).toBe(200);
    expect(h.baixados).toEqual(["whatsapp-media/org-da-sessao/templates/5f6010dc-e544-4ee7-bcf6-7f713897e40f.jpg"]);
    const criar = fetchSpy.mock.calls.find(([u]) => String(u).includes("/message_templates"))!;
    const enviado = JSON.parse(String(criar[1]!.body)) as { components: { example?: unknown }[] };
    expect(enviado.components[0]!.example).toEqual({ header_handle: ["4::HANDLE"] });
  });

  it("⭐ conexão sem WABA para este número não chama a plataforma (isolamento)", async () => {
    // O número não é desta organização, ou a linha é anterior à 0144: sem conta,
    // não existe coleção de modelos a alcançar — e o erro diz QUAL é o problema.
    h.wabaDoNumero.mockResolvedValue(null);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const res = await post({ acao: "criar", ...ALVO, components: CORPO });

    expect(res.status).toBe(409);
    const j = (await res.json()) as { error: { message: string } };
    expect(j.error.message).toMatch(/WABA|conta/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("conexão oficial sem número gravado é 409 e não toca a plataforma", async () => {
    h.sessao.mockResolvedValue({ ...SESSAO, phoneNumberId: null });
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const r = await post({ acao: "criar", ...ALVO, components: CORPO });

    expect(r.status).toBe(409);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sem canal oficial continua 400 `no_meta_channel` (desfecho de antes)", async () => {
    h.sessao.mockResolvedValue(null);
    const res = await post({ acao: "criar", ...ALVO, components: CORPO });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ error: { message: "no_meta_channel" } });
  });
});

describe("CONTROLE CRÍTICO — o canal de PARCEIRO não mudou", () => {
  it("⭐ o parceiro continua listando no host DELE, com o token DELE", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      fetchOk({ data: [{ name: "pedido_confirmado", language: "pt_BR", status: "APPROVED", components: [] }] }),
    );

    const lista = await graphPartnerTemplateOps.list({
      organizationId: "org-da-sessao",
      sessionRef: "PN-PARCEIRO",
    });

    expect(lista.map((t) => t.name)).toEqual(["pedido_confirmado"]);
    const { url, headers } = chamada(0);
    expect(url).toContain("cloud.do-parceiro.test");
    expect(url).toContain("/WABA-DO-PARCEIRO/message_templates");
    expect(headers.Authorization).toBe("Bearer sk_live_do_parceiro");
    // A credencial do parceiro é resolvida pela sessão DELE, não pela oficial.
    expect(h.credsParceiro).toHaveBeenCalledWith(expect.anything(), {
      organizationId: "org-da-sessao",
      phoneNumberId: "PN-PARCEIRO",
    });
    expect(h.creds).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

/**
 * OS LIMITES E OS EXEMPLOS, CONFERIDOS ANTES DE FALAR COM A PLATAFORMA (#3635, 2).
 *
 * ─── O que estava errado ─────────────────────────────────────────────────────
 *
 * `components` viajava cru até a Meta. Um corpo de 1500 caracteres e uma
 * variável `{{n}}` sem amostra saíam daqui como se estivessem bons, e a recusa
 * voltava horas depois com um erro genérico — sem dizer qual campo estourou nem
 * qual variável ficou sem exemplo. O operador corrigia por tentativa.
 *
 * ─── O que estes casos prendem ───────────────────────────────────────────────
 *
 * 1. reprovado é 422 NOMEANDO o campo (`error.details`), não 502 "não deu";
 * 2. a fronteira é inclusiva: 1024 passa e chega na plataforma, 1025 não;
 * 3. o dublê de `fetch` NÃO é chamado nas recusas — sem chamada nova à Meta;
 * 4. editar é barrado pelo mesmo caminho que criar.
 */
describe("canal oficial direto — limites e exemplos ANTES da plataforma", () => {
  const corpoDe = (n: number, exemplo?: string[][]) => [
    { type: "BODY", text: "a".repeat(n), ...(exemplo ? { example: { body_text: exemplo } } : {}) },
  ];

  it("⭐ corpo de 1500 caracteres é 422 nomeando `corpo`, e a Meta NÃO é chamada", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const res = await post({ acao: "criar", ...ALVO, category: "UTILITY", components: corpoDe(1500) });

    expect(res.status).toBe(422);
    const j = (await res.json()) as {
      error: { code: string; message: string; details: Record<string, unknown> };
    };
    expect(j.error.details).toMatchObject({ campo: "corpo", atual: 1500, limite: 1024 });
    // A mensagem nomeia o campo, em vez de "erro ao criar modelo".
    expect(j.error.message).toContain("corpo");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.sync).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("⭐ variável sem exemplo é 422 apontando o NÚMERO da variável", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const res = await post({
      acao: "criar",
      ...ALVO,
      components: [
        { type: "BODY", text: "Olá {{1}}, seu pedido {{2}} saiu", example: { body_text: [["Ana"]] } },
      ],
    });

    expect(res.status).toBe(422);
    const j = (await res.json()) as {
      error: { message: string; details: Record<string, unknown> };
    };
    expect(j.error.details).toMatchObject({ campo: "exemploDaVariavel", variavel: 2 });
    // O número tem de estar na mensagem: "variável sem exemplo" não diz qual.
    expect(j.error.message).toContain("2");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("fronteira: 1024 passa e chega na Meta; 1025 não sai daqui", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(fetchOk({ id: "tpl-novo", name: "boas_vindas", status: "PENDING" }));

    const ok1024 = await post({ acao: "criar", ...ALVO, components: corpoDe(1024) });
    expect(ok1024.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const nao1025 = await post({ acao: "criar", ...ALVO, components: corpoDe(1025) });
    expect(nao1025.status).toBe(422);
    // A chamada do caso de 1024 continua sendo a ÚNICA: a de 1025 não saiu.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("editar é barrado pelo MESMO caminho — e antes de resolver o id na Meta", async () => {
    h.espelho = [LINHA_OFICIAL];
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const res = await post({
      acao: "editar",
      ...ALVO,
      components: [{ type: "FOOTER", text: "b".repeat(61) }],
    });

    expect(res.status).toBe(422);
    const j = (await res.json()) as { error: { details: Record<string, unknown> } };
    expect(j.error.details).toMatchObject({ campo: "rodape", atual: 61, limite: 60 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("botão com texto acima de 25 é 422 com o índice do botão", async () => {
    const res = await post({
      acao: "criar",
      ...ALVO,
      components: [
        { type: "BODY", text: "Olá" },
        {
          type: "BUTTONS",
          buttons: [
            { type: "QUICK_REPLY", text: "Ok" },
            { type: "QUICK_REPLY", text: "c".repeat(26) },
          ],
        },
      ],
    });

    expect(res.status).toBe(422);
    const j = (await res.json()) as { error: { details: Record<string, unknown> } };
    expect(j.error.details).toMatchObject({ campo: "textoDoBotao", botao: 2, limite: 25 });
  });

  it("o caminho feliz continua 200 — corpo com variável E exemplo passa", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(fetchOk({ id: "tpl-novo", status: "PENDING" }));

    const res = await post({ acao: "criar", ...ALVO, components: CORPO });

    expect(res.status).toBe(200);
    expect(h.sync).toHaveBeenCalledTimes(1);
  });
});


/**
 * A FORMA de `components` é validada no servidor com a régua da importação de
 * JSON do chat (`componentesDoModeloSchema`, `lib/channels/meta/modelo-json.ts`),
 * antes da Meta. O cabeçalho de mídia do formulário das Conexões
 * (`montarComponents`, `format: IMAGE`) continua passando.
 */
describe("canal oficial direto — forma dos componentes ANTES da plataforma", () => {
  it("tipo de componente desconhecido é 422 e a Meta NÃO é chamada", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await post({ acao: "criar", ...ALVO, components: [{ type: "BODY", text: "Olá" }, { type: "CAROUSEL", cards: [] }] });
    expect(res.status).toBe(422);
    const j = (await res.json()) as { error: { code: string; details: Record<string, unknown> } };
    expect(j.error.code).toBe("validation_failed");
    expect(j.error.details).toMatchObject({ campo: "components" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("dois corpos, ou nenhum, é 422", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const dois = await post({ acao: "criar", ...ALVO, components: [{ type: "BODY", text: "a" }, { type: "BODY", text: "b" }] });
    expect(dois.status).toBe(422);
    const nenhum = await post({ acao: "criar", ...ALVO, components: [{ type: "FOOTER", text: "só rodapé" }] });
    expect(nenhum.status).toBe(422);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("três botões de link é 422 (a Meta aceita 2)", async () => {
    const link = (n: number) => ({ type: "URL", text: `Link ${n}`, url: `https://exemplo.com/${n}` });
    const res = await post({
      acao: "criar",
      ...ALVO,
      components: [{ type: "BODY", text: "Olá" }, { type: "BUTTONS", buttons: [link(1), link(2), link(3)] }],
    });
    expect(res.status).toBe(422);
  });

  it("editar passa pela mesma régua", async () => {
    h.espelho = [LINHA_OFICIAL];
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await post({ acao: "editar", ...ALVO, components: [{ type: "BODY", text: "Oi" }, { type: "XYZ" }] });
    expect(res.status).toBe(422);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("o cabeçalho de imagem do formulário das Conexões passa e chega na Meta", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(fetchOk({ id: "tpl-novo", status: "PENDING" }));
    const components = [
      // Handle já da Meta: link de host qualquer agora é recusado (ver o caso do handle acima).
      { type: "HEADER", format: "IMAGE", example: { header_handle: ["4::HANDLE-JA-DA-META"] } },
      ...CORPO,
    ];
    const res = await post({ acao: "criar", ...ALVO, components });
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // O corpo que vai para a Meta é o recebido, sem campo tirado pela validação.
    expect(JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body))).toMatchObject({ components });
  });
});
