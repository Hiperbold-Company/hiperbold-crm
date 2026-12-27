/**
 * `crm_update_contact` — o agente de IA corrige a ficha do cliente da conversa.
 *
 * Decisão do dono do produto (02/12/2026): o agente pode EDITAR a ficha, só em
 * campos de uma LISTA FECHADA. No repositório oficial a ferramenta (#4517) só
 * grava para token com permissão de cadastro e transforma o pedido do agente em
 * proposta; aqui o agente grava, e o que veio de lá é o nome e a ideia.
 *
 * A LISTA FECHADA:
 *  - `name` e `email`, validados pelos MESMOS campos Zod do cadastro da tela
 *    (`contactCreateSchema`) e gravados pelo MESMO `patchContactHandler` do
 *    PATCH da ficha (409 de e-mail repetido, 403 de anonimizado, audit
 *    `contact.updated` com o par antes/depois da L-06, evento de contato);
 *  - campos personalizados do CONTATO que sejam visíveis à equipe, com "A IA pode
 *    ler este campo" marcado, fora das chaves restritas e das de campo excluído
 *    (`chavesForaDaIaDaOrganizacao`), e que não sejam arquivo. Gravados pelo
 *    caminho de `crm_set_custom_field` (`gravarNoContato`: conferência "o cliente
 *    disse isto?", padrão do campo, mescla no banco). É mais estreita que a de
 *    `crm_set_custom_field`, que também grava campo desmarcado para a IA.
 *
 * Todo o resto é RECUSADO por nome, nunca descartado em silêncio: telefone e
 * identidade do WhatsApp, documento (CPF/CNPJ), bloqueio e opt-out, contato
 * pessoal, responsável, organização, etiquetas, consentimento.
 *
 * O ALVO NÃO É ARGUMENTO: o contato vem de `ctx.contatoDoTurno`, que só o
 * runtime injeta. Fora do turno (MCP externo por chave de API) a ferramenta
 * recusa; quem integra por chave edita pelo `PATCH /api/v1/contacts/{id}`, que
 * já aceita chave.
 *
 * Apagar dados NÃO é desta ferramenta: é pedido de titular, com fluxo próprio.
 */
import { z } from "zod";

import { patchContactHandler } from "@/app/api/v1/contacts/_handler";
import { ApiError } from "@/lib/api/types";
import { chavesForaDaIaDaOrganizacao } from "@/lib/campos/chaves-restritas";
import { converterValorDoCampo, lerCamposDaOrganizacao, type CampoPersonalizado } from "@/lib/campos/campo-pelo-agente";
import { abrirAvisoDeTrocaDeEmail } from "@/lib/contacts/aviso-de-troca-de-email";
import { contactCreateSchema } from "@/lib/schemas/contacts";

import { caudaDaFalhaInterna } from "@/lib/mcp/falha-interna";
import type { McpContext, McpToolDefinition } from "../types";
import { gravarNoContato, valorDoCampoShape, type RecusaDeCampo } from "./campo-personalizado";
import { crmProposeContactField } from "./contacts";

/** Quantos campos numa chamada só. */
const MAX_CAMPOS_POR_CHAMADA = 10;

/** As colunas da ficha que esta ferramenta grava. Nada além disto. */
export const CAMPOS_NATIVOS_EDITAVEIS = ["name", "email"] as const;
type CampoNativo = (typeof CAMPOS_NATIVOS_EDITAVEIS)[number];

/**
 * Dados da ficha que a IA NUNCA altera. A recusa já é a regra (só passa o que
 * está na lista fechada); esta lista existe para a recusa ENSINAR, em vez de
 * dizer "campo inexistente" para um dado que existe e é protegido.
 */
export const CAMPOS_PROTEGIDOS: ReadonlySet<string> = new Set([
  "phone",
  "phone_number",
  "telefone",
  "whatsapp",
  "wa_id",
  "wa_lid",
  "cpf",
  "cnpj",
  "documento",
  "document",
  "document_type",
  "is_blocked",
  "bloqueado",
  "opt_out",
  "ai_opt_out",
  "force_human",
  "is_personal",
  "is_anonymized",
  "owner",
  "owner_user_id",
  "assigned_to",
  "assigned_to_user_id",
  "responsavel",
  "organization_id",
  "tags",
  "etiquetas",
  "consent",
  "consentimento",
  "source",
  "source_metadata",
]);

const validadorNativo: Record<CampoNativo, z.ZodTypeAny> = {
  name: contactCreateSchema.shape.name.unwrap(),
  email: contactCreateSchema.shape.email.unwrap(),
};

