// @vitest-environment node
/**
 * D-251 — a LIGAÇÃO da régua da legenda por destinatário, de ponta a ponta.
 *
 * O texto da campanha cabe em 1024, mas com o nome de um contato a legenda
 * passa. A preparação (`prepararAcao` → `prepararCampanha` → `classificar` →
 * `classificarAudiencia`) e a prévia (rota → `preverAudiencia`) precisam tirar
 * esse contato por `legenda_longa`. Os dublês são só da LEITURA do banco
 * (`consulta-de-audiencia`, `exclusoes`) e do cliente admin; a cadeia de
 * decisão é a de verdade. Se o repasse de `tetoDoTexto` sumir em qualquer elo,
 * o contato longo vira elegível e estes testes ficam vermelhos.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CandidatoDaAudiencia } from "@/lib/campanhas/elegibilidade";

const h = vi.hoisted(() => ({
  candidatos: [] as CandidatoDaAudiencia[],
  inseridos: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/campanhas/consulta-de-audiencia", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  // `excluidos`: a parte B devolve os excluídos à mão já seguindo a mescla.
  buscarCandidatos: async () => ({ candidatos: h.candidatos, truncado: false, excluidos: new Set<string>() }),
  contatosJaEmCampanha: async () => new Set<string>(),
  contatosQueRecusaramMarketingNaPlataforma: async () => new Set<string>(),
}));
vi.mock("@/lib/campanhas/exclusoes", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  hashesExcluidos: async () => new Set<string>(),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: "org-1", role: "manager" } }),
}));

const MODELO_NO_ESPELHO = {
  name: "promo",
  language: "pt_BR",
  status: "APPROVED",
  category: "MARKETING",
  parameter_format: null,
  saved_values: {},
  components: [
    { type: "HEADER", format: "IMAGE" },
    { type: "BODY", text: "b".repeat(1500) },
  ],
};

/** Cliente admin mínimo: toda cadeia resolve, e o que é inserido fica guardado. */
function fakeAdmin() {
  const cadeia = (resultado: unknown) => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "not", "is", "in", "maybeSingle"]) b[m] = () => b;
    b.then = (ok: (v: unknown) => unknown) => Promise.resolve(resultado).then(ok);
    return b;
  };
  return {
    from: (tabela: string) => ({
      // O espelho dos modelos da conexão: um modelo aprovado com cabeçalho de
      // imagem e corpo de 1500 caracteres (o texto é da plataforma, não legenda).
      select: () =>
        tabela === "meta_templates"
          ? cadeia({ data: MODELO_NO_ESPELHO, error: null })
          : cadeia({ count: 0, data: [], error: null }),
      delete: () => cadeia({ error: null }),
      insert: (linhas: Record<string, unknown>[]) => (h.inseridos.push(...linhas), cadeia({ error: null })),
      update: () => cadeia({ data: [{ id: "c1" }], error: null }),
    }),
  };
}
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => fakeAdmin() }));

import { prepararAcao, type CampanhaCarregada } from "@/lib/campanhas/acoes";

function candidato(contactId: string, nome: string): CandidatoDaAudiencia {
  return {
    contactId,
    nome,
    telefone: `+55489999900${contactId.length}${contactId.charCodeAt(0)}`,
    bloqueado: false,
    anonimizado: false,
    pessoal: false,
    recusouMarketing: false,
  };
}

// 9 + 1015 = 1024: o texto da campanha cabe; com um nome longo, a legenda passa.
const CORPO = `{{nome}} ${"a".repeat(1015)}`;

function rascunho(parcial: Partial<CampanhaCarregada> = {}): CampanhaCarregada {
  return {
    id: "c1",
    organization_id: "org-1",
    name: "Promo",
    status: "draft",
    channel_session_id: "canal-1",
    message_body: CORPO,
    base_legal: "consent",
    lia_ref: null,
    audience_filter: { com_alguma_tag: ["vip"] },
    audience_version: 1,
    content_version: 1,
    scheduled_at: null,
    intervalo_segundos: null,
    janela_inicio_hora: null,
    janela_fim_hora: null,
    teto_diario: null,
    teto_horario: null,
    description: null,
    message_mode: "text",
    provider_template_name: null,
    provider_template_language: null,
    provider_template_variables: null,
    velocidade: "gradual",
    split_messages: false,
    media_storage_path: "org-1/campanhas/c1/x.jpg",
    media_mime: "image/jpeg",
    media_filename: "x.jpg",
    media_size_bytes: 10,
    ...parcial,
  };
}

