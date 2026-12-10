import { describe, expect, it } from "vitest";

import {
  chavesDoCabecalhoDeImagem,
  variaveisIncompletas,
} from "@/app/app/campaigns/_components/variaveisIncompletas";
import { problemasDoMapa } from "@/lib/campanhas/modelo";
import { slotKey } from "@/lib/channels/meta/build-components";
import { deriveTemplateContract } from "@/lib/channels/meta/template-contract";
import { criarCampanhaSchema, editarCampanhaSchema, previaSchema } from "@/lib/campanhas/schemas";
import type { ModeloParaCampanha } from "@/hooks/campanhas/useCampanhas";

/**
 * CAMPANHA OFICIAL COM IMAGEM: A IMAGEM DA CAMPANHA PREENCHE O CABEÇALHO.
 *
 * ─── O que estava quebrado (medido na produção em 10/12/2026) ────────────────
 *
 * O servidor já sabia que a imagem da campanha É o cabeçalho de imagem do modelo
 * (migration 1091, `cabecalhoPelaImagemDaCampanha`), e o envio usou a imagem
 * subida na campanha. A TELA não sabia: `variaveisIncompletas` continuava
 * exigindo "a origem da mídia do cabeçalho" com a imagem já escolhida, e o
 * assistente não deixava avançar. A criação (`POST /api/v1/campaigns`) também
 * não sabia: a imagem só sobe DEPOIS que a campanha existe, e a conferência do
 * modelo recusava o cabeçalho sem origem.
 *
 * ─── O que este arquivo prova ────────────────────────────────────────────────
 *
 * 1. com imagem na campanha, o cabeçalho de IMAGEM deixa de ser exigido; as
 *    outras variáveis continuam exigidas;
 * 2. sem imagem, o cabeçalho continua exigido (o comportamento de antes);
 * 3. cabeçalho de VÍDEO não é preenchido pela imagem da campanha;
 * 4. a criação aceita o aviso `imagem_a_seguir` (e só booleano).
 *
 * 5. o servidor, sem a imagem, continua recusando o cabeçalho sem origem — é
 *    a régua de preparar, que confere com a imagem GRAVADA, não com o aviso.
 *
 * A rota de criação que repassa o aviso é provada em
 * `tests/unit/campanha-imagem-a-seguir-na-rota.test.ts`.
 *
 * Medir: `pnpm exec vitest run tests/unit/campanha-imagem-preenche-cabecalho.test.ts`
 */

const COMPONENTES = (formato: "IMAGE" | "VIDEO") => [
  { type: "HEADER", format: formato, example: { header_handle: ["4::exemplo"] } },
  {
    type: "BODY",
    text: "Hello {{first_name}}, the website you requested is already done.",
    example: { body_text_named_params: [{ param_name: "first_name", example: "Ana" }] },
  },
];

/** As chaves como a rota `campaigns/modelos` as monta: `slotKey` do contrato real. */
function contrato(formato: "IMAGE" | "VIDEO") {
  return deriveTemplateContract({
    name: "website_test_v1",
    language: "en",
    parameter_format: "NAMED",
    components: COMPONENTES(formato) as never,
  });
}
function chaves(formato: "IMAGE" | "VIDEO") {
  const slots = contrato(formato).slots;
  const cab = slots.find((s) => s.address.kind === "header")!;
  const corpo = slots.find((s) => s.address.kind !== "header")!;
  return { cab: slotKey(cab.address, cab.key), corpo: slotKey(corpo.address, corpo.key) };
}

function modelo(formatoDoCabecalho: "IMAGE" | "VIDEO"): ModeloParaCampanha {
  const k = chaves(formatoDoCabecalho);
  return {
    name: "website_test_v1",
    language: "en",
    status: "APPROVED",
    category: "UTILITY",
    aprovado: true,
    parameter_format: "NAMED",
    components: COMPONENTES(formatoDoCabecalho),
    saved_values: {},
    variaveis: [
      {
        chave: k.cab,
        rotulo: "a mídia do cabeçalho",
        tipo: "midia",
        origens: ["fixed"],
        contexto_antes: "",
        contexto_depois: "",
      },
      {
        chave: k.corpo,
        rotulo: "{{first_name}}",
        tipo: "texto",
        origens: ["contact_first_name", "contact_name", "lead_custom", "fixed"],
        contexto_antes: "Hello ",
        contexto_depois: ", the website",
      },
    ],
  };
}

const rotulos = (vs: { rotulo: string }[]) => vs.map((v) => v.rotulo);

