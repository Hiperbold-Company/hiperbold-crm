/**
 * O que a API aceita de fora. Zod em todo input externo, como manda a doutrina —
 * e nada aqui aceita `organization_id`: a organização vem do `requireRole()`,
 * nunca do corpo.
 */
import { erroDaJanela, FRASE_DA_JANELA } from "./janela";
import { z } from "zod";

import { filtroDeAudienciaSchema } from "./audiencia";
import { MIMES_DA_IMAGEM_DA_CAMPANHA, TETO_DA_IMAGEM_BYTES } from "./imagem";
import { variaveisDaCampanhaSchema } from "./modelo";
import { MODOS_DA_MENSAGEM, VELOCIDADES_DA_CAMPANHA } from "./tipos";

/**
 * O ritmo próprio. Todos opcionais e anuláveis: `null` devolve a decisão ao
 * canal, que é o default de quem nunca abriu esta seção.
 *
 * As faixas são as do CHECK da migration 0375 — validação de entrada do
 * operador, não default de comportamento (os números de pacing são fonte única
 * em `lib/agent-engine/pacing/defaults.ts`).
 */
export const ritmoSchema = z.object({
  intervalo_segundos: z.number().int().min(1).max(86_400).nullable().optional(),
  janela_inicio_hora: z.number().int().min(0).max(23).nullable().optional(),
  janela_fim_hora: z.number().int().min(1).max(24).nullable().optional(),
  teto_diario: z.number().int().min(1).max(10_000).nullable().optional(),
  teto_horario: z.number().int().min(1).max(10_000).nullable().optional(),
  /**
   * Migration 0711. Ausente = a que já está (`gradual` numa campanha nova). A
   * rota confere contra o número: rápida só com modelo aprovado.
   */
  velocidade: z.enum(VELOCIDADES_DA_CAMPANHA).optional(),
  /**
   * Migration 0765. Texto em balões, um por parágrafo; ausente = o que já está
   * (`false` numa campanha nova). Modelo aprovado nunca se divide.
   */
  split_messages: z.boolean().optional(),
});

/**
 * A imagem da campanha sobe DEPOIS que a campanha existe (ela mora numa pasta
 * com o id). Este aviso diz à conferência do modelo que o cabeçalho de imagem
 * vai sair dela — sem ele, a criação recusaria o cabeçalho sem origem. É só um
 * aviso do rascunho: preparar, agendar e o teste para mim conferem de novo com
 * a imagem que estiver gravada (`imagemDaCampanha(c)` em `lib/campanhas/acoes.ts`).
 */
const imagemASeguir = {
  imagem_a_seguir: z.boolean().optional(),
};

const baseDaCampanha = {
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(4000).nullable().optional(),
  channel_session_id: z.string().uuid(),
  message_body: z.string().trim().max(4096).nullable().optional(),
  /**
   * Migration 0710 (#1330, fatia 4). Ausente = `text`, que é o que toda campanha
   * anterior é. A rota confere contra o número: o modo é o que o canal aceita
   * (`modoDeCampanhaDoCanal`), nunca uma escolha solta do corpo.
   */
  message_mode: z.enum(MODOS_DA_MENSAGEM).optional(),
  provider_template_name: z.string().trim().min(1).max(512).nullable().optional(),
  provider_template_language: z.string().trim().min(2).max(15).nullable().optional(),
  provider_template_variables: variaveisDaCampanhaSchema.optional(),
  base_legal: z.enum(["consent", "legitimate_interest"]),
  lia_ref: z.string().trim().max(120).nullable().optional(),
  audience_filter: filtroDeAudienciaSchema.optional(),
  /**
   * Os números EXTRAS do rodízio (migration 0377). O principal continua em
   * `channel_session_id`; estes entram junto. Vazio = campanha de um número só,
   * que é como toda campanha existente se comporta.
   */
  channel_session_ids: z.array(z.string().uuid()).max(10).optional(),
  /**
   * Onde o card de quem responde nasce, e quem atende (migration 0378).
   * `null` devolve a decisão ao número, que é o comportamento de sempre.
   */
  pipeline_id: z.string().uuid().nullable().optional(),
  stage_id: z.string().uuid().nullable().optional(),
  agent_id: z.string().uuid().nullable().optional(),
};