beforeEach(() => {
  h.candidatos = [candidato("a", "Ana"), candidato("b", "Bartolomeu de Souza Lima")];
  h.inseridos = [];
});

describe("preparação × legenda por destinatário (D-251)", () => {
  it("⭐ com imagem, quem passa de 1024 com o próprio nome sai por legenda_longa", async () => {
    expect(CORPO.length).toBe(1024);
    const r = await prepararAcao(fakeAdmin() as never, rascunho(), new Date());
    expect(r).toMatchObject({ ok: true, resumo: { total: 2, elegiveis: 1, excluidos: 1 } });
    const porContato = Object.fromEntries(h.inseridos.map((l) => [l.contact_id, l.exclusion_reason]));
    expect(porContato).toEqual({ a: null, b: "legenda_longa" });
  });

  it("sem imagem, o mesmo texto não tem teto", async () => {
    const r = await prepararAcao(
      fakeAdmin() as never,
      rascunho({ media_storage_path: null, media_mime: null, media_filename: null, media_size_bytes: null }),
      new Date(),
    );
    expect(r).toMatchObject({ ok: true, resumo: { elegiveis: 2, excluidos: 0 } });
  });

  it("⭐ com balões, só o 1º balão é legenda: o nome no 2º balão não exclui", async () => {
    const r = await prepararAcao(
      fakeAdmin() as never,
      rascunho({ split_messages: true, message_body: `Oi!\n\n{{nome}} ${"a".repeat(1015)}` }),
      new Date(),
    );
    expect(r).toMatchObject({ ok: true, resumo: { elegiveis: 2, excluidos: 0 } });
  });
});

describe("campanha oficial com modelo e imagem (D-251)", () => {
  it("⭐ preparar não aplica o teto da legenda: o texto do modelo é da plataforma", async () => {
    const r = await prepararAcao(
      fakeAdmin() as never,
      rascunho({
        message_mode: "template",
        message_body: null,
        provider_template_name: "promo",
        provider_template_language: "pt_BR",
        provider_template_variables: {},
      }),
      new Date(),
    );
    expect(r).toMatchObject({ ok: true, resumo: { elegiveis: 2, excluidos: 0 } });
    expect(h.inseridos.every((l) => l.exclusion_reason === null)).toBe(true);
  });
});

describe("prévia × legenda por destinatário (D-251)", () => {
  async function previa(corpo: Record<string, unknown>) {
    const { POST } = await import("@/app/api/v1/campaigns/preview/route");
    const req = new NextRequest("http://localhost/api/v1/campaigns/preview", {
      method: "POST",
      body: JSON.stringify({ audience_filter: { com_alguma_tag: ["vip"] }, message_body: CORPO, ...corpo }),
      headers: { "content-type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    return (await res.json()).data as { elegiveis: number; motivos: Record<string, number> };
  }

  it("⭐ com_imagem: a prévia conta legenda_longa como a preparação", async () => {
    const d = await previa({ com_imagem: true });
    expect(d.elegiveis).toBe(1);
    expect(d.motivos).toEqual({ legenda_longa: 1 });
  });

  it("sem com_imagem, a prévia não aplica teto", async () => {
    const d = await previa({});
    expect(d.elegiveis).toBe(2);
  });

  it("⭐ com modelo, com_imagem não aplica teto", async () => {
    const d = await previa({
      com_imagem: true,
      message_body: "a".repeat(2000),
      modelo: {
        channel_session_id: "55555555-5555-4555-8555-555555555555",
        name: "promo",
        language: "pt_BR",
        variables: {},
      },
    });
    expect(d.elegiveis).toBe(2);
  });

  it("com_imagem e dividir: mede só o 1º balão", async () => {
    const d = await previa({ com_imagem: true, dividir: true, message_body: `Oi!\n\n${CORPO}` });
    expect(d.elegiveis).toBe(2);
  });
});
