import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PushPayload } from "./push_payload";

// `state.vapidPronto` é mutável de propósito: os testes de grupo abaixo
// precisam de VAPID "pronto" (senão o handler nem chega na ramificação), e o
// teste original precisa dele "ausente" — um só `vi.mock` por módulo por
// arquivo, então a alternância é por flag, não por uma segunda chamada.
const state = { vapidPronto: false };
vi.mock("@/lib/notifications/vapid", () => ({
  vapidPronto: () => state.vapidPronto,
}));

const enviarPushDaOrgMock = vi.fn(
  async (_organizationId: string, _payload: PushPayload, _quem?: Record<string, unknown>) => ({ sent: 1, gone: 0 }),
);
const enviarPushAoUsuarioMock = vi.fn(
  async (_organizationId: string, _userId: string | null, _payload: PushPayload, _categoria?: string) => ({
    sent: 0,
    gone: 0,
  }),
);
const enviarPushAQuemVeAConversaMock = vi.fn(
  async (
    _organizationId: string,
    _conversationId: string,
    _payload: PushPayload,
    _soUsuarios?: ReadonlyArray<string>,
    _admin?: unknown,
    _categoria?: string,
  ) => ({ sent: 1, gone: 0 }),
);
// A decisão de destinatários tem suíte própria (`destinatarios-da-mensagem.test.ts`);
// aqui só interessa que o handler OBEDEÇA ao que ela decidir.
const carregarDestinatariosMock = vi.fn(
  async (
    ..._args: unknown[]
  ): Promise<{ tipo: "todos" } | { tipo: "restrito"; userIds: string[] } | { tipo: "ninguem" } | null> => ({
    tipo: "todos",
  }),
);
vi.mock("./destinatarios-da-mensagem", () => ({
  carregarDestinatariosDaMensagem: (...args: unknown[]) => carregarDestinatariosMock(...args),
}));
// A marca da organização (#5886): o handler pergunta a `marcaDaSaida` e o que
// entra no título depende da CAMADA que venceu o nome. O padrão aqui é a
// instalação — as duas organizações diriam o mesmo, então nada de prefixo — e
// cada teste que precisa de marca própria troca a origem.
const marcaState = { nome: "Marca", origem: "instalacao" };
vi.mock("@/lib/branding/saida", () => ({
  marcaDaSaida: async () => ({ nome: marcaState.nome, origens: { nome: marcaState.origem, cor: marcaState.origem } }),
}));
vi.mock("./web_push", () => ({
  // Referências indiretas de propósito: o factory do `vi.mock` é hoisted
  // acima das declarações `const` deste arquivo, então gravar o mock
  // diretamente como valor (`enviarPushDaOrg: enviarPushDaOrgMock`) estoura
  // "Cannot access before initialization". Fechos lazy (chamados só quando o
  // handler de fato invoca) resolvem — mesmo padrão de
  // `tests/unit/media-persist-worker.test.ts`.
  // A categoria (último argumento) é repassada: o mapa evento → categoria é
  // medido no bloco "a categoria de cada evento".
  enviarPushDaOrg: (organizationId: string, payload: PushPayload, quem?: Record<string, unknown>) =>
    enviarPushDaOrgMock(organizationId, payload, quem),
  enviarPushAoUsuario: (organizationId: string, userId: string | null, payload: PushPayload, categoria?: string) =>
    enviarPushAoUsuarioMock(organizationId, userId, payload, categoria),
  enviarPushAQuemVeAConversa: (
    organizationId: string,
    conversationId: string,
    payload: PushPayload,
    soUsuarios?: ReadonlyArray<string>,
    admin?: unknown,
    categoria?: string,
  ) => enviarPushAQuemVeAConversaMock(organizationId, conversationId, payload, soUsuarios, admin, categoria),
}));

// A rota 1:1 (`handleInbound`) usa o admin client para buscar nome/avatar em
// `contacts`. A rota de grupo NUNCA deveria — é exatamente o que os testes
// abaixo travam. O client em si a rota de grupo pede (a régua do canal
// desativado, #2329, lê `channel_sessions`), então a trava é `from("contacts")`,
// não `createAdminClient`.
const fromMock = vi.fn();
/**
 * Leitura sem linha, para qualquer tabela. O handler lê `organizations` (o
 * idioma e o fuso dos títulos) antes de montar o push: sem locale, o título
 * sai no padrão (pt-BR). Cada teste que precisa de uma linha troca isto.
 */