export const criarCampanhaSchema = z
  .object({
    ...baseDaCampanha,
    /**
     * Migration 1091: a faixa do intervalo (0 = fixo). Mesma regra do PATCH: maior
     * que 0 só com intervalo de pelo menos 60 s e no texto livre — o modo é o do
     * número, por isso a rota confere contra o modo decidido.
     */
    intervalo_variacao_segundos: z.number().int().min(0).max(86_400).optional(),
    ...imagemASeguir,
  })
  .merge(ritmoSchema)
  .refine(
    (c) => c.base_legal !== "legitimate_interest" || (c.lia_ref ?? "").trim() !== "",
    {
      message:
        "Interesse legítimo exige a referência da avaliação (LIA) — é ela que responde a quem " +
        "perguntar com base em quê recebeu a mensagem.",
      path: ["lia_ref"],
    },
  )
  .refine((c) => c.stage_id == null || c.pipeline_id != null, {
    message: "Escolha o funil antes da etapa — etapa sem funil seria um card sem coluna.",
    path: ["stage_id"],
  })
  // As duas horas ou nenhuma, e o fim depois do início. Na EDIÇÃO a mesma régua
  // fica na rota, que conhece a ponta já gravada.
  .superRefine((c, ctx) => {
    const erro = erroDaJanela(c.janela_inicio_hora, c.janela_fim_hora);
    if (erro) {
      ctx.addIssue({
        code: "custom",
        message: FRASE_DA_JANELA[erro],
        path: [c.janela_fim_hora == null ? "janela_fim_hora" : c.janela_inicio_hora == null ? "janela_inicio_hora" : "janela_fim_hora"],
      });
    }
  });

/** Edição de rascunho: tudo opcional, e a mesma checagem de base legal na rota. */
export const editarCampanhaSchema = z
  .object({
    name: baseDaCampanha.name.optional(),
    description: baseDaCampanha.description,
    channel_session_id: baseDaCampanha.channel_session_id.optional(),
    message_body: baseDaCampanha.message_body,
    message_mode: baseDaCampanha.message_mode,
    provider_template_name: baseDaCampanha.provider_template_name,
    provider_template_language: baseDaCampanha.provider_template_language,
    provider_template_variables: baseDaCampanha.provider_template_variables,
    base_legal: baseDaCampanha.base_legal.optional(),
    lia_ref: baseDaCampanha.lia_ref,
    audience_filter: filtroDeAudienciaSchema.optional(),
    channel_session_ids: baseDaCampanha.channel_session_ids,
    pipeline_id: baseDaCampanha.pipeline_id,
    stage_id: baseDaCampanha.stage_id,
    agent_id: baseDaCampanha.agent_id,
    /**
     * Migration 1091: a imagem que a rota de upload devolveu, ligada ao salvar.
     * `null` tira a imagem. O tipo e o tamanho GRAVADOS são os do objeto no
     * Storage, conferidos pela rota — os do corpo não são confiados.
     */
    media_storage_path: z.string().min(1).max(500).nullable().optional(),
    media_mime: z.enum(MIMES_DA_IMAGEM_DA_CAMPANHA).nullable().optional(),
    media_filename: z.string().trim().min(1).max(200).nullable().optional(),
    media_size_bytes: z.number().int().min(1).max(TETO_DA_IMAGEM_BYTES).nullable().optional(),
    ...imagemASeguir,
    /**
     * Migration 1091: a faixa do intervalo (0 = fixo). Só no texto livre e com
     * intervalo de pelo menos 60 s — a rota confere contra o estado final.
     */
    intervalo_variacao_segundos: z.number().int().min(0).max(86_400).optional(),
  })
  .merge(ritmoSchema)
  .superRefine((c, ctx) => {
    // Os campos da imagem andam juntos: sem o caminho, nenhum dos outros; com
    // `null` no caminho, os outros também nulos (ou ausentes).
    const outros = [c.media_mime, c.media_filename, c.media_size_bytes];
    if (c.media_storage_path === undefined && outros.some((v) => v !== undefined)) {
      ctx.addIssue({
        code: "custom",
        message: "Os dados da imagem vão junto com o caminho dela.",
        path: ["media_storage_path"],
      });
    }
    if (c.media_storage_path === null && outros.some((v) => v !== undefined && v !== null)) {
      ctx.addIssue({
        code: "custom",
        message: "Sem imagem, os dados da imagem também saem.",
        path: ["media_storage_path"],
      });
    }
  });