const editarShape = {
  campos: z
    .record(z.string().min(1).max(40), valorDoCampoShape)
    .describe(
      "Mapa { campo: valor } com o que o PRÓPRIO cliente informou sobre si nesta conversa. Campos aceitos: " +
        "name (nome), email e os campos personalizados do contato liberados para a IA. Ex.: " +
        "{ \"email\": \"maria@exemplo.com\" }.",
    ),
};

function recusaDeCampo(campo: string, motivo: string, mensagem: string): RecusaDeCampo {
  return { campo, motivo, mensagem };
}

function chavesEditaveis(campos: readonly CampoPersonalizado[], foraDaIa: ReadonlySet<string>): CampoPersonalizado[] {
  return campos.filter(
    (c) =>
      c.entidade === "contato" &&
      c.publico &&
      c.ia_pode_ler !== false &&
      c.type !== "file" &&
      !foraDaIa.has(c.key.toLowerCase()),
  );
}

/** O desfecho de um campo nativo gravado pela escrita da ficha da tela. */
type DesfechoNativo = { ok: true } | { ok: false; conflito: true } | { ok: false; conflito: false; recusa: RecusaDeCampo };

/** Grava UM campo nativo (`name` ou `email`) pelo `patchContactHandler` da tela. */
async function gravarNativo(ctx: McpContext, contato: string, campo: CampoNativo, valor: string): Promise<DesfechoNativo> {
  try {
    await patchContactHandler(
      ctx.supabase,
      { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId },
      contato,
      { [campo]: valor },
    );
    return { ok: true };
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    // 409 de valor repetido (e-mail de outra ficha): quem chama transforma em proposta, com o
    // MESMO desfecho neutro da troca — a tela recebe o id da outra ficha; o modelo nada.
    if (err.status === 409) return { ok: false, conflito: true };
    const [motivo, mensagem] =
      err.status === 403
        ? ["contato_anonimizado", "esse contato exerceu o direito de exclusão de dados; a ficha não pode ser editada."]
        : err.status === 422 || err.status === 400
          ? ["valor_invalido", "o valor não passou na validação do cadastro; confirme com o cliente."]
          : ["indisponivel", "não consegui gravar agora; a ficha ficou como estava." + caudaDaFalhaInterna(ctx, "crm_update_contact", err)];
    return { ok: false, conflito: false, recusa: recusaDeCampo(campo, motivo, mensagem) };
  }
}

/** O desfecho NEUTRO de e-mail que foi para conferência: igual na troca e no e-mail repetido. */
const MENSAGEM_EM_CONFERENCIA =
  "o e-mail foi registrado para a equipe conferir antes de valer; diga ao cliente apenas que a equipe vai conferir o cadastro.";

/**
 * O e-mail que NÃO se grava direto vira PROPOSTA para a equipe, pelo mecanismo que já existe
 * (`crm_propose_contact_field`: `contact_field_proposals` + audit `contact.field_proposed`).
 * Troca de e-mail sem pessoa no meio deixaria quem escreve "meu e-mail é x" ocupar o e-mail de
 * outra pessoa, e a captação, as automações de e-mail e o convite da agenda passariam a mirar a
 * ficha errada.
 */
async function proporEmail(
  ctx: McpContext,
  contato: string,
  valor: string,
): Promise<{ falha: RecusaDeCampo | null; criada: boolean }> {
  const r = (await crmProposeContactField.handler({ contact_id: contato, campo: "email", valor }, ctx)) as {
    proposta_criada?: boolean;
    motivo?: string;
  };
  if (r.proposta_criada === true) return { falha: null, criada: true };
  if (r.motivo === "ja_existe_proposta" || r.motivo === "valor_igual_ao_atual") return { falha: null, criada: false };
  return {
    falha: recusaDeCampo("email", "indisponivel", "não consegui registrar o e-mail agora; não diga que ficou anotado."),
    criada: false,
  };
}

export const crmUpdateContact: McpToolDefinition<typeof editarShape> = {
  name: "crm_update_contact",
  description:
    "Corrige a ficha do cliente DESTA conversa com o que ele mesmo informou sobre si: nome, e-mail e campos " +
    "personalizados do contato liberados para a IA. Só grave o que o cliente disse sobre ele mesmo, nunca " +
    "dados de outra pessoa nem um palpite. Telefone, documento, bloqueio, etiquetas, responsável e " +
    "consentimento não mudam por aqui. Pedido de apagar os dados não é edição: não use esta ferramenta para " +
    "isso. Trocar um e-mail que já está na ficha vai para a equipe conferir (`campos_em_conferencia`). " +
    "O valor substitui o anterior. Só os campos em `campos_gravados` foram gravados; os de " +
    "`campos_nao_gravados` voltam com o motivo.",
  inputSchema: editarShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  // Os valores são dado pessoal: `mcp.tool_called` guarda os NOMES dos campos, não o conteúdo.
  // O par antes/depois que a L-06 pede fica no `contact.updated` da escrita da ficha.
  redigirParaAuditoria: (args) => {
    const campos = args.campos;
    if (!campos || typeof campos !== "object" || Array.isArray(campos)) return { campos: "[redigido]" };
    return { campos: Object.fromEntries(Object.keys(campos).map((k) => [k, "[redigido]"])) };
  },
  handler: async (input, ctx) => comoRecusaReconhecida(await editar(input, ctx)),
};