function semLinha() {
  const q: Record<string, unknown> = {};
  Object.assign(q, {
    select: () => q,
    eq: () => q,
    maybeSingle: async () => ({ data: null, error: null }),
  });
  return q;
}
const createAdminClientMock = vi.fn(() => ({ from: fromMock }) as unknown);
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => createAdminClientMock(),
}));

import { webPushInboundHandler } from "./push.handler";
import { corpoDoAvisoDeEtapa, tituloDoAvisoDeEtapa } from "@/lib/leads/aviso-de-etapa";

function grupoRow(payload: Record<string, unknown> = {}) {
  return {
    id: "e-grupo",
    organization_id: "org1",
    event_type: "message.group_received",
    entity_kind: "message",
    entity_id: "m-grupo",
    payload: { conversation_id: "conv-1", contact_id: "contato-placeholder-grupo", body_preview: "bom dia, grupo", type: "text", ...payload },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
}

describe("webPushInboundHandler", () => {
  beforeEach(() => {
    state.vapidPronto = false;
    marcaState.nome = "Marca";
    marcaState.origem = "instalacao";
    enviarPushDaOrgMock.mockClear();
    enviarPushAoUsuarioMock.mockClear();
    enviarPushAQuemVeAConversaMock.mockClear();
    carregarDestinatariosMock.mockClear();
    createAdminClientMock.mockClear();
    fromMock.mockReset();
    fromMock.mockImplementation(semLinha);
  });

  it("pula quando VAPID não está configurado", async () => {
    const result = await webPushInboundHandler.handle({
      id: "e1",
      organization_id: "org",
      event_type: "message.received",
      entity_kind: "message",
      entity_id: "m1",
      payload: { conversation_id: "c1", body_preview: "oi", type: "text" },
      metadata: {},
      consumed_by: [],
      attempts: 0,
    });
    expect(result.status).toBe("skipped");
    expect(result.detail).toBe("vapid_ausente");
  });

  describe("mensagem recebida (message.received) — só a quem pode ver a conversa", () => {
    beforeEach(() => {
      state.vapidPronto = true;
    });

    function inboundRow(payload: Record<string, unknown> = {}) {
      return {
        id: "e-1a1",
        organization_id: "org1",
        event_type: "message.received",
        entity_kind: "message",
        entity_id: "m-1a1",
        payload: { conversation_id: "conv-de-a", body_preview: "oi", type: "text", ...payload },
        metadata: {},
        consumed_by: [],
        attempts: 0,
      };
    }

    it("envia pelas inscrições que veem a conversa, nunca pela organização inteira", async () => {
      const result = await webPushInboundHandler.handle(inboundRow());

      expect(result.status).toBe("ok");
      expect(enviarPushDaOrgMock).not.toHaveBeenCalled();
      expect(enviarPushAQuemVeAConversaMock).toHaveBeenCalledTimes(1);
      const [orgId, conversationId] = enviarPushAQuemVeAConversaMock.mock.calls[0]!;
      expect(orgId).toBe("org1");
      expect(conversationId).toBe("conv-de-a");
    });

    it("sem conversation_id não envia a ninguém", async () => {
      const result = await webPushInboundHandler.handle(inboundRow({ conversation_id: undefined }));

      expect(result).toMatchObject({ status: "skipped", detail: "sem_conversa" });
      expect(enviarPushDaOrgMock).not.toHaveBeenCalled();
      expect(enviarPushAQuemVeAConversaMock).not.toHaveBeenCalled();
    });
  });

  describe("ícone do push — só o avatar deste contato desta organização", () => {
    const CONTATO = "c0ffee00-0000-4000-8000-000000000001";
    const assinar = vi.fn(async (caminho: string) => ({ data: { signedUrl: `https://assinada/${caminho}` }, error: null }));

    beforeEach(() => {
      state.vapidPronto = true;
      assinar.mockClear();
    });

    function comContato(avatar: string) {
      fromMock.mockImplementation((tabela: string) => {
        if (tabela !== "contacts") return semLinha();
        const q: Record<string, unknown> = {};
        Object.assign(q, {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({
            data: { display_name: "Joana", avatar_storage_path: avatar, is_anonymized: false, is_personal: false },
            error: null,
          }),
        });
        return q;
      });
      createAdminClientMock.mockImplementation(
        () => ({ from: fromMock, storage: { from: () => ({ createSignedUrl: assinar }) } }) as unknown,
      );
    }

    function linha() {
      return {
        id: "e-icone",
        organization_id: "org1",
        event_type: "message.received",
        entity_kind: "message",
        entity_id: "m-icone",
        payload: { conversation_id: "conv-1", contact_id: CONTATO, body_preview: "oi", type: "text" },
        metadata: {},
        consumed_by: [],
        attempts: 0,
      };
    }

    afterEach(() => {
      createAdminClientMock.mockImplementation(() => ({ from: fromMock }) as unknown);
    });

    it("CONTROLE — o caminho do cron deste contato vira ícone assinado", async () => {
      comContato(`org1/avatars/${CONTATO}.jpg`);
      await webPushInboundHandler.handle(linha());
      expect(assinar).toHaveBeenCalledWith(`org1/avatars/${CONTATO}.jpg`, 300);
      const payload = enviarPushAQuemVeAConversaMock.mock.calls.at(-1)![2];
      expect(payload.icon).toBe(`https://assinada/org1/avatars/${CONTATO}.jpg`);
    });

    it("caminho de OUTRA organização gravado no contato não é assinado nem vira ícone", async () => {
      comContato(`org-vizinha/avatars/${CONTATO}.jpg`);
      const result = await webPushInboundHandler.handle(linha());
      expect(result.status).toBe("ok");
      expect(assinar).not.toHaveBeenCalled();
      const payload = enviarPushAQuemVeAConversaMock.mock.calls.at(-1)![2];
      expect(payload.icon ?? null).toBeNull();
    });
  });

  describe("a empresa do chamado no título (#5886)", () => {
    beforeEach(() => {
      state.vapidPronto = true;
      // O contato da conversa: é o que o handler lê para montar o "quem".
      fromMock.mockImplementation(() => {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: { display_name: "Maria" }, error: null }),
        };
        return q;
      });
    });

    function inboundRow(payload: Record<string, unknown> = {}) {
      return {
        id: "e-marca",
        organization_id: "org1",
        event_type: "message.received",
        entity_kind: "message",
        entity_id: "m-marca",
        payload: { conversation_id: "conv-marca", contact_id: "ct-marca", body_preview: "oi", type: "text", ...payload },
        metadata: {},
        consumed_by: [],
        attempts: 0,
      };
    }

    /**
     * O QUE O DEFEITO DEIXAVA PASSAR: o handler lia a marca e a descartava
     * (`void input.brand`), então os dois pushs de quem atende duas empresas
     * eram o mesmo texto. Agora o título diz de qual organização veio.
     */
    it("marca DA ORGANIZAÇÃO entra no título, antes do contato", async () => {
      marcaState.nome = "Clínica A";
      marcaState.origem = "organizacao";
      await webPushInboundHandler.handle(inboundRow());
      const payload = enviarPushAQuemVeAConversaMock.mock.calls[0]![2];
      expect(payload.title).toBe("Clínica A · Maria");
    });

    it("sem nome do contato, o título ainda diz a empresa", async () => {
      marcaState.nome = "Clínica A";
      marcaState.origem = "organizacao";
      fromMock.mockImplementation(semLinha);
      await webPushInboundHandler.handle(inboundRow({ contact_id: undefined }));
      expect(enviarPushAQuemVeAConversaMock.mock.calls[0]![2].title).toBe("Clínica A · Nova mensagem");
    });

    it("marca que veio da instalação não vira prefixo — nenhuma organização a reivindica", async () => {
      marcaState.nome = "Marca da instalação";
      marcaState.origem = "instalacao";
      await webPushInboundHandler.handle(inboundRow());
      const payload = enviarPushAQuemVeAConversaMock.mock.calls[0]![2];
      expect(payload.title).toBe("Maria");
      expect(payload.title).not.toContain("·");
    });
  });

  describe("grupo (message.group_received) — nunca a cópia do 1:1", () => {
    beforeEach(() => {
      state.vapidPronto = true;
    });

    it("título é a cópia de grupo, href aponta pra conversa, envia só a quem vê a conversa", async () => {
      const result = await webPushInboundHandler.handle(grupoRow());

      expect(result.status).toBe("ok");
      expect(enviarPushDaOrgMock).not.toHaveBeenCalled();
      expect(enviarPushAQuemVeAConversaMock).toHaveBeenCalledTimes(1);
      const [orgId, conversationId, payload, soUsuarios] = enviarPushAQuemVeAConversaMock.mock.calls[0]!;
      expect(orgId).toBe("org1");
      expect(conversationId).toBe("conv-1");
      // Grupo não tem regra própria de destinatário: o recorte é só a visibilidade.
      expect(soUsuarios).toBeUndefined();
      expect(payload).toMatchObject({
        title: "Nova mensagem no grupo",
        href: "/app/inbox?id=conv-1",
      });
      // Nunca o desfecho do 1:1 ("Nova mensagem" quando não há nome de contato).
      expect(payload.title).not.toBe("Nova mensagem");
      expect(enviarPushAoUsuarioMock).not.toHaveBeenCalled();
    });

    it("não busca nome/avatar do contato — `contacts` nunca é lido", async () => {
      await webPushInboundHandler.handle(grupoRow());
      expect(fromMock).not.toHaveBeenCalledWith("contacts");
    });

    it("sem conversation_id não envia a ninguém (mesma régua do 1:1)", async () => {
      const result = await webPushInboundHandler.handle(grupoRow({ conversation_id: undefined }));
      expect(result).toMatchObject({ status: "skipped", detail: "sem_conversa" });
      expect(enviarPushDaOrgMock).not.toHaveBeenCalled();
      expect(enviarPushAQuemVeAConversaMock).not.toHaveBeenCalled();
    });
  });
  describe("mensagem recebida (message.received) — responsável + admins, ou todos", () => {
    // Sem `contact_id` o handler não busca nome/avatar: o foco aqui é o destino.
    function inboundRow(payload: Record<string, unknown> = {}) {
      return {
        id: "e-in",
        organization_id: "org1",
        event_type: "message.received",
        entity_kind: "message",
        entity_id: "m-in",
        payload: { conversation_id: "conv-1", body_preview: "oi", type: "text", ...payload },
        metadata: {},
        consumed_by: [],
        attempts: 0,
      };
    }

    beforeEach(() => {
      state.vapidPronto = true;
    });

    it("conversa sem responsável → todos os que podem ver a conversa", async () => {
      carregarDestinatariosMock.mockResolvedValueOnce({ tipo: "todos" });
      const result = await webPushInboundHandler.handle(inboundRow());
      expect(result.status).toBe("ok");
      expect(enviarPushDaOrgMock).not.toHaveBeenCalled();
      expect(enviarPushAQuemVeAConversaMock).toHaveBeenCalledTimes(1);
      expect(enviarPushAQuemVeAConversaMock.mock.calls[0]![3]).toBeUndefined();
    });

    it("conversa com responsável → push SÓ para a lista decidida (responsável + admins)", async () => {
      carregarDestinatariosMock.mockResolvedValueOnce({ tipo: "restrito", userIds: ["u-ana", "u-admin"] });
      const result = await webPushInboundHandler.handle(inboundRow());
      expect(result.status).toBe("ok");
      expect(enviarPushDaOrgMock).not.toHaveBeenCalled();
      expect(enviarPushAQuemVeAConversaMock).toHaveBeenCalledTimes(1);
      const [orgId, conversationId, payload, userIds] = enviarPushAQuemVeAConversaMock.mock.calls[0]!;
      expect(orgId).toBe("org1");
      expect(conversationId).toBe("conv-1");
      expect(userIds).toEqual(["u-ana", "u-admin"]);
      expect(payload).toMatchObject({ body: "oi" });
      // A decisão é pedida para a conversa e a org DO EVENTO.
      expect(carregarDestinatariosMock.mock.calls[0]!.slice(1)).toEqual(["org1", "conv-1", null]);
    });

    it("falha ao decidir → cai para todos os que podem ver (aviso a mais incomoda; a menos perde cliente)", async () => {
      carregarDestinatariosMock.mockRejectedValueOnce(new Error("banco fora"));
      const result = await webPushInboundHandler.handle(inboundRow());
      expect(result.status).toBe("ok");
      expect(enviarPushDaOrgMock).not.toHaveBeenCalled();
      expect(enviarPushAQuemVeAConversaMock.mock.calls[0]![3]).toBeUndefined();
    });

    it("conversa não encontrada (null) → todos os que podem ver; evento sem conversa → ninguém", async () => {
      carregarDestinatariosMock.mockResolvedValueOnce(null);
      await webPushInboundHandler.handle(inboundRow());
      await webPushInboundHandler.handle(inboundRow({ conversation_id: undefined }));
      expect(enviarPushDaOrgMock).not.toHaveBeenCalled();
      expect(enviarPushAQuemVeAConversaMock).toHaveBeenCalledTimes(1);
      // Sem conversa nem há o que perguntar.
      expect(carregarDestinatariosMock).toHaveBeenCalledTimes(1);
    });

    it("a IA conduz ('ninguem') → nenhum push, sem ler o contato", async () => {
      carregarDestinatariosMock.mockResolvedValueOnce({ tipo: "ninguem" });
      const result = await webPushInboundHandler.handle(inboundRow({ contact_id: "ct-1" }));
      expect(result).toMatchObject({ status: "skipped", detail: "ia_conduz" });
      expect(enviarPushAQuemVeAConversaMock).not.toHaveBeenCalled();
      expect(fromMock).not.toHaveBeenCalledWith("contacts");
    });

    it("grupo NÃO passa pela regra de responsável — só pela de visibilidade", async () => {
      await webPushInboundHandler.handle(grupoRow());
      expect(carregarDestinatariosMock).not.toHaveBeenCalled();
      expect(enviarPushDaOrgMock).not.toHaveBeenCalled();
      expect(enviarPushAQuemVeAConversaMock.mock.calls[0]![3]).toBeUndefined();
    });
  });

  // A régua de quem vê é `fn_push_inscricoes_que_veem_a_conversa` (invariante
  // `push-so-a-quem-ve-a-conversa`: em 'own', o agent não vê a conversa sem dono).
  // Aqui o mock responde por ela: só QUEM_VE tem inscrição que vê a conversa.
  describe("menção (user.mentioned) — só se o mencionado pode ver a conversa", () => {
    const QUEM_VE = "user-que-ve";
    beforeEach(() => {
      state.vapidPronto = true;
      enviarPushAQuemVeAConversaMock.mockImplementation(async (_org, _conv, _payload, soUsuarios) => ({
        sent: (soUsuarios ?? []).filter((u) => u === QUEM_VE).length,
        gone: 0,
      }));
    });
    afterEach(() => {
      enviarPushAQuemVeAConversaMock.mockImplementation(async () => ({ sent: 1, gone: 0 }));
    });

    function mencaoRow(payload: Record<string, unknown> = {}) {
      return {
        id: "e-mencao",
        organization_id: "org1",
        event_type: "user.mentioned",
        entity_kind: "conversation_note",
        entity_id: "conv-1",
        payload: { conversation_id: "conv-1", from_user_id: "autor", body_preview: "dados do cliente", ...payload },
        metadata: {},
        consumed_by: [],
        attempts: 0,
      };
    }

    it("mencionado que NÃO vê a conversa: nenhum aviso, nem sem prévia", async () => {
      const result = await webPushInboundHandler.handle(mencaoRow({ to_user_id: "user-que-nao-ve" }));
      expect(result.detail).toBe("sent:0");
      expect(enviarPushAoUsuarioMock).not.toHaveBeenCalled();
      expect(enviarPushDaOrgMock).not.toHaveBeenCalled();
      const [org, conv, , soUsuarios] = enviarPushAQuemVeAConversaMock.mock.calls[0]!;
      expect([org, conv, soUsuarios]).toEqual(["org1", "conv-1", ["user-que-nao-ve"]]);
    });

    it("mencionado que vê a conversa: recebe o aviso com a prévia", async () => {
      const result = await webPushInboundHandler.handle(mencaoRow({ to_user_id: QUEM_VE }));
      expect(result.detail).toBe("sent:1");
      const payload = enviarPushAQuemVeAConversaMock.mock.calls[0]![2];
      expect(payload.title).toBe("Você foi mencionado");
      expect(payload.body).toBe("dados do cliente");
    });

    it("sem conversa não há como conferir: ninguém recebe", async () => {
      const result = await webPushInboundHandler.handle(mencaoRow({ to_user_id: QUEM_VE, conversation_id: undefined }));
      expect(result.status).toBe("skipped");
      expect(enviarPushAoUsuarioMock).not.toHaveBeenCalled();
      expect(enviarPushAQuemVeAConversaMock).not.toHaveBeenCalled();
    });
  });

  describe("o que cada produtor declara para a tela bloqueada", () => {
    beforeEach(() => {
      state.vapidPronto = true;
    });

    function inbound(payload: Record<string, unknown>) {
      return {
        id: "e-tb",
        organization_id: "org1",
        event_type: "message.received",
        entity_kind: "message",
        entity_id: "m-tb",
        payload: { conversation_id: "conv-1", ...payload },
        metadata: {},
        consumed_by: [],
        attempts: 0,
      };
    }

    it("áudio diz 'Áudio' (nunca 'Mídia') no corpo e no corpo sem prévia", async () => {
      await webPushInboundHandler.handle(inbound({ type: "audio", body_preview: "legenda" }));
      expect(enviarPushAQuemVeAConversaMock.mock.calls[0]![2]).toMatchObject({ body: "Áudio", corpoSemPrevia: "Áudio" });
    });

    it("texto: a prévia no corpo e 'Nova mensagem' sem prévia", async () => {
      await webPushInboundHandler.handle(inbound({ type: "text", body_preview: "oi, tudo bem?" }));
      expect(enviarPushAQuemVeAConversaMock.mock.calls[0]![2]).toMatchObject({
        body: "oi, tudo bem?",
        corpoSemPrevia: "Nova mensagem",
      });
    });

    it("grupo: título fixo e o mesmo corpo sem prévia", async () => {
      await webPushInboundHandler.handle(grupoRow({ type: "image" }));
      expect(enviarPushAQuemVeAConversaMock.mock.calls[0]![2]).toMatchObject({
        title: "Nova mensagem no grupo",
        body: "Imagem",
        corpoSemPrevia: "Imagem",
      });
    });

    it("menção: o texto da nota é conteúdo, então não declara corpo sem prévia", async () => {
      await webPushInboundHandler.handle({
        ...inbound({ to_user_id: "u-1", body_preview: "nota" }),
        event_type: "user.mentioned",
      });
      expect(enviarPushAQuemVeAConversaMock.mock.calls[0]![2]).not.toHaveProperty("corpoSemPrevia");
    });

    it.each(["lead.assigned", "lead.won", "lead.lost"])("%s: o título do negócio é quem, e pode aparecer", async (tipo) => {
      fromMock.mockImplementation(() => {
        const q = {
          select: () => q,
          eq: () => q,
          // `assumiuAoMoverAgora`: quem assumiu ao mover não recebe o aviso; aqui ninguém assumiu.
          gte: () => q,
          limit: async () => ({ data: [], error: null }),
          maybeSingle: async () => ({ data: { title: "Pedido da Ana", owner_user_id: "u-dono", pipeline_id: "p1" }, error: null }),
        };
        return q;
      });
      await webPushInboundHandler.handle({ ...inbound({ lead_id: "l1", to_user_id: "u-dono" }), event_type: tipo });
      expect(enviarPushAoUsuarioMock.mock.calls[0]![2]).toMatchObject({
        body: "Pedido da Ana",
        corpoSemPrevia: "Pedido da Ana",
      });
      fromMock.mockReset();
    });
  });
  describe("a categoria de cada evento — quem desligou a categoria não recebe", () => {
    beforeEach(() => {
      state.vapidPronto = true;
    });

    function evento(event_type: string, payload: Record<string, unknown>) {
      return {
        id: "e-cat",
        organization_id: "org1",
        event_type,
        entity_kind: "x",
        entity_id: null,
        payload,
        metadata: {},
        consumed_by: [],
        attempts: 0,
      };
    }

    /** Uma linha por tabela; o resto do encadeamento devolve a própria consulta. */
    function comLinhas(linhas: Record<string, Record<string, unknown> | null>) {
      fromMock.mockImplementation((tabela: string) => {
        const q = {
          select: () => q,
          eq: () => q,
          gte: () => q,
          limit: async () => ({ data: [], error: null }),
          maybeSingle: async () => ({ data: linhas[tabela] ?? null, error: null }),
        };
        return q;
      });
    }

    it("message.received repassa a categoria message", async () => {
      await webPushInboundHandler.handle(evento("message.received", { conversation_id: "c1", body_preview: "oi", type: "text" }));
      expect(enviarPushAQuemVeAConversaMock.mock.calls[0]![5]).toBe("message");
    });

    it("message.group_received repassa a categoria message", async () => {
      await webPushInboundHandler.handle(grupoRow());
      expect(enviarPushAQuemVeAConversaMock.mock.calls[0]![5]).toBe("message");
    });

    it("user.mentioned repassa a categoria mention", async () => {
      await webPushInboundHandler.handle(
        evento("user.mentioned", { to_user_id: "u-1", conversation_id: "c1", body_preview: "nota" }),
      );
      expect(enviarPushAQuemVeAConversaMock.mock.calls[0]![5]).toBe("mention");
    });

    it.each([
      ["lead.assigned", "lead_assigned"],
      ["lead.won", "lead_won"],
      ["lead.lost", "lead_lost"],
    ])("%s repassa a categoria %s", async (tipo, categoria) => {
      comLinhas({ crm_leads: { title: "Pedido", owner_user_id: "u-dono", pipeline_id: "p1" } });
      await webPushInboundHandler.handle(evento(tipo, { lead_id: "l1", to_user_id: "u-dono" }));
      expect(enviarPushAoUsuarioMock.mock.calls[0]![3]).toBe(categoria);
    });

    it("crm_task.due repassa a categoria task_due a cada destinatário", async () => {
      const prazo = "2026-12-11T12:00:00.000Z";
      comLinhas({
        crm_tasks: {
          id: "t1",
          title: "Ligar",
          status: "pending",
          due_date: prazo,
          lead_id: null,
          created_by: "u-1",
          assigned_to: "u-2",
        },
      });
      await webPushInboundHandler.handle(evento("crm_task.due", { task_id: "t1", due_date: prazo }));
      expect(enviarPushAoUsuarioMock.mock.calls.map((c) => c[3])).toEqual(["task_due", "task_due"]);
    });

    it("central.aviso_criado não repassa categoria: sai sempre", async () => {
      comLinhas({
        // A mesma forma do aviso de etapa de `tests/unit/push-dos-avisos.test.ts`.
        agent_inbox_items: {
          id: "i1",
          kind: "other",
          ref_kind: "lead",
          ref_id: "l1",
          title: tituloDoAvisoDeEtapa("Pedido confirmado", "es"),
          body: corpoDoAvisoDeEtapa("es"),
        },
        organizations: { locale: "es" },
        crm_leads: { title: "Pedido", pipeline_id: "p1" },
      });
      const r = await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i1" }));
      expect(r.status).toBe("ok");
      expect(enviarPushDaOrgMock).toHaveBeenCalledTimes(1);
      expect(enviarPushDaOrgMock.mock.calls[0]![2]).not.toHaveProperty("categoria");
    });

    it("automacao.aviso não repassa categoria: sai sempre", async () => {
      await webPushInboundHandler.handle(evento("automacao.aviso", { to_user_id: "u-1", body: "oi" }));
      expect(enviarPushAoUsuarioMock).toHaveBeenCalledTimes(1);
      expect(enviarPushAoUsuarioMock.mock.calls[0]![3]).toBeUndefined();
    });
  });
});
