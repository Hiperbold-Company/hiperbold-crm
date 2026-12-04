// @vitest-environment node
/**
 * PATCH /api/v1/campaigns/[id] — ligar, trocar e tirar a imagem (1091), e a
 * faixa do intervalo.
 *
 * - o caminho tem de ser da pasta DESTA campanha nesta organização;
 * - o objeto tem de existir no Storage, e o tipo/tamanho gravados são os DELE;
 * - modelo sem cabeçalho de imagem não aceita imagem;
 * - variação só no texto livre e com intervalo >= 60 s, contra o estado final;
 * - imagem só em rascunho;
 * - a imagem que saiu é apagada DEPOIS de salvar.
 */
import { NextRequest } from "next/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const OUTRA_CAMPANHA = "44444444-4444-4444-8444-444444444444";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

type Linha = Record<string, unknown>;
const h = vi.hoisted(() => ({
  tabelas: {} as Record<string, Record<string, unknown>[]>,
  objetos: new Map<string, Uint8Array>(),
  removidos: [] as string[],
  modeloTemCabecalho: true,
  /** Roda entre a leitura da campanha e o `update` (na conferência do objeto): simula o PATCH concorrente. */
  aoConferir: null as null | (() => void),
  /** Tabela cuja leitura devolve erro. */
  erroEm: null as string | null,
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: ORG, role: "manager" } }),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: () => undefined, warn: () => undefined, error: () => undefined } }));
vi.mock("@/lib/campanhas/modelo-da-conexao", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  definicaoDaCampanha: async () => ({
    name: "promo",
    language: "pt_BR",
    status: "APPROVED",
    components: [
      ...(h.modeloTemCabecalho ? [{ type: "HEADER", format: "IMAGE" }] : [{ type: "HEADER", format: "TEXT", text: "Oferta" }]),
      { type: "BODY", text: "Oi" },
    ],
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const de = (tabela: string) => {
      const filtros: Array<(l: Linha) => boolean> = [];
      let patch: Linha | null = null;
      let faixa: [number, number] | null = null;
      const resolver = () => {
        if (h.erroEm === tabela) return { data: null, error: { message: "falhou" } };
        let linhas = (h.tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
        if (faixa) linhas = linhas.slice(faixa[0], faixa[1] + 1);
        if (patch) for (const l of linhas) Object.assign(l, patch);
        return { data: linhas, error: null };
      };
      const b: Record<string, unknown> = new Proxy(
        {},
        {
          get(_a, m) {
            switch (m) {
              case "then":
                return (ok: (v: unknown) => unknown) => Promise.resolve(resolver()).then(ok);
              case "maybeSingle":
                return async () => ({ data: resolver().data?.[0] ?? null, error: null });
              case "update":
                return (p: Linha) => ((patch = p), b);
              case "eq":
                return (c: string, v: unknown) => (filtros.push((l) => l[c] === v), b);
              case "is":
                return (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), b);
              case "in":
                return (c: string, vs: unknown[]) => (filtros.push((l) => vs.includes(l[c])), b);
              case "range":
                return (de: number, ate: number) => ((faixa = [de, ate]), b);
              default:
                return () => b;
            }
          },
        },
      );
      return b;
    };
    return {
      from: de,
      storage: {
        from: () => ({
          list: async (pasta: string, op: { search: string }) => {
            const nome = `${pasta}/${op.search}`;
            const o = h.objetos.get(nome);
            return { data: o ? [{ name: op.search, metadata: { size: o.byteLength } }] : [], error: null };
          },
          download: async (caminho: string) => {
            h.aoConferir?.();
            const o = h.objetos.get(caminho);
            return o ? { data: new Blob([o.slice().buffer as ArrayBuffer]), error: null } : { data: null, error: { message: "not found" } };
          },
          remove: async (caminhos: string[]) => (h.removidos.push(...caminhos), { data: [], error: null }),
        }),
      },
    };
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));

function campanha(parcial: Linha = {}): Linha {
  return {
    id: CAMPANHA,
    organization_id: ORG,
    name: "promo",
    status: "draft",
    channel_session_id: "55555555-5555-4555-8555-555555555555",
    message_body: "Oi",
    base_legal: "consent",
    lia_ref: null,
    audience_filter: {},
    audience_version: 1,
    content_version: 1,
    scheduled_at: null,
    description: null,
    intervalo_segundos: 120,
    janela_inicio_hora: null,
    janela_fim_hora: null,
    teto_diario: null,
    teto_horario: null,
    message_mode: "text",
    provider_template_name: null,
    provider_template_language: null,
    provider_template_variables: {},
    velocidade: "gradual",
    split_messages: false,
    intervalo_variacao_segundos: 0,
    media_storage_path: null,
    media_mime: null,
    media_filename: null,
    media_size_bytes: null,
    ...parcial,
  };
}

async function patch(corpo: Linha) {
  const { PATCH } = await import("@/app/api/v1/campaigns/[id]/route");
  const req = new NextRequest(`http://localhost/api/v1/campaigns/${CAMPANHA}`, {
    method: "PATCH",
    body: JSON.stringify(corpo),
    headers: { "content-type": "application/json" },
  });
  return PATCH(req, { params: Promise.resolve({ id: CAMPANHA }) } as never);
}

const daCampanha = (nome: string) => `${ORG}/campanhas/${CAMPANHA}/${nome}`;
const linha = () => h.tabelas.campaigns![0]!;

// O 1º import da rota é frio e pesado; sob a suíte inteira ele passava dos 15 s
// do 1º caso e o caso seguinte herdava o estado do que expirou. Aquece antes.
beforeAll(async () => {
  await import("@/app/api/v1/campaigns/[id]/route");
}, 120_000);

beforeEach(() => {
  h.tabelas = { campaigns: [campanha()], campaign_channel_sessions: [] };
  h.objetos = new Map([[daCampanha("nova.jpg"), JPEG]]);
  h.removidos = [];
  h.modeloTemCabecalho = true;
  h.aoConferir = null;
  h.erroEm = null;
});

describe("PATCH da campanha × imagem", () => {
  it("⭐ liga a imagem com o tipo e o tamanho do OBJETO, não do corpo", async () => {
    const res = await patch({
      media_storage_path: daCampanha("nova.jpg"),
      media_mime: "image/png",
      media_filename: "foto.jpg",
      media_size_bytes: 999,
    });
    expect(res.status).toBe(200);
    expect(linha()).toMatchObject({
      media_storage_path: daCampanha("nova.jpg"),
      media_mime: "image/jpeg",
      media_size_bytes: JPEG.byteLength,
      media_filename: "foto.jpg",
      content_version: 2,
    });
  });

  it("⭐ caminho de outra campanha ou de outra organização é recusado", async () => {
    for (const caminho of [
      `${ORG}/campanhas/${OUTRA_CAMPANHA}/nova.jpg`,
      `${OUTRA_ORG}/campanhas/${CAMPANHA}/nova.jpg`,
      `${ORG}/conversa/nova.jpg`,
    ]) {
      h.objetos.set(caminho, JPEG);
      const res = await patch({ media_storage_path: caminho, media_filename: "x.jpg" });
      expect(res.status, caminho).toBe(422);
      expect((await res.json()).error.details.motivo).toBe("imagem_fora_da_campanha");
    }
    expect(linha().media_storage_path).toBeNull();
  });

  it("⭐ objeto que não existe no Storage é recusado", async () => {
    const res = await patch({ media_storage_path: daCampanha("sumiu.jpg"), media_filename: "x.jpg" });
    expect(res.status).toBe(422);
    expect((await res.json()).error.details.motivo).toBe("imagem_inexistente");
  });

  it("objeto que não é JPG/PNG pelos bytes é recusado", async () => {
    h.objetos.set(daCampanha("falso.jpg"), new Uint8Array([0x4d, 0x5a, 0, 0]));
    const res = await patch({ media_storage_path: daCampanha("falso.jpg"), media_filename: "x.jpg" });
    expect(res.status).toBe(422);
    expect((await res.json()).error.details.motivo).toBe("imagem_tipo");
  });

  it("⭐ modelo sem cabeçalho de imagem não aceita imagem", async () => {
    h.tabelas.campaigns = [
      campanha({ message_mode: "template", message_body: null, provider_template_name: "promo", provider_template_language: "pt_BR" }),
    ];
    h.modeloTemCabecalho = false;
    const res = await patch({ media_storage_path: daCampanha("nova.jpg"), media_filename: "x.jpg" });
    expect(res.status).toBe(422);
    expect((await res.json()).error.details.motivo).toBe("modelo_sem_cabecalho_de_imagem");
  });

  it("modelo COM cabeçalho de imagem aceita", async () => {
    h.tabelas.campaigns = [
      campanha({ message_mode: "template", message_body: null, provider_template_name: "promo", provider_template_language: "pt_BR" }),
    ];
    const res = await patch({ media_storage_path: daCampanha("nova.jpg"), media_filename: "x.jpg" });
    expect(res.status).toBe(200);
  });

  it("⭐ fora do rascunho a imagem não muda", async () => {
    h.tabelas.campaigns = [campanha({ status: "running" })];
    const res = await patch({ media_storage_path: daCampanha("nova.jpg"), media_filename: "x.jpg" });
    expect(res.status).toBe(409);
    expect(linha().media_storage_path).toBeNull();
  });

  it("⭐ trocar apaga a imagem anterior DEPOIS de salvar; tirar também", async () => {
    h.tabelas.campaigns = [
      campanha({ media_storage_path: daCampanha("velha.jpg"), media_mime: "image/jpeg", media_filename: "v.jpg", media_size_bytes: 10 }),
    ];
    expect((await patch({ media_storage_path: daCampanha("nova.jpg"), media_filename: "n.jpg" })).status).toBe(200);
    expect(h.removidos).toEqual([daCampanha("velha.jpg")]);

    expect(
      (await patch({ media_storage_path: null, media_mime: null, media_filename: null, media_size_bytes: null })).status,
    ).toBe(200);
    expect(h.removidos).toEqual([daCampanha("velha.jpg"), daCampanha("nova.jpg")]);
    expect(linha().media_storage_path).toBeNull();
  });

  it("⭐ corrida: outro PATCH ligou uma imagem entre a leitura e a escrita (atual era nenhuma) → 409, nada apagado", async () => {
    h.objetos.set(daCampanha("do-outro.jpg"), JPEG);
    h.aoConferir = () => {
      Object.assign(linha(), { media_storage_path: daCampanha("do-outro.jpg"), media_mime: "image/jpeg", media_filename: "o.jpg", media_size_bytes: 8 });
    };
    const res = await patch({ media_storage_path: daCampanha("nova.jpg"), media_filename: "n.jpg" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("conflito_de_edicao");
    expect(linha().media_storage_path).toBe(daCampanha("do-outro.jpg"));
    expect(h.removidos).toEqual([]);
  });

  it("⭐ corrida: outro PATCH trocou a imagem entre a leitura e a escrita (atual era a velha) → 409, nada apagado", async () => {
    h.tabelas.campaigns = [
      campanha({ media_storage_path: daCampanha("velha.jpg"), media_mime: "image/jpeg", media_filename: "v.jpg", media_size_bytes: 10 }),
    ];
    h.aoConferir = () => {
      Object.assign(linha(), { media_storage_path: daCampanha("do-outro.jpg") });
    };
    const res = await patch({ media_storage_path: daCampanha("nova.jpg"), media_filename: "n.jpg" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("conflito_de_edicao");
    expect(linha().media_storage_path).toBe(daCampanha("do-outro.jpg"));
    expect(h.removidos).toEqual([]);
  });

  it("dados da imagem sem o caminho são recusados pelo schema", async () => {
    const res = await patch({ media_mime: "image/jpeg" });
    expect(res.status).toBe(422);
  });
});

describe("PATCH da campanha × legenda com imagem (D-251)", () => {
  const comImagem = { media_storage_path: daCampanha("velha.jpg"), media_mime: "image/jpeg", media_filename: "v.jpg", media_size_bytes: 10 };
  const motivo = async (res: Response) => (await res.json()).error.details?.motivo;

  it("⭐ texto de 1025 numa campanha com imagem → 422 legenda_longa", async () => {
    h.tabelas.campaigns = [campanha(comImagem)];
    const res = await patch({ message_body: "a".repeat(1025) });
    expect(res.status).toBe(422);
    const corpo = await res.json();
    expect(corpo.error.code).toBe("campanha_conteudo_invalido");
    expect(corpo.error.details.motivo).toBe("legenda_longa");
    expect(corpo.error.message).toBe("Com imagem, o texto vira legenda e vai até 1024 caracteres.");
    expect(linha().message_body).toBe("Oi");
  });

  it("⭐ ligar a imagem a um texto salvo de 1025 → 422, nada ligado nem apagado", async () => {
    h.tabelas.campaigns = [campanha({ message_body: "a".repeat(1025) })];
    const res = await patch({ media_storage_path: daCampanha("nova.jpg"), media_filename: "n.jpg" });
    expect(res.status).toBe(422);
    expect(await motivo(res)).toBe("legenda_longa");
    expect(linha().media_storage_path).toBeNull();
    expect(h.removidos).toEqual([]);
  });

  it("ligar a imagem e encurtar o texto no mesmo pedido passa (vale o texto do pedido)", async () => {
    h.tabelas.campaigns = [campanha({ message_body: "a".repeat(1025) })];
    const res = await patch({ message_body: "curto", media_storage_path: daCampanha("nova.jpg"), media_filename: "n.jpg" });
    expect(res.status).toBe(200);
  });

  it("1024 com imagem passa", async () => {
    h.tabelas.campaigns = [campanha(comImagem)];
    const res = await patch({ message_body: "a".repeat(1024) });
    expect(res.status).toBe(200);
    expect(linha().message_body).toBe("a".repeat(1024));
  });

  it("sem imagem, 2000 passa", async () => {
    const res = await patch({ message_body: "a".repeat(2000) });
    expect(res.status).toBe(200);
  });

  it("⭐ ajuste de ritmo numa campanha antiga com imagem e texto longo não é barrado", async () => {
    h.tabelas.campaigns = [campanha({ ...comImagem, status: "running", message_body: "a".repeat(1500) })];
    const res = await patch({ intervalo_segundos: 300 });
    expect(res.status).toBe(200);
    expect(linha().intervalo_segundos).toBe(300);
  });

  it("⭐ com balões, só o 1º balão é legenda: 1º curto passa, desligar os balões recusa", async () => {
    const texto = `Oi!\n\n${"a".repeat(1500)}`;
    h.tabelas.campaigns = [campanha({ ...comImagem, split_messages: true })];
    expect((await patch({ message_body: texto })).status).toBe(200);
    // Desligar os balões faz o texto inteiro virar legenda.
    const res = await patch({ split_messages: false });
    expect(res.status).toBe(422);
    expect(await motivo(res)).toBe("legenda_longa");
    expect(linha().split_messages).toBe(true);
  });

  it("⭐ \"Salvar ritmo\" (o payload real da tela) numa campanha antiga com imagem e 1500 caracteres passa", async () => {
    for (const split of [false, true]) {
      h.tabelas.campaigns = [
        campanha({ ...comImagem, status: "running", message_body: "a".repeat(1500), split_messages: split }),
      ];
      // `[id]/_client.tsx`, "Salvar ritmo": intervalo + tetos + janela + split_messages IGUAL ao salvo.
      const res = await patch({
        intervalo_segundos: 300,
        intervalo_variacao_segundos: 0,
        teto_diario: 50,
        teto_horario: null,
        janela_inicio_hora: 8,
        janela_fim_hora: 20,
        split_messages: split,
      });
      expect(res.status, `split=${split}`).toBe(200);
      expect(linha().intervalo_segundos).toBe(300);
    }
  });

  it("ligar os balões nunca é barrado", async () => {
    h.tabelas.campaigns = [campanha({ ...comImagem, status: "running", message_body: "a".repeat(1500), split_messages: false })];
    expect((await patch({ split_messages: true })).status).toBe(200);
  });

  it("⭐ desligar os balões no rascunho: sem folga — texto de 1000 com variável passa, a preparação mede por pessoa", async () => {
    const comVariavel = `{{nome}} ${"a".repeat(991)}`; // 1000 cru
    h.tabelas.campaigns = [campanha({ ...comImagem, message_body: comVariavel, split_messages: true })];
    expect((await patch({ split_messages: false })).status).toBe(200);
    expect(linha().split_messages).toBe(false);
  });

  describe("desligar os balões com a lista congelada: mede o texto de cada pendente", () => {
    const comCampo = `Oi {{contato.endereco}} ${"a".repeat(900)}`;
    let n = 0;
    const destinatario = (parcial: Linha): Linha => ({
      id: `r${++n}`,
      organization_id: ORG,
      campaign_id: CAMPANHA,
      eligibility_status: "eligible",
      status: "pending",
      rendered_body: "Oi Rua Curta " + "a".repeat(900),
      ...parcial,
    });
    const andando = () =>
      campanha({ ...comImagem, status: "running", message_body: comCampo, split_messages: true });

    it("⭐ um pendente com 1100 (o endereço longo) → 422 legenda_longa, nada gravado", async () => {
      h.tabelas.campaigns = [andando()];
      h.tabelas.campaign_recipients = [destinatario({}), destinatario({ rendered_body: "b".repeat(1100) })];
      const res = await patch({ split_messages: false });
      expect(res.status).toBe(422);
      const corpo = await res.json();
      expect(corpo.error.code).toBe("campanha_conteudo_invalido");
      expect(corpo.error.details.motivo).toBe("legenda_longa");
      expect(linha().split_messages).toBe(true);
    });

    it("⭐ nenhum pendente passa de 1024 → 200", async () => {
      h.tabelas.campaigns = [andando()];
      h.tabelas.campaign_recipients = [destinatario({}), destinatario({ rendered_body: "b".repeat(1024) })];
      expect((await patch({ split_messages: false })).status).toBe(200);
      expect(linha().split_messages).toBe(false);
    });

    it("⭐ quem já recebeu, foi excluído ou é de outra organização não conta", async () => {
      h.tabelas.campaigns = [andando()];
      h.tabelas.campaign_recipients = [
        destinatario({}),
        destinatario({ status: "sent", rendered_body: "b".repeat(1100) }),
        destinatario({ status: "skipped", eligibility_status: "excluded", rendered_body: "b".repeat(1100) }),
        destinatario({ organization_id: OUTRA_ORG, rendered_body: "b".repeat(1100) }),
        destinatario({ campaign_id: OUTRA_CAMPANHA, rendered_body: "b".repeat(1100) }),
      ];
      expect((await patch({ split_messages: false })).status).toBe(200);
    });

    it("na fila (queued) ainda conta", async () => {
      h.tabelas.campaigns = [andando()];
      h.tabelas.campaign_recipients = [destinatario({ status: "queued", rendered_body: "b".repeat(1100) })];
      expect((await patch({ split_messages: false })).status).toBe(422);
    });

    it("o pendente que passa depois da 1ª página de 1000 também recusa", async () => {
      h.tabelas.campaigns = [andando()];
      h.tabelas.campaign_recipients = [
        ...Array.from({ length: 1000 }, () => destinatario({})),
        destinatario({ rendered_body: "b".repeat(1100) }),
      ];
      expect((await patch({ split_messages: false })).status).toBe(422);
    });

    it("erro ao ler os destinatários não vira 'ninguém passa': 500, nada gravado", async () => {
      h.tabelas.campaigns = [andando()];
      h.tabelas.campaign_recipients = [destinatario({})];
      h.erroEm = "campaign_recipients";
      expect((await patch({ split_messages: false })).status).toBe(500);
      expect(linha().split_messages).toBe(true);
    });
  });

  it("com balões e 1º balão longo, recusa", async () => {
    h.tabelas.campaigns = [campanha({ ...comImagem, split_messages: true })];
    const res = await patch({ message_body: `${"a".repeat(1025)}\n\nTchau` });
    expect(res.status).toBe(422);
  });

  it("modelo oficial com imagem não é afetado", async () => {
    h.tabelas.campaigns = [
      campanha({
        ...comImagem,
        message_mode: "template",
        message_body: null,
        provider_template_name: "promo",
        provider_template_language: "pt_BR",
      }),
    ];
    const res = await patch({ media_storage_path: daCampanha("nova.jpg"), media_filename: "n.jpg" });
    expect(res.status).toBe(200);
  });
});

describe("PATCH da campanha × faixa do intervalo", () => {
  it("variação com intervalo >= 60 no texto livre passa", async () => {
    const res = await patch({ intervalo_variacao_segundos: 240 });
    expect(res.status).toBe(200);
    expect(linha().intervalo_variacao_segundos).toBe(240);
  });

  it("⭐ variação no modelo é recusada", async () => {
    h.tabelas.campaigns = [
      campanha({ message_mode: "template", message_body: null, provider_template_name: "promo", provider_template_language: "pt_BR" }),
    ];
    const res = await patch({ intervalo_variacao_segundos: 60 });
    expect(res.status).toBe(422);
    expect((await res.json()).error.details.motivo).toBe("variacao_no_modelo");
  });

  it("⭐ variação com intervalo abaixo de 60 é recusada — inclusive baixando o intervalo depois", async () => {
    let res = await patch({ intervalo_segundos: 30, intervalo_variacao_segundos: 60 });
    expect(res.status).toBe(422);
    expect((await res.json()).error.details.motivo).toBe("variacao_sem_intervalo");

    h.tabelas.campaigns = [campanha({ status: "running", intervalo_variacao_segundos: 120 })];
    res = await patch({ intervalo_segundos: 30 });
    expect(res.status).toBe(422);
    res = await patch({ intervalo_segundos: 30, intervalo_variacao_segundos: 0 });
    expect(res.status).toBe(200);
  });
});