/**
 * Nada gravado e nada em conferência é RECUSA: leva `permitido: false` (mantendo os campos), o
 * formato que `codigoDaRecusa` reconhece — senão uma confirmação aprovada que a ferramenta recusou
 * ficaria registrada como "ok".
 */
function comoRecusaReconhecida(r: Record<string, unknown>): Record<string, unknown> {
  return r.atualizado === false && r.motivo !== "em_conferencia" ? { permitido: false, ...r } : r;
}

async function editar(input: { campos: Record<string, unknown> }, ctx: McpContext): Promise<Record<string, unknown>> {
  {
    const contato = ctx.contatoDoTurno;
    if (!contato) {
      return {
        atualizado: false,
        motivo: "sem_conversa",
        mensagem: "esta ferramenta só edita a ficha do cliente de uma conversa em atendimento.",
      };
    }
    const entradas = Object.entries(input.campos ?? {});
    if (entradas.length === 0 || entradas.length > MAX_CAMPOS_POR_CHAMADA) {
      return {
        atualizado: false,
        motivo: "quantidade_invalida",
        mensagem: `mande de 1 a ${MAX_CAMPOS_POR_CHAMADA} campos por chamada.`,
      };
    }

    const recusados: RecusaDeCampo[] = [];
    const nativos: Partial<Record<CampoNativo, string>> = {};
    const pedidosPersonalizados: Array<[string, unknown]> = [];
    for (const [chaveDoModelo, bruto] of entradas) {
      const chave = chaveDoModelo.trim().toLowerCase();
      if ((CAMPOS_NATIVOS_EDITAVEIS as readonly string[]).includes(chave)) {
        const nativo = chave as CampoNativo;
        const valor = typeof bruto === "string" ? bruto.trim() : bruto;
        const r = validadorNativo[nativo].safeParse(valor);
        if (!r.success) {
          recusados.push(recusaDeCampo(nativo, "valor_invalido", `o valor de ${nativo} não é válido; confirme com o cliente.`));
        } else {
          nativos[nativo] = r.data as string;
        }
        continue;
      }
      if (CAMPOS_PROTEGIDOS.has(chave)) {
        recusados.push(
          recusaDeCampo(chaveDoModelo, "campo_protegido", `«${chaveDoModelo}» não pode ser alterado pela IA; só a equipe muda esse dado.`),
        );
        continue;
      }
      pedidosPersonalizados.push([chaveDoModelo, bruto]);
    }

    const personalizados: Record<string, unknown> = {};
    if (pedidosPersonalizados.length > 0) {
      const [definicoes, foraDaIa] = await Promise.all([
        lerCamposDaOrganizacao(ctx.supabase, ctx.organizationId),
        chavesForaDaIaDaOrganizacao(ctx.supabase, ctx.organizationId, ctx.requestId),
      ]);
      if (definicoes === null || !foraDaIa.ok) {
        // Falha fechada: sem saber o que é restrito, nenhum campo personalizado é gravado.
        for (const [chave] of pedidosPersonalizados) {
          recusados.push(recusaDeCampo(chave, "indisponivel", "não consegui ler os campos agora; tente de novo."));
        }
      } else {
        const editaveis = chavesEditaveis(definicoes, foraDaIa.chaves);
        const disponiveis = [...CAMPOS_NATIVOS_EDITAVEIS, ...editaveis.map((c) => c.key)].join(", ");
        for (const [chaveDoModelo, bruto] of pedidosPersonalizados) {
          const alvo = chaveDoModelo.trim().toLowerCase();
          const campo = editaveis.find((c) => c.key.toLowerCase() === alvo);
          // Campo restrito, desmarcado para a IA ou de outra entidade responde como não editável,
          // sem rótulo: confirmar que existe já seria revelar o que a IA não lê.
          if (!campo) {
            recusados.push(
              recusaDeCampo(chaveDoModelo, "campo_nao_editavel", `«${chaveDoModelo}» não é um campo que a IA possa editar. Campos editáveis: ${disponiveis}.`),
            );
            continue;
          }
          const convertido = converterValorDoCampo(campo, bruto);
          if (!convertido.ok) {
            recusados.push(recusaDeCampo(campo.key, convertido.motivo, convertido.mensagem));
            continue;
          }
          personalizados[campo.key] = convertido.valor;
        }
      }
    }

    if (Object.keys(nativos).length === 0 && Object.keys(personalizados).length === 0) {
      return comRecusas({ atualizado: false, motivo: "nada_gravado", campos_gravados: [] }, recusados);
    }

    const { data: linha, error } = await ctx.supabase
      .from("contacts")
      .select("id, name, email, is_personal, is_anonymized")
      .eq("organization_id", ctx.organizationId)
      .eq("id", contato)
      .maybeSingle();
    if (error) return { atualizado: false, motivo: "indisponivel", mensagem: "não consegui ler a ficha agora; nada foi gravado." };
    const ficha = linha as { name: string | null; email: string | null; is_personal: boolean | null; is_anonymized: boolean | null } | null;
    if (!ficha) return { atualizado: false, motivo: "contato_nao_encontrado", mensagem: "não encontrei a ficha desta conversa." };
    if (ficha.is_anonymized === true) {
      return {
        atualizado: false,
        motivo: "contato_anonimizado",
        mensagem: "esse contato exerceu o direito de exclusão de dados; a ficha não pode ser editada.",
      };
    }
    if (ficha.is_personal === true) {
      return {
        atualizado: false,
        motivo: "contato_pessoal",
        mensagem: "este contato foi marcado como pessoal — nada se escreve para ele; siga a conversa.",
      };
    }

    // Valor igual ao gravado não escreve (sem audit nem evento à toa).
    const gravadosNativos: string[] = [];
    const emConferencia: string[] = [];
    if (nativos.name !== undefined) {
      if (ficha.name === nativos.name) gravadosNativos.push("name");
      else {
        const d = await gravarNativo(ctx, contato, "name", nativos.name);
        if (d.ok) gravadosNativos.push("name");
        else recusados.push(d.conflito ? recusaDeCampo("name", "indisponivel", "não consegui gravar agora.") : d.recusa);
      }
    }
    if (nativos.email !== undefined) {
      const atual = (ficha.email ?? "").trim();
      if (atual.toLowerCase() === nativos.email.toLowerCase()) {
        gravadosNativos.push("email");
      } else if (atual) {
        // TROCA de e-mail: nunca direto. Proposta para a equipe — e, se a proposta é nova, um item
        // na Central levando à ficha (sem o e-mail; ver `aviso-de-troca-de-email.ts`).
        const { falha, criada } = await proporEmail(ctx, contato, nativos.email);
        if (falha) recusados.push(falha);
        else emConferencia.push("email");
        if (criada) await abrirAvisoDeTrocaDeEmail(ctx.supabase, { organizationId: ctx.organizationId, contactId: contato });
      } else {
        // Ficha SEM e-mail: grava direto; se o e-mail já é de outra ficha (409), proposta —
        // com o MESMO desfecho da troca, para a resposta não dizer se o e-mail existe.
        const d = await gravarNativo(ctx, contato, "email", nativos.email);
        if (d.ok) gravadosNativos.push("email");
        else if (d.conflito) {
          const { falha } = await proporEmail(ctx, contato, nativos.email);
          if (falha) recusados.push(falha);
          else emConferencia.push("email");
        } else recusados.push(d.recusa);
      }
    }

    let gravadosPersonalizados: string[] = [];
    if (Object.keys(personalizados).length > 0) {
      const desfecho = await gravarNoContato(ctx, contato, personalizados);
      if (desfecho.recusados) recusados.push(...desfecho.recusados);
      if (desfecho.gravado) {
        gravadosPersonalizados = Object.keys(desfecho.campos).filter((k) => !recusados.some((r) => r.campo === k));
      } else {
        for (const chave of Object.keys(personalizados)) {
          if (!recusados.some((r) => r.campo === chave)) recusados.push(recusaDeCampo(chave, desfecho.motivo, desfecho.mensagem));
        }
      }
    }

    const gravados = [...gravadosNativos, ...gravadosPersonalizados];
    const conferencia = emConferencia.length > 0
      ? { campos_em_conferencia: emConferencia, mensagem_conferencia: MENSAGEM_EM_CONFERENCIA }
      : {};
    return comRecusas(
      gravados.length > 0
        ? { atualizado: true, campos_gravados: gravados, ...conferencia }
        : { atualizado: false, motivo: emConferencia.length > 0 ? "em_conferencia" : "nada_gravado", campos_gravados: [], ...conferencia },
      recusados,
    );
  }
}

function comRecusas(r: Record<string, unknown>, recusados: RecusaDeCampo[]): Record<string, unknown> {
  return recusados.length > 0
    ? { ...r, campos_nao_gravados: recusados, erro_de_ensino: [...new Set(recusados.map((x) => x.mensagem))].join(" ") }
    : r;
}