describe("variaveisIncompletas com a imagem da campanha", () => {
  it("⭐ com imagem na campanha, o cabeçalho de imagem não é mais exigido", () => {
    const m = modelo("IMAGE");
    expect(
      rotulos(variaveisIncompletas(m, { [chaves("IMAGE").corpo]: { kind: "contact_first_name" } }, { comImagemDaCampanha: true })),
    ).toEqual([]);
  });

  it("com imagem, as OUTRAS variáveis continuam exigidas", () => {
    const m = modelo("IMAGE");
    expect(rotulos(variaveisIncompletas(m, {}, { comImagemDaCampanha: true }))).toEqual(["{{first_name}}"]);
  });

  it("sem imagem, o cabeçalho continua exigido (como antes)", () => {
    const m = modelo("IMAGE");
    const vars = { [chaves("IMAGE").corpo]: { kind: "contact_first_name" as const } };
    expect(rotulos(variaveisIncompletas(m, vars))).toEqual(["a mídia do cabeçalho"]);
    expect(rotulos(variaveisIncompletas(m, vars, { comImagemDaCampanha: false }))).toEqual([
      "a mídia do cabeçalho",
    ]);
  });

  it("cabeçalho de VÍDEO não é preenchido pela imagem da campanha", () => {
    const m = modelo("VIDEO");
    expect(
      rotulos(variaveisIncompletas(m, { [chaves("VIDEO").corpo]: { kind: "contact_first_name" } }, { comImagemDaCampanha: true })),
    ).toEqual(["a mídia do cabeçalho"]);
  });
});

describe("a chave do cabeçalho vem do contrato, não de um nome fixo", () => {
  it("só o cabeçalho de IMAGEM entra; vídeo e corpo ficam de fora", () => {
    expect([...chavesDoCabecalhoDeImagem(modelo("IMAGE"))]).toEqual([chaves("IMAGE").cab]);
    expect([...chavesDoCabecalhoDeImagem(modelo("VIDEO"))]).toEqual([]);
  });
});

describe("servidor: sem a imagem gravada, o cabeçalho continua exigido", () => {
  it("problemasDoMapa sem a opção acusa o cabeçalho; com a opção, não", () => {
    const c = contrato("IMAGE");
    const vars = { [chaves("IMAGE").corpo]: { kind: "contact_first_name" as const } };
    expect(problemasDoMapa(c, vars).length).toBeGreaterThan(0);
    expect(problemasDoMapa(c, vars, { cabecalhoPelaImagemDaCampanha: true })).toEqual([]);
  });
});

describe("criarCampanhaSchema aceita o aviso de imagem a seguir", () => {
  const BASE = {
    name: "Teste",
    channel_session_id: "10f1fc2e-9c3f-4e26-8f15-2e5275793aaa",
    message_mode: "template",
    provider_template_name: "website_test_v1",
    provider_template_language: "en",
    provider_template_variables: { [chaves("IMAGE").corpo]: { kind: "contact_first_name" } },
    base_legal: "consent",
    audience_filter: { com_alguma_tag: ["vip"] },
  };

  it("aceita `imagem_a_seguir: true` e o devolve no dado validado", () => {
    const r = criarCampanhaSchema.safeParse({ ...BASE, imagem_a_seguir: true });
    expect(r.success, JSON.stringify(r.error?.flatten())).toBe(true);
    expect((r.data as { imagem_a_seguir?: boolean }).imagem_a_seguir).toBe(true);
  });

  it("recusa `imagem_a_seguir` que não seja booleano", () => {
    expect(criarCampanhaSchema.safeParse({ ...BASE, imagem_a_seguir: "sim" }).success).toBe(false);
  });
});

describe("edição e prévia também aceitam o aviso", () => {
  it("editarCampanhaSchema guarda `imagem_a_seguir`", () => {
    const r = editarCampanhaSchema.safeParse({ imagem_a_seguir: true });
    expect(r.success).toBe(true);
    expect((r.data as { imagem_a_seguir?: boolean }).imagem_a_seguir).toBe(true);
  });

  it("previaSchema guarda `imagem_a_seguir` (a contagem aplica a imagem por subir)", () => {
    const r = previaSchema.safeParse({ audience_filter: { com_alguma_tag: ["vip"] }, imagem_a_seguir: true });
    expect(r.success, JSON.stringify(r.error?.flatten())).toBe(true);
    expect((r.data as { imagem_a_seguir?: boolean }).imagem_a_seguir).toBe(true);
  });
});