export const previaSchema = z.object({
  audience_filter: filtroDeAudienciaSchema,
  message_body: z.string().max(4096).default(""),
  campaign_id: z.string().uuid().optional(),
  /** D-251: com imagem, o texto é legenda e a prévia aplica o teto, como a preparação. */
  com_imagem: z.boolean().optional(),
  /** D-251: com balões, só o 1º vira legenda. */
  dividir: z.boolean().optional(),
  /**
   * Com modelo, quem sai por `variavel_ausente` é decidido pelo MAPA de
   * variáveis, não pelo texto — a prévia precisa dele para contar certo.
   */
  modelo: z
    .object({
      channel_session_id: z.string().uuid(),
      name: z.string().trim().min(1).max(512),
      language: z.string().trim().min(2).max(15),
      variables: variaveisDaCampanhaSchema.default({}),
    })
    .optional(),
  /** A campanha tem imagem, salva ou ainda por subir: o cabeçalho de imagem sai dela. Só conta. */
  ...imagemASeguir,
});

export const criarTemplateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(4096),
});

export const editarTemplateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  body: z.string().trim().min(1).max(4096).optional(),
});

/**
 * O telefone entra CRU e sai em hash — a normalização e o hash moram em
 * `lib/campanhas/exclusoes.ts`, para o mesmo cálculo valer na gravação e na
 * consulta. Aqui só se exige que algo tenha sido digitado.
 */
export const criarExclusaoSchema = z.object({
  address: z.string().trim().min(8).max(32),
  reason: z.string().trim().max(240).nullable().optional(),
  contact_id: z.string().uuid().nullable().optional(),
});

export const agendarSchema = z.object({ scheduled_at: z.string().datetime() });
/**
 * O teste vai para UM contato do CRM (`contact_id`) OU para quem clicou
 * (`para_mim: true`, o WhatsApp do perfil — nunca um número do corpo). Os dois
 * ramos são `strict`: `{ contact_id, para_mim }` junto é recusado, em vez de
 * casar o primeiro ramo e mandar para o contato.
 */
export const testarParaContatoSchema = z.object({ contact_id: z.string().uuid() }).strict();
export const testarParaMimSchema = z.object({ para_mim: z.literal(true) }).strict();
export const testarSchema = z.union([testarParaContatoSchema, testarParaMimSchema]);

export const listarCampanhasSchema = z.object({
  status: z.string().trim().max(20).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const listarDestinatariosSchema = z.object({
  status: z.string().trim().max(20).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/**
 * Cursor opaco `created_at|id`, o mesmo formato de `lib/schemas/lead-captures.ts`.
 * Sem HMAC, como os outros: ele só ordena, não autoriza — a organização vem do
 * papel conferido, e um cursor forjado não alcança linha de outro tenant.
 */
export function codificarCursor(c: { created_at: string; id: string }): string {
  return Buffer.from(`${c.created_at}|${c.id}`, "utf8").toString("base64url");
}

export function decodificarCursor(bruto: string): { created_at: string; id: string } | null {
  try {
    const [created_at, id] = Buffer.from(bruto, "base64url").toString("utf8").split("|");
    if (!created_at || !id) return null;
    return { created_at, id };
  } catch {
    return null;
  }
}
