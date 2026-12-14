import { z } from 'zod';
import { variaveisDoModeloSchema } from '@/lib/channels/meta/variaveis-do-fluxo';

import { PRIORIDADES_DA_TAREFA } from '@/lib/tarefas/tipos';
import { ehOpDeData, OPS_DE_DATA } from './condicao-por-data';

import {
  automacaoTriggerConfigSchema,
  crmActionConfigSchema,
  fieldOpConfigSchema,
  fieldRefSchema,
  ramosDoSorteioConfig,
  regrasNovasDeCondicao,
  rotuloDoRamoDoSorteio,
  sorteioConfigSchema,
  type SorteioConfig,
  tpl,
} from '@/lib/automacoes/schemas';
import { httpRequestConfigSchema } from '@/lib/automacoes/http';
import {
  MAX_BOTOES,
  MAX_CORPO_COM_OPCOES,
  MAX_DESCRICAO_DA_LISTA,
  MAX_ITENS_DA_LISTA,
  MAX_ROTULO_DA_LISTA,
  MAX_ROTULO_DO_BOTAO,
} from '@/lib/channels/opcoes-numeradas';
import {
  botaoDaRespostaPrivadaSchema,
  MAX_BOTOES_DA_RESPOSTA_PRIVADA,
  MAX_TEXTO_COM_BOTOES,
} from '@/lib/channels/meta-social/botoes';
export {
  botaoDaRespostaPrivadaSchema,
  MAX_BOTOES_DA_RESPOSTA_PRIVADA,
  MAX_TEXTO_COM_BOTOES,
  MAX_TITULO_DO_BOTAO_DA_RESPOSTA_PRIVADA,
  urlDoBotaoValida,
  type BotaoDaRespostaPrivada,
} from '@/lib/channels/meta-social/botoes';

/**
 * Flow graph schema for the follow-up automation system.
 * Defines types and Zod validators for nodes, edges, and complete graphs.
 */

export const NODE_TYPES = [
  'trigger',
  'wait',
  'condition',
  'ai_classify',
  'match_reply',
  'repeat',
  'collect',
  'skill',
  'action',
  // Lembrete interno (#1540): grava `crm_tasks` e NÃO envia mensagem. É a caixa
  // que advocacia, saúde e serviços regulados precisam — o sistema lembra a
  // equipe, a mensagem sai de uma pessoa.
  'internal_task',
  // #2065: dois tipos de ACAO que não falam com o cliente — o fluxo deixa de
  // só mandar mensagem. `move_lead` move o card para outra etapa (o mesmo
  // escritor de etapa do board/automação), `edit_lead_tag` grava tag no lead
  // (a MESMA `add_tag` do motor de automação). "Disparar campanha" ficou de
  // fora desta fatia e é o passo seguinte da issue.
  'move_lead',
  'edit_lead_tag',
  'end',
  // Blocos das AUTOMAÇÕES (superfície `automacao`, lote 1). Ver `lib/automacoes/schemas.ts`.
  'crm_action',
  'field_op',
  // Blocos de CONVERSA das automações (lote 2): mensagem (com botões ou lista) e pergunta.
  'message',
  'question',
  // Blocos do INSTAGRAM (só automação cujo gatilho é "Comentário no Instagram").
  'instagram_private_reply',
  'instagram_public_reply',
  'instagram_check_follow',
  // Bloco "Requisição HTTP" (lote 4, só automação): chama outro sistema e guarda a resposta.
  'http_request',
  // Bloco "Sorteio" (só automação): divide os contatos entre A e B ao acaso.
  'random_split',
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

/**
 * ---------------------------------------------------------------------------
 * Named branches (graph v2)
 * ---------------------------------------------------------------------------
 * A fan-out node used to collapse N rules into ONE boolean (`condition`) or to
 * address its outputs by a mutable human string (`ai_classify` + `class_match`),
 * so the builder could only ever draw a single source handle and a rename
 * silently detached the edge. v2 gives every output of a node a STABLE ID —
 * the branch — and lets an edge reference `branch_id` instead.
 *
 * The branch belongs to the NODE, never to the edge: replicating the rule
 * inside the edge would duplicate the truth and break on reorder.
 *
 * Every v2 field below is OPTIONAL and every v1 field keeps its exact type, so
 * a graph written by the previous version parses byte-identical (no default is
 * injected, nothing is rewritten) and keeps routing through the v1 conditions.
 * Read the storage shape through `nodeBranches()` — it is the only place that
 * knows which dialect a node speaks.
 */

/** The catch-all output every node has. Spelled `{ type: 'always' }` on the wire — never as a `branch`. */
export const FALLBACK_BRANCH_ID = 'else';
/** `ai_classify` grace timeout expired without a classification. */
export const NO_REPLY_BRANCH_ID = 'no_reply';
/** The two outputs of a `condition` node evaluating its checks together (`branching: 'combined'`). */
export const CONDITION_TRUE_BRANCH_ID = 'true';
export const CONDITION_FALSE_BRANCH_ID = 'false';
/** Saída do `repeat` enquanto ainda faltam voltas. */
export const REPEAT_BODY_BRANCH_ID = 'body';
/** Saída do `repeat` quando o contador chegou a zero. */
export const REPEAT_DONE_BRANCH_ID = 'done';
/**
 * Saída "Erro" dos blocos de efeito (`crm_action`, `field_op`).
 *
 * NÃO entra em `RESERVED_BRANCH_IDS` de propósito: aquela lista recusa o id em
 * ramo DECLARADO pelo usuário, e um grafo já publicado que tenha um ramo
 * chamado `erro` passaria a falhar no parse — o fluxo morreria no meio. Os
 * blocos de efeito não têm ramo declarado, então não há colisão possível.
 */
export const ERROR_BRANCH_ID = 'erro';
/**
 * Saída "Resposta inválida" dos blocos de conversa (`message` com opções,
 * `question`): o contato respondeu, mas a resposta não serviu e as novas
 * tentativas acabaram. Fora de `RESERVED_BRANCH_IDS` pelo mesmo motivo de
 * `ERROR_BRANCH_ID`; a opção declarada do bloco de mensagem recusa os dois
 * (`messageOptionIdSchema`).
 */
export const INVALID_REPLY_BRANCH_ID = 'invalida';
/**
 * Saídas dos blocos do Instagram. Fora de `RESERVED_BRANCH_IDS` pelo mesmo
 * motivo de `ERROR_BRANCH_ID`: estes blocos não têm ramo declarado pelo usuário.
 * "Enviada" é a saída comum (`always`); "Não deu para saber" também, no
 * "Confere se segue".
 */
export const JA_RESPONDIDO_BRANCH_ID = 'ja_respondido';
export const PRAZO_VENCIDO_BRANCH_ID = 'prazo_vencido';
export const SEGUE_BRANCH_ID = 'segue';
export const NAO_SEGUE_BRANCH_ID = 'nao_segue';
/**
 * Saídas do bloco "Sorteio" (`random_split`): A e B, com ids estáveis. Fora de
 * `RESERVED_BRANCH_IDS` pelo mesmo motivo de `ERROR_BRANCH_ID`: o bloco não tem
 * ramo declarado pelo usuário.
 */
export const SORTEIO_A_BRANCH_ID = 'a';
export const SORTEIO_B_BRANCH_ID = 'b';
/**
 * Saída "Sem data" da espera "até a data de um campo do negócio" (lote 6): o
 * campo está vazio, ilegível, ou a data já passou. Fora de `RESERVED_BRANCH_IDS`
 * pelo mesmo motivo de `ERROR_BRANCH_ID`: a espera não tem ramo declarado.
 */
export const SEM_DATA_BRANCH_ID = 'sem_data';
/**
 * O motivo que a execução grava (`cancel_reason`, e o payload do `flow_completed`)
 * quando a espera "até a data de um campo" não achou data futura E a saída
 * "Sem data" não está ligada a nada: a execução termina ali. Texto estável,
 * porque é ele que a linha do tempo reconhece para dizer qual campo faltava.
 */
export const MOTIVO_SEM_DATA_NO_CAMPO = 'Sem data futura no campo da espera';

/** Branch ids the contract owns — a user-declared branch may not claim one. */
export const RESERVED_BRANCH_IDS = [
  FALLBACK_BRANCH_ID,
  NO_REPLY_BRANCH_ID,
  CONDITION_TRUE_BRANCH_ID,
  CONDITION_FALSE_BRANCH_ID,
  REPEAT_BODY_BRANCH_ID,
  REPEAT_DONE_BRANCH_ID,
] as const;

/** Id of a branch the user declared (a check, an AI class) — opaque, stable across renames. */
export const declaredBranchIdSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((id) => !(RESERVED_BRANCH_IDS as readonly string[]).includes(id), {
    message: `branch id is reserved: ${RESERVED_BRANCH_IDS.join(', ')}`,
  });

/** Id an edge may reference. Excludes the fallback, which has exactly one spelling: `{ type: 'always' }`. */
export const edgeBranchIdSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((id) => id !== FALLBACK_BRANCH_ID, {
    message: `the fallback branch "${FALLBACK_BRANCH_ID}" is spelled { type: 'always' } on an edge`,
  });

/** 30 dias: o maior tempo limite de uma espera de resposta (mensagem, "até responder"). */
export const TEMPO_MAXIMO_DE_ESPERA_DE_RESPOSTA_MS = 30 * 24 * 60 * 60_000;
/** 7 dias: o maior tempo limite de uma pergunta. */
export const TEMPO_MAXIMO_DA_PERGUNTA_MS = 7 * 24 * 60 * 60_000;
/** 1 minuto: o menor tempo limite de qualquer espera de resposta. */
export const TEMPO_MINIMO_DE_ESPERA_DE_RESPOSTA_MS = 60_000;

/**
 * O horário em que uma espera fixa pode terminar (`wait.ate_o_horario`).
 *
 * ⚠️ FROUXO AQUI DE PROPÓSITO, como `lead_date.key` mais abaixo: o rascunho é
 * validado só estruturalmente e o painel grava a cada clique. Exigir aqui "fim
 * depois do início" faria o painel recusar o estado intermediário (quem troca
 * 08:00 por 18:00 passa por um horário torto) e a tela mostraria um valor que
 * não foi gravado. Quem exige um horário que dá para obedecer é o publish
 * (`horario_da_espera_invalido` em `validate-publish.ts`).
 */
export const horarioDaEsperaSchema = z.strictObject({
  start: z.string().max(5),
  end: z.string().max(5),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7),
});

/**
 * Wait node configuration schema.
 * Supports two modes:
 * - fixed: absolute wait duration in milliseconds (5 min to 90 days)
 * - smart: adaptive wait with min/max range and optional guidance
 */
export const waitConfigSchema = z
  .discriminatedUnion('mode', [
    z.strictObject({
      mode: z.literal('fixed'),
      duration_ms: z.number().int().min(300_000).max(7_776_000_000),
      /**
       * A espera NÃO é encurtada nem cancelada quando o contato manda mensagem.
       *
       * Existe para a cadência longa — o retorno de manutenção de 28 dias — em
       * que o cliente falar hoje não é motivo para antecipar um toque de daqui a
       * um mês. Sem isto, `lib/followup/reactivity.ts` ou cancela a inscrição
       * (`cancel_on_reply`) ou grava `inbound_woke` e corta o timer: os dois
       * desfechos matam a cadência, e era por isso que a regra de retorno vivia
       * no prompt do agente chamando `crm_schedule_followup`.
       *
       * Só em `fixed`: `smart` é "a IA escolhe dentro de uma faixa", e faixa
       * adaptativa com imunidade é combinação que ninguém pediu. O `strictObject`
       * do outro membro já recusa a chave — vira teste, não código.
       *
       * Em runtime isto vira o status `dormente` da inscrição (quem projeta é o
       * handler do nó, em `node-handlers.ts`), e é o status que tira a inscrição
       * do alcance da reatividade e libera o slot único anti-spam.
       */
      immune_to_reply: z.boolean().optional(),
      /**
       * A espera só TERMINA dentro deste horário (dias + horas, no fuso da
       * organização). Se a duração vencer fora dele — de noite, no domingo —, a
       * espera continua até a próxima abertura. Ver `espera-no-horario.ts`.
       *
       * Opcional: os grafos publicados não têm a chave e seguem válidos byte a
       * byte. Só em `fixed`, como `immune_to_reply`: a espera adaptativa é a IA
       * escolhendo dentro de uma faixa, e o `strictObject` dela recusa a chave.
       */
      ate_o_horario: horarioDaEsperaSchema.optional(),
    }),
    z.strictObject({
      mode: z.literal('smart'),
      min_ms: z.number().int().min(300_000),
      max_ms: z.number().int().max(7_776_000_000),
      guidance: z.string().max(500).optional(),
    }),
    /**
     * Automação (lote 2): espera em SEGUNDOS, de 1 s a 90 dias. (Lote 6: o laço rápido do worker, `lib/automacoes/runner.ts`, a retoma em ~5 s; sem worker, vale o que segue.) O relógio roda
     * de minuto em minuto, então uma espera curta termina no tick seguinte (em
     * até 1 minuto) — a execução não segue no mesmo tick. Só na superfície
     * `automacao` (`validate-publish.ts`); o mínimo de 5 min do `fixed` fica.
     */
    z.strictObject({
      mode: z.literal('delay'),
      duration_s: z.number().int().min(1).max(7_776_000),
      /** Lote 6: só termina dentro do horário (dias + horas, fuso da organização). Opcional. */
      ate_o_horario: horarioDaEsperaSchema.optional(),
    }),
    /**
     * Automação (lote 6): espera "até um dia e horário" — hoje, amanhã, daqui a
     * N dias ou o próximo <dia da semana>, às `time` (HH:MM) no fuso da
     * organização. A conta e a regra de "já passou" moram em
     * `lib/automacoes/plano-de-tempo.ts`. Frouxo como o horário da espera: o
     * rascunho grava a cada clique, e quem exige hora válida e os campos de
     * cada `when` é o publish (`hora_da_espera_invalida`).
     */
    z.strictObject({
      mode: z.literal('until_time'),
      when: z.enum(['today', 'tomorrow', 'in_days', 'next_weekday']),
      days: z.number().int().min(1).max(365).optional(),
      weekday: z.number().int().min(0).max(6).optional(),
      time: z.string().max(5),
      ate_o_horario: horarioDaEsperaSchema.optional(),
    }),
    /**
     * Automação (lote 6): espera "até a data de um campo do negócio"
     * (`crm_leads.custom_fields[field_key]`), `offset_days` depois dela
     * (negativo = antes, 0 = no dia), às `time`. Data vazia, ilegível ou já
     * passada sai por "Sem data" (`SEM_DATA_BRANCH_ID`). A data é lida uma vez,
     * ao entrar na espera.
     */
    z.strictObject({
      mode: z.literal('until_date_field'),
      field_key: z.string().max(60),
      offset_days: z.number().int().min(-3650).max(3650),
      time: z.string().max(5),
      ate_o_horario: horarioDaEsperaSchema.optional(),
    }),
    /**
     * Automação (lote 2): espera até o contato responder, com tempo limite de
     * 1 min a 30 dias. Saídas "Respondeu" e "Sem resposta".
     */
    z.strictObject({
      mode: z.literal('until_reply'),
      timeout_ms: z.number().int().min(60_000).max(TEMPO_MAXIMO_DE_ESPERA_DE_RESPOSTA_MS),
    }),
  ])
  .refine((c) => c.mode !== 'smart' || c.min_ms <= c.max_ms, {
    message: 'min_ms must be <= max_ms',
    path: ['min_ms'],
  });

export type WaitConfig = z.infer<typeof waitConfigSchema>;

/** O MAIOR tempo que uma espera pode segurar o contato (fixo, máximo do adaptativo, segundos ou tempo limite). */
export function duracaoMaximaDaEspera(config: WaitConfig): number {
  switch (config.mode) {
    case 'fixed':
      return config.duration_ms;
    case 'smart':
      return config.max_ms;
    case 'delay':
      return config.duration_s * 1000;
    case 'until_reply':
      return config.timeout_ms;
    // O teto de uma estadia: o dia mais distante que cada opção alcança (com a
    // folga de um dia do horário). Para a data do campo, 90 dias para a data
    // estar à frente (o teto das demais esperas) MAIS o deslocamento para depois
    // dela, que o schema aceita até 3650 dias: um teto fixo de 90 dias mentiria
    // para "30 dias depois da data". O deslocamento para antes não aumenta a espera.
    case 'until_time':
      return config.when === 'today'
        ? 86_400_000
        : config.when === 'tomorrow'
          ? 2 * 86_400_000
          : config.when === 'in_days'
            ? ((config.days ?? 1) + 1) * 86_400_000
            : 8 * 86_400_000;
    case 'until_date_field':
      return 7_776_000_000 + Math.max(config.offset_days, 0) * 86_400_000;
  }
}

/** O MENOR tempo que uma espera segura o contato (a "até responder" pode acabar com a resposta). */
export function duracaoMinimaDaEspera(config: WaitConfig): number {
  switch (config.mode) {
    case 'fixed':
      return config.duration_ms;
    case 'smart':
      return config.min_ms;
    case 'delay':
      return config.duration_s * 1000;
    case 'until_reply':
      return config.timeout_ms;
    // O MENOR tempo ENTRE UMA VOLTA DO CICLO E A SEGUINTE (é o que o publish
    // pergunta: "quebra o ciclo?"). Depois de acordar às HH:MM, a próxima volta
    // entra na espera já com o relógio em HH:MM ou depois (`instanteAteODia`):
    //  - "amanhã" e "daqui a N dias" caem no dia seguinte (ou além): ao menos
    //    24 h, menos a hora que o horário de verão pode comer (23 h de folga);
    //  - "próximo <dia>" no instante exato do horário NÃO é hoje (`candidato >
    //    agora` é estrito): vai para +7 dias, ao menos 6 dias e 23 h.
    // "Hoje" que já passou e a data do campo (vazia ou passada sai por "Sem data"
    // na hora) seguem na hora: não quebram ciclo.
    case 'until_time':
      return config.when === 'today'
        ? 0
        : config.when === 'next_weekday'
          ? 7 * 86_400_000 - 3_600_000
          : Math.max(config.when === 'in_days' ? (config.days ?? 1) : 1, 1) * 86_400_000 - 3_600_000;
    case 'until_date_field':
      return 0;
  }
}

/** A declared output of an `ai_classify` node: opaque id + the class name the LLM is asked to pick. */
export const aiClassBranchSchema = z.strictObject({
  id: declaredBranchIdSchema,
  label: z.string().min(1).max(40),
});

export type AiClassBranch = z.infer<typeof aiClassBranchSchema>;

/** Declared output of a `match_reply` node: opaque id + the text rule (no LLM). */
export const matchReplyBranchSchema = z.strictObject({
  id: declaredBranchIdSchema,
  label: z.string().min(1).max(40),
  op: z.enum(['eq', 'contains']),
  pattern: z.string().min(1).max(200),
});

export type MatchReplyBranch = z.infer<typeof matchReplyBranchSchema>;

/**
 * Where to write the contact's reply. `{{volta}}` in a custom key is replaced
 * with the current `repeat` index when the node sits inside a loop.
 */
export const replySaveToSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('contact_name') }),
  z.strictObject({
    kind: z.literal('lead_custom'),
    key: z
      .string()
      .min(1)
      .max(60)
      .regex(/^[a-z][a-z0-9_{}]*$/i, 'Use letras, números, underscore ou {{volta}}'),
  }),
]);
export type ReplySaveTo = z.infer<typeof replySaveToSchema>;

/** O que fazer quando o destino de `save_to` já tem valor (captação, ficha…). */
export const ifExistsSchema = z.enum(["skip", "overwrite", "confirm"]);
export type IfExists = z.infer<typeof ifExistsSchema>;

/**
 * Text-match node: parks in `waiting_reply` like `ai_classify`, then routes on
 * the last inbound body without calling a model. v2 `branches` only.
 */
export const matchReplyConfigSchema = z
  .strictObject({
    branches: z.array(matchReplyBranchSchema).min(1).max(8),
    grace_timeout_ms: z.number().int().min(900_000),
    save_to: replySaveToSchema.optional(),
    if_exists: ifExistsSchema.optional(),
  })
  .refine((c) => new Set(c.branches.map((b) => b.id)).size === c.branches.length, {
    message: "branches[].id must be unique within the node",
    path: ["branches"],
  });

/**
 * Repete o caminho `body` N vezes, onde N vem da última resposta do contato
 * (um número, ou palavras tipo "nenhum"/"dois"), limitado por `max_count`.
 * Estado mora nos eventos do enrollment — voltar ao nó não relê a resposta.
 */
export const repeatConfigSchema = z.strictObject({
  max_count: z.number().int().min(1).max(20),
});

/**
 * AI classification node configuration.
 * Classifies incoming messages into one of several predefined classes.
 *
 * `branches` (v2) is the source of truth for identity AND label; `classes`
 * stays the ordered class vocabulary the engine hands the LLM
 * (`engine.ts` buildClassifyPayload) and is a validated projection of it — the
 * refine below rejects any graph where the two drift, so the mirror cannot rot.
 * A node without `branches` is a v1 node: the class string is its own branch id
 * (which is exactly the rename bug — v1 nodes keep the old behaviour until the
 * builder migrates them, they just don't get stable ids for free).
 */
export const aiClassifyConfigSchema = z
  .strictObject({
    classes: z
      .array(z.string().min(1).max(40))
      .min(1)
      .max(8),
    branches: z.array(aiClassBranchSchema).min(1).max(8).optional(),
    grace_timeout_ms: z.number().int().min(900_000), // 15 min minimum
    target: z.enum(['last_reply', 'summary']).default('last_reply'),
    hint: z.string().max(500).optional(),
  })
  .refine((c) => !c.branches || new Set(c.branches.map((b) => b.id)).size === c.branches.length, {
    message: 'branches[].id must be unique within the node',
    path: ['branches'],
  })
  .refine(
    (c) =>
      !c.branches ||
      (c.branches.length === c.classes.length &&
        c.branches.every((b, i) => b.label === c.classes[i])),
    {
      message: 'classes must mirror branches[].label in the same order (branches is the source of truth)',
      path: ['classes'],
    }
  );

/**
 * Action node configuration schema.
 * - text: send this body as-is (no model)
 * - ai_message: generate a message using AI with a prompt hint
 * - template: send a canned message from Ajustes → Modelos
 */
export const actionConfigSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('text'),
    body: z.string().min(1).max(4000),
    /**
     * #2734 — MÍDIA OPCIONAL (imagem, vídeo, áudio ou documento, #2972) por URL.
     * Presente, o `body` vira a
     * LEGENDA. Opcional de propósito: os grafos publicados não têm a chave e
     * continuam válidos byte a byte (o `strictObject` só recusa o que ELE não
     * conhece; um campo novo e opcional é aceito pelos antigos).
     */
    media_url: z.string().url().max(2000).optional(),
    /**
     * #5277 (item 1) — A MÍDIA DO PASSO ENVIADA PELA TELA, guardada como CAMINHO
     * do bucket privado (`{org}/followups/<uuid>.<ext>`), não como URL: uma URL
     * assinada morreria durante a espera de dias do follow-up. Quem assina é o
     * envio (`resolverMidiaDoPasso`), com a service role. Opcional e ADITIVO: os
     * grafos publicados só têm `media_url` e continuam válidos byte a byte — e,
     * quando as duas chaves existem, o caminho vence (quem subiu um arquivo está
     * trocando o anexo).
     */
    media_storage_path: z.string().min(1).max(500).optional(),
    /**
     * #5277 (item 1) — o nome ORIGINAL do arquivo subido, só para a tela mostrar
     * "tabela-de-precos.pdf" em vez do uuid do bucket. Não vai para o envio.
     */
    media_name: z.string().trim().min(1).max(200).optional(),
  }),
  z.strictObject({
    mode: z.literal('ai_message'),
    prompt_hint: z.string().min(1).max(1000),
    fallback_template_id: z.string().uuid().optional(),
  }),
  z.strictObject({
    mode: z.literal('template'),
    template_id: z.string().uuid(),
    /**
     * De onde sai cada variável (`{{1}}`, `{{2}}`…) de um modelo APROVADO:
     * nome do contato ou campo do negócio, resolvido na hora do envio
     * (`lib/channels/meta/variaveis-do-fluxo.ts`). Ausente = modelo sem variável.
     */
    template_values: variaveisDoModeloSchema.optional(),
  }),
]);

/**
 * Internal task node configuration (#1540) — os MESMOS campos da ação de
 * automação `create_task`, de propósito: as duas portas criam a mesma tarefa,
 * e campos diferentes virariam duas telas ensinando duas verdades.
 *
 * `atribuir_a` é nominal (`dono_do_lead`) porque o fluxo é publicado sem saber
 * quem vai atender amanhã — o dono muda, o fluxo não.
 */
export const internalTaskConfigSchema = z.strictObject({
  /** Título com `{{lead.title}}` e `{{contact.name}}`. */
  titulo: z.string().min(1).max(200),
  /** De quantos dias o prazo cai a partir do disparo. */
  vence_em_dias: z.number().int().min(0).max(365),
  atribuir_a: z.union([
    z.literal('dono_do_lead'),
    z.strictObject({ usuario_id: z.string().uuid() }),
  ]),
  prioridade: z.enum(PRIORIDADES_DA_TAREFA),
});

/**
 * Nó `move_lead` (#2065) — mover o card para outra etapa do MESMO funil.
 *
 * Só a etapa, sem `pipeline_id`: quem escolhe o destino é o SELETOR de etapas
 * da tela, e quem RECUSA troca de funil é a casa — `moveLeadHandler`
 * (`app/api/v1/leads/_handler`) devolve `pipeline_immutable_use_clone` quando a
 * etapa não é do funil do lead, a mesma régua do board, das automações e da
 * tool MCP. Repetir aqui a pergunta de funil seria uma segunda régua para a
 * mesma regra.
 *
 * `stage_id` aceita vazio porque o rascunho é validado SÓ estruturalmente
 * (`flowGraphSchema`) e o nó nasce sem destino — quem exige etapa escolhida é o
 * `validate-publish` (`etapa_destino_ausente`), como a condição com regra em
 * branco.
 *
 * `lost_reason` é opcional para não invalidar grafo já publicado: quem montou
 * o fluxo antes desta régua continua válido, e quem publica com destino em
 * etapa de perda precisa preenchê-lo (`motivo_da_perda_ausente`).
 */
export const moveLeadConfigSchema = z.strictObject({
  stage_id: z.string().max(64),
  lost_reason: z.string().max(500).optional(),
});

/**
 * Nó `edit_lead_tag` (#2065) — grava tag no lead, o merge idempotente da ação
 * `add_tag` do motor de automação (`lib/automation/actions/add-tag.ts`), com os
 * MESMOS limites do schema de webhook (`lib/schemas/webhooks.ts`): até 10 tags
 * de até 60 caracteres.
 *
 * Lista vazia é rascunho em construção (mesma degradação do `stage_id`); o
 * publish recusa (`tag_ausente`) — um nó que não grava nada não pode ser
 * publicado como se gravasse.
 */
export const editLeadTagConfigSchema = z.strictObject({
  tags: z
    .array(z.string().max(60, "Tag muito longa: máximo de 60 caracteres."))
    .max(10, "No máximo 10 tags por caixa."),
});

/**
 * One rule of a `condition` node. In `branching: 'per_check'` it IS a branch,
 * so it carries the stable id an edge references and the label the handle shows
 * — identity lives on the rule itself, never in a parallel array that would
 * desync the moment the user reorders the rules.
 */
export const legacyConditionCheckSchema = z
  .strictObject({
    id: declaredBranchIdSchema.optional(),
    label: z.string().min(1).max(60).optional(),
    field: z.enum([
      'lead_stage',
      'tag',
      'steps_taken',
      'last_outcome',
      // Data relativa sobre um campo personalizado do negócio — ver
      // `condicao-por-data.ts`. É o que permite perguntar "o período de teste
      // terminou?", que nenhum dos quatro campos acima alcança.
      'lead_date',
      // O motivo da PERDA do negócio — ver `node-handlers.ts` → `evaluateCheck`. Comparado pela
      // chave do motivo (`chaveDoMotivoDePerda`), nunca pelo texto digitado.
      'lost_reason',
      /**
       * A tarefa que ESTE fluxo criou (#5345): `key` é o id do nó
       * `internal_task` e o valor é `sim` | `nao` — "a tarefa foi concluída?".
       * `sim` = status `done`; `nao` = a tarefa existe e não foi concluída
       * (pendente, em andamento ou cancelada). Sem tarefa — o nó nunca rodou,
       * negócio sem responsável (`sem_dono`), tarefa ou execução apagada — a
       * regra é FALSO nos dois casos, e FALSO segue a saída «Não» da condição
       * (um envio ali sai mesmo assim; o publish avisa). Ver
       * `node-handlers.ts` → `evaluateCheck`.
       */
      'task_status',
    ]),
    op: z.enum(['eq', 'neq', 'gte', 'lte', 'contains', ...OPS_DE_DATA]),
    value: z.union([z.string(), z.number()]),
    /**
     * A chave em `crm_leads.custom_fields` que a regra lê (ex.: `fim_teste`),
     * ou, em `task_status`, o id do nó `internal_task` cuja tarefa a regra
     * consulta. Para os dois é OBRIGATÓRIA no PUBLISH: regra de data sem campo
     * não tem o que comparar, e regra de tarefa sem nó não tem QUAL tarefa
     * perguntar — as duas responderiam sempre `false` sem dizer por quê. Aqui,
     * no rascunho, a chave VAZIA passa — ver o aviso logo abaixo.
     */
    key: z.string().max(60, 'Nome do campo muito longo: máximo de 60 caracteres.').optional(),
  })
  // ⚠️ `key` VAZIA PASSA AQUI, de propósito, e isso foi achado pela prova de
  // tela. O rascunho é validado SÓ estruturalmente — a mesma razão pela qual
  // `move_lead.stage_id` e `edit_lead_tag.tags` aceitam vazio: quem escolhe o
  // campo de data ainda não digitou o nome dele, e o painel grava a cada
  // tecla (`commit` → `safeParse`). Exigir a chave aqui fazia aparecer um erro
  // no instante em que a pessoa escolhia «Data de um campo do negócio», antes
  // de ela ter chance de preencher — e a regra nem era persistida, então o nó
  // continuava com a regra ANTERIOR enquanto a tela mostrava a nova.
  //
  // Quem exige é o publish (`campo_de_data_ausente` em `validate-publish.ts`),
  // como exige etapa de destino e tag. O mesmo vale para o prazo: limpar o
  // campo para redigitar passa por um valor vazio, e o publish é que recusa
  // (`check_value_not_number`).
  .refine((c) => c.field !== 'lead_date' || ehOpDeData(c.op), {
    message: `uma regra de data usa ${OPS_DE_DATA.join(' ou ')}`,
    path: ['op'],
  })
  .refine((c) => c.field === 'lead_date' || !ehOpDeData(c.op), {
    message: 'passou_ha e falta_para existem só para regra de data',
    path: ['op'],
  })
  // Tarefa se responde com sim/não por IGUALDADE (`eq` + `sim`|`nao`, o mesmo
  // formato do oficial): `contains`/`gte`/`lte`/`neq` sobre o status nunca
  // casariam, e uma regra que nunca casa é o defeito que a tela não mostra.
  .refine((c) => c.field !== 'task_status' || c.op === 'eq', {
    message: 'a tarefa do fluxo se responde com “foi concluída” ou “não foi concluída”',
    path: ['op'],
  });
export type LegacyConditionCheck = z.infer<typeof legacyConditionCheckSchema>;

/**
 * As regras das AUTOMAÇÕES (lote 1), discriminadas por `kind`: campo padrão ou
 * personalizado, tag, etapa, negócio aberto no funil, negócio existe, situação
 * do negócio. Uma regra legada não tem `kind` — é assim que as duas famílias se
 * separam (`ehRegraNova`). O publish só aceita regra nova na superfície
 * `automacao` (`validate-publish.ts`).
 */
const identidadeDoRamo = {
  id: declaredBranchIdSchema.optional(),
  label: z.string().min(1).max(60).optional(),
};
export const novaConditionCheckSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...identidadeDoRamo, ...regrasNovasDeCondicao.field }),
  z.strictObject({ ...identidadeDoRamo, ...regrasNovasDeCondicao.tag }),
  z.strictObject({ ...identidadeDoRamo, ...regrasNovasDeCondicao.stage }),
  z.strictObject({ ...identidadeDoRamo, ...regrasNovasDeCondicao.open_deal_in_pipeline }),
  z.strictObject({ ...identidadeDoRamo, ...regrasNovasDeCondicao.deal_exists }),
  z.strictObject({ ...identidadeDoRamo, ...regrasNovasDeCondicao.deal_status }),
  z.strictObject({ ...identidadeDoRamo, ...regrasNovasDeCondicao.lost_reason }),
  z.strictObject({ ...identidadeDoRamo, ...regrasNovasDeCondicao.business_hours }),
  z.strictObject({ ...identidadeDoRamo, ...regrasNovasDeCondicao.window_open }),
  z.strictObject({ ...identidadeDoRamo, ...regrasNovasDeCondicao.carteira }),
]);
export type NovaConditionCheck = z.infer<typeof novaConditionCheckSchema>;

export const conditionCheckSchema = z.union([legacyConditionCheckSchema, novaConditionCheckSchema]);

/** Regra das automações (tem `kind`) — e não uma das quatro legadas dos follow-ups. */
export function ehRegraNova(check: ConditionCheck): check is NovaConditionCheck {
  return 'kind' in check;
}

export type ConditionCheck = z.infer<typeof conditionCheckSchema>;

/**
 * Condition node configuration.
 * Evaluates multiple checks against lead state using boolean logic.
 *
 * `branching` picks how the checks reach the canvas:
 * - `combined` (also: absent — every published v1 flow) — `combinator` folds the
 *   checks into one boolean and the node has the two fixed outputs Sim/Não.
 * - `per_check` — one output per rule, plus the mandatory fallback. `combinator`
 *   is not consulted in this mode (a rule no longer votes, it routes).
 */
export const conditionConfigSchema = z
  .strictObject({
    combinator: z.enum(['and', 'or']).default('and'),
    branching: z.enum(['combined', 'per_check']).optional(),
    checks: z.array(conditionCheckSchema).min(1).max(10),
  })
  .refine(
    (c) => {
      const ids = c.checks.flatMap((chk) => (chk.id === undefined ? [] : [chk.id]));
      return new Set(ids).size === ids.length;
    },
    { message: 'checks[].id must be unique within the node', path: ['checks'] }
  )
  .refine((c) => c.branching !== 'per_check' || c.checks.every((chk) => chk.id !== undefined), {
    message: "branching 'per_check' requires an id on every check — it is what the edge references",
    path: ['checks'],
  });

/**
 * Collect node (`collect`) — uma pergunta do fluxo de ATENDIMENTO.
 *
 * O nó NÃO envia nada sozinho: ele declara o CAMPO que precisa ser preenchido
 * (chave, rótulo, tipo) e o executor in-turn injeta a pergunta no contexto do
 * agente. Quando o valor entra (`flow_collect`, extrator ou resposta do cliente),
 * o campo deixa de ser pendente e o fluxo avança. `key` casa 1:1 com
 * `contact_flow_data.field_key` (migration 0236) — a regex espelha o CHECK do
 * banco (minúsculas, começa com letra).
 */
/**
 * `cpf` (PR 2 do port): o número confere pelo dígito verificador (mod-11 da
 * Receita) antes de ser aceito — na prova prática, um CPF com dígito errado foi
 * gravado como resposta porque o campo era "Número".
 */
export const contactFlowFieldTypeSchema = z.enum(['text', 'number', 'date', 'boolean', 'select', 'cpf']);
export type ContactFlowFieldType = z.infer<typeof contactFlowFieldTypeSchema>;

export const collectConfigSchema = z
  .strictObject({
    key: z
      .string()
      .min(1)
      .max(60)
      .regex(/^[a-z][a-z0-9_]*$/, 'Use letras minúsculas, números e underscore'),
    label: z.string().min(1).max(80),
    type: contactFlowFieldTypeSchema.default('text'),
    required: z.boolean().default(true),
    /**
     * Permite o cliente CORRIGIR o dado a qualquer momento: com `true` (padrão),
     * uma nova informação sobrescreve a anterior. Com `false`, o primeiro valor
     * fica travado.
     */
    permite_correcao: z.boolean().default(true),
    options: z.array(z.string().min(1).max(80)).max(20).optional(),
    /** Texto sugerido da pergunta; o agente pode reescrever (checklist guiado pela IA). */
    question: z.string().max(400).optional(),
    /**
     * ONDE A RESPOSTA É GRAVADA (#3363): `contato` em `contacts.custom_fields`
     * (o caminho de sempre) ou `negocio` no card aberto do contato
     * (`crm_leads.custom_fields`) — que é o que o card da tela, os campos
     * obrigatórios da etapa do funil e as automações por data do funil leem.
     *
     * A AUSÊNCIA é `contato`, e é o que todo grafo existente tem: sem `.default()`
     * de propósito (a mesma escolha do `escopo` do #2791, com o padrão invertido
     * — aqui o comportamento legado é o contato). Sem default, `safeParse` devolve
     * o grafo byte a byte e editar uma pergunta não reescreve a chave à toa.
     *
     * Com `negocio`, a régua "já respondido não se repergunta" vale só DENTRO do
     * negócio atual: o valor é lido do card, então um novo negócio pergunta de
     * novo. Um contato sem card aberto não tem onde gravar — a pergunta segue
     * pendente até o teto de tentativas.
     */
    destino: z.enum(['contato', 'negocio']).optional(),
  })
  .refine((c) => c.type !== 'select' || (c.options?.length ?? 0) > 0, {
    message: 'tipo "select" exige ao menos uma opção',
    path: ['options'],
  });

/** O destino da gravação de UMA pergunta (#3363) — ausência no grafo = `contato`. */
export type DestinoDaResposta = NonNullable<z.infer<typeof collectConfigSchema>['destino']>;

/**
 * Skill node (`skill`) — puxa uma skill instalada em paralelo ao passo do fluxo.
 * Ao entrar no nó, o executor in-turn inclui o corpo da skill no contexto do
 * turno (união com o matcher por keyword). O nome é validado contra as skills
 * instaladas no executor, não aqui (o grafo é portável entre organizações).
 */
export const skillConfigSchema = z.strictObject({
  skill_name: z.string().min(1).max(80),
});

/**
 * Ação ao finalizar um fluxo de atendimento — "quando finaliza, chama qual skill
 * ou manda pra IA". Opcional para não quebrar grafos existentes; ausente = `nada`
 * (comportamento anterior).
 */
export const endFinishSchema = z.discriminatedUnion('tipo', [
  z.strictObject({ tipo: z.literal('nada') }),
  z.strictObject({ tipo: z.literal('ia'), prompt: z.string().max(1000).optional() }),
  z.strictObject({ tipo: z.literal('skill'), skill_name: z.string().min(1).max(80) }),
  /**
   * Encadeia a venda: ao concluir, o motor inicia OUTRO fluxo de atendimento
   * (`fluxo` = id do `followup_flow_pointers`). A síntese do fluxo concluído
   * (`completion_note`) entra no contexto do próximo. O id é validado em runtime
   * contra os fluxos instalados da organização (o grafo é portável) — como
   * `skill_name`. Autoencadeamento (fluxo → ele mesmo) é ignorado pelo motor.
   */
  z.strictObject({ tipo: z.literal('proximo_fluxo'), fluxo: z.string().min(1).max(80) }),
]);
export type EndFinish = z.infer<typeof endFinishSchema>;

/**
 * End node configuration.
 * Marks the conclusion of a flow with an outcome.
 */
export const endConfigSchema = z.strictObject({
  outcome: z.enum(['converted', 'exhausted', 'custom']),
  note: z.string().max(200).optional(),
  ao_finalizar: endFinishSchema.optional(),
});

// ---------------------------------------------------------------------------
// Blocos de CONVERSA das automações (lote 2): `message` e `question`
// ---------------------------------------------------------------------------

/**
 * Id de uma opção do bloco de mensagem. É o id do RAMO (a aresta o referencia)
 * e o id que vai à plataforma oficial no botão/lista — a resposta nativa volta
 * com ele em `metadata.reply.id`. Não pode tomar um id que o contrato já usa.
 */
export const messageOptionIdSchema = declaredBranchIdSchema.refine(
  (id) => id !== ERROR_BRANCH_ID && id !== INVALID_REPLY_BRANCH_ID,
  { message: `branch id is reserved: ${ERROR_BRANCH_ID}, ${INVALID_REPLY_BRANCH_ID}` },
);

/** Opções do bloco de mensagem: até 3 botões ou uma lista de até 10 itens (os limites da plataforma oficial). */
export const messageOptionsSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('buttons'),
    items: z
      .array(z.strictObject({ id: messageOptionIdSchema, label: z.string().trim().min(1).max(MAX_ROTULO_DO_BOTAO) }))
      .min(1)
      .max(MAX_BOTOES),
  }),
  z.strictObject({
    kind: z.literal('list'),
    button_label: z.string().trim().min(1).max(MAX_ROTULO_DO_BOTAO),
    items: z
      .array(
        z.strictObject({
          id: messageOptionIdSchema,
          label: z.string().trim().min(1).max(MAX_ROTULO_DA_LISTA),
          description: z.string().trim().min(1).max(MAX_DESCRICAO_DA_LISTA).optional(),
        }),
      )
      .min(1)
      .max(MAX_ITENS_DA_LISTA),
  }),
]);
export type MessageOptions = z.infer<typeof messageOptionsSchema>;

/** O destino da resposta: um campo que o bloco pode escrever (variável é só leitura). */
const destinoDaResposta = fieldRefSchema.refine((ref) => ref.scope !== 'var', {
  message: 'variável é só leitura',
});

/** Resposta que não serviu: o texto da nova tentativa (ausente = repete a mensagem) e quantas vezes tentar. */
export const invalidReplySchema = z.strictObject({
  message: tpl(1000).min(1).optional(),
  attempts: z.number().int().min(0).max(3),
});

/**
 * Bloco de MENSAGEM (só automação). Texto com variáveis `{{...}}`, e opções
 * opcionais: com opções, a execução espera a escolha (em até 1 minuto depois da
 * resposta, pelo relógio) e sai por um caminho por opção, "Sem resposta",
 * "Resposta inválida" ou "Erro"; sem opções, sai por "Concluído" ou "Erro".
 */
/**
 * "Conexão" dos blocos Mensagem e Pergunta (régua DataCrazy): por qual conexão
 * da organização o bloco envia. Ausente = "a conexão dos blocos anteriores"
 * (`vars.conversa_ativa`), senão a regra de sempre (`conversaDoEnvio`).
 */
const conexaoDoBloco = z.string().uuid();

export const messageConfigSchema = z
  .strictObject({
    channel_session_id: conexaoDoBloco.optional(),
    body: tpl(4000).min(1),
    options: messageOptionsSchema.optional(),
    /** Quanto esperar a escolha. Obrigatório com opções. */
    reply_timeout_ms: z
      .number()
      .int()
      .min(TEMPO_MINIMO_DE_ESPERA_DE_RESPOSTA_MS)
      .max(TEMPO_MAXIMO_DE_ESPERA_DE_RESPOSTA_MS)
      .optional(),
    invalid_reply: invalidReplySchema.optional(),
    /** Onde gravar o RÓTULO da opção escolhida. */
    save_to: destinoDaResposta.optional(),
  })
  .refine((c) => !c.options || c.reply_timeout_ms !== undefined, {
    message: 'mensagem com opções precisa do tempo de espera da resposta',
    path: ['reply_timeout_ms'],
  })
  .refine((c) => !c.options || new Set(c.options.items.map((i) => i.id)).size === c.options.items.length, {
    message: 'options.items[].id must be unique within the node',
    path: ['options'],
  })
  .refine((c) => !c.options || c.body.length <= MAX_CORPO_COM_OPCOES, {
    message: `mensagem com opções tem no máximo ${MAX_CORPO_COM_OPCOES} caracteres`,
    path: ['body'],
  })
  .refine((c) => c.options !== undefined || (c.save_to === undefined && c.invalid_reply === undefined), {
    message: 'sem opções, a mensagem não espera resposta: tire "salvar escolha" e "resposta inválida"',
    path: ['options'],
  });
export type MessageConfig = z.infer<typeof messageConfigSchema>;

/** Como a resposta de uma pergunta é conferida antes de ser gravada. */
export const QUESTION_VALIDATIONS = ['text', 'phone', 'email', 'number', 'cpf', 'date'] as const;
export type QuestionValidation = (typeof QUESTION_VALIDATIONS)[number];

/**
 * Bloco de PERGUNTA (só automação): envia a pergunta, espera a resposta,
 * confere pelo tipo e grava no campo. Saídas: "Respondeu" (válida e gravada),
 * "Resposta inválida" (tentativas esgotadas), "Sem resposta" e "Erro".
 */
export const questionConfigSchema = z.strictObject({
  channel_session_id: conexaoDoBloco.optional(),
  question: tpl(1000).min(1),
  save_to: destinoDaResposta,
  validation: z.enum(QUESTION_VALIDATIONS),
  timeout_ms: z.number().int().min(TEMPO_MINIMO_DE_ESPERA_DE_RESPOSTA_MS).max(TEMPO_MAXIMO_DA_PERGUNTA_MS),
  /** Novas tentativas depois de uma resposta inválida (0 = a primeira inválida já sai por "Resposta inválida"). */
  retries: z.number().int().min(0).max(5),
  /** Texto da nova tentativa; ausente = repete a pergunta. */
  retry_message: tpl(1000).min(1).optional(),
  /** Enviada quando o tempo acaba sem resposta, antes de sair por "Sem resposta". */
  timeout_message: tpl(1000).min(1).optional(),
});
export type QuestionConfig = z.infer<typeof questionConfigSchema>;

// ---------------------------------------------------------------------------
// Blocos do INSTAGRAM (comentários): responder em privado, em público, conferir follow
// ---------------------------------------------------------------------------

/** Teto do texto de uma resposta a comentário (o canal confere em bytes UTF-8 depois de renderizar). */
export const MAX_TEXTO_DA_RESPOSTA_AO_COMENTARIO = 1000;

/** "Responder em privado" (Direct) e "Responder no comentário" (público): o texto, com variáveis. */
export const instagramReplyConfigSchema = z.strictObject({
  text: tpl(MAX_TEXTO_DA_RESPOSTA_AO_COMENTARIO).min(1),
});
export type InstagramReplyConfig = z.infer<typeof instagramReplyConfigSchema>;


/**
 * "Responder em privado": o texto e, opcional, até 3 botões. Grafo antigo (sem
 * `botoes`) continua válido. Com botões, o texto cabe em 640 caracteres (o teto
 * do modelo de botões); sem botões, vale o teto de sempre.
 */
export const instagramPrivateReplyConfigSchema = instagramReplyConfigSchema
  .extend({
    botoes: z.array(botaoDaRespostaPrivadaSchema).max(MAX_BOTOES_DA_RESPOSTA_PRIVADA).optional(),
  })
  .superRefine((c, ctx) => {
    const botoes = c.botoes ?? [];
    if (botoes.length === 0) return;
    if (c.text.length > MAX_TEXTO_COM_BOTOES) {
      ctx.addIssue({ code: 'custom', path: ['text'], message: 'texto_longo_para_botoes' });
    }
    const vistos = new Set<string>();
    botoes.forEach((b, i) => {
      const chave = b.titulo.toLocaleLowerCase('pt-BR');
      if (vistos.has(chave)) {
        ctx.addIssue({ code: 'custom', path: ['botoes', i, 'titulo'], message: 'botao_repetido' });
      }
      vistos.add(chave);
    });
  });
export type InstagramPrivateReplyConfig = z.infer<typeof instagramPrivateReplyConfigSchema>;

/** Versões extras da resposta pública (além do `text`): no total, até 10 versões sorteadas. */
export const MAX_VERSOES_EXTRAS_DA_RESPOSTA_PUBLICA = 9;

/** "Responder no comentário": o texto principal + versões extras; a cada execução uma é sorteada. */
export const instagramPublicReplyConfigSchema = instagramReplyConfigSchema.extend({
  // Versão vazia é aceita (o editor cria a caixa antes de a pessoa escrever) e nunca é sorteada.
  variations: z
    .array(tpl(MAX_TEXTO_DA_RESPOSTA_AO_COMENTARIO))
    .max(MAX_VERSOES_EXTRAS_DA_RESPOSTA_PUBLICA)
    .optional(),
});
export type InstagramPublicReplyConfig = z.infer<typeof instagramPublicReplyConfigSchema>;

/** "Confere se segue": sem configuração (usa a conta e o autor do comentário do gatilho). */
export const instagramCheckFollowConfigSchema = z.strictObject({});

/**
 * Flow node schema — discriminated union based on node type.
 * Each node type has its specific config schema.
 */
export const flowNodeSchema = z.discriminatedUnion('type', [
  // Trigger node: entry point, no config
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('trigger'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    // `{}` nos follow-ups (o disparo mora em `pointer.trigger_config`); nas
    // automações, os gatilhos moram no próprio grafo — vários por fluxo.
    config: z.union([z.strictObject({}), automacaoTriggerConfigSchema]),
  }),
  // Wait node: pauses flow for a duration
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('wait'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: waitConfigSchema,
  }),
  // Condition node: branches flow based on criteria
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('condition'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: conditionConfigSchema,
  }),
  // AI Classify node: classifies messages
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('ai_classify'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: aiClassifyConfigSchema,
  }),
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('match_reply'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: matchReplyConfigSchema,
  }),
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('repeat'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: repeatConfigSchema,
  }),
  // Collect node: uma pergunta do fluxo de atendimento (coleta um campo)
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('collect'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: collectConfigSchema,
  }),
  // Skill node: puxa uma skill instalada em paralelo ao passo
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('skill'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: skillConfigSchema,
  }),
  // Action node: sends a message
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('action'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: actionConfigSchema,
  }),
  // Internal task node (#1540): creates a CRM task, never sends a message
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('internal_task'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: internalTaskConfigSchema,
  }),
  // Nó de ação (#2065): move o card para outra etapa do funil
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('move_lead'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: moveLeadConfigSchema,
  }),
  // Nó de ação (#2065): grava tag no lead, sem mensagem
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('edit_lead_tag'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: editLeadTagConfigSchema,
  }),
  // End node: terminal state
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('end'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: endConfigSchema,
  }),
  // Ações de CRM (automação): criar/mover/ganhar/perder negócio, tags, dono, aviso, tarefa, nota.
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('crm_action'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: crmActionConfigSchema,
  }),
  // Operação de campo (automação): definir, limpar, acrescentar, somar.
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('field_op'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: fieldOpConfigSchema,
  }),
  // Mensagem (automação): texto, com botões ou lista opcionais.
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('message'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: messageConfigSchema,
  }),
  // Pergunta (automação): pergunta, confere e grava a resposta num campo.
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('question'),
    label: z.string().min(1).max(60),
    position: z.strictObject({
      x: z.number(),
      y: z.number(),
    }),
    config: questionConfigSchema,
  }),
  // Instagram (automação de comentário): resposta privada, resposta pública, conferir follow.
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('instagram_private_reply'),
    label: z.string().min(1).max(60),
    position: z.strictObject({ x: z.number(), y: z.number() }),
    config: instagramPrivateReplyConfigSchema,
  }),
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('instagram_public_reply'),
    label: z.string().min(1).max(60),
    position: z.strictObject({ x: z.number(), y: z.number() }),
    config: instagramPublicReplyConfigSchema,
  }),
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('instagram_check_follow'),
    label: z.string().min(1).max(60),
    position: z.strictObject({ x: z.number(), y: z.number() }),
    config: instagramCheckFollowConfigSchema,
  }),
  // Requisição HTTP (automação): chama a URL, guarda o que a resposta devolve.
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('http_request'),
    label: z.string().min(1).max(60),
    position: z.strictObject({ x: z.number(), y: z.number() }),
    config: httpRequestConfigSchema,
  }),
  // Sorteio (automação): sorteia A ou B pelo percentual configurado.
  z.strictObject({
    id: z.string().min(1),
    type: z.literal('random_split'),
    label: z.string().min(1).max(60),
    position: z.strictObject({ x: z.number(), y: z.number() }),
    config: sorteioConfigSchema,
  }),
]);

export type FlowNode = z.infer<typeof flowNodeSchema>;

/**
 * Flow edge schema — connection between nodes.
 * Includes condition to determine when edge is traversed.
 *
 * `branch` is the v2 spelling: it names an output of the SOURCE node by its
 * stable id, so renaming what the user sees never detaches the edge.
 * `class_match` / `cond_result` are the v1 spellings — still valid, still
 * routed, emitted only by nodes that haven't declared branches. Which dialect
 * an edge should use is decided by the source node, not by the editor: see
 * `nodeBranches()`.
 */
export const flowEdgeSchema = z.strictObject({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  priority: z.number().int().default(0),
  condition: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('always') }),
    z.strictObject({
      type: z.literal('class_match'),
      value: z.string(), // e.g., 'hot', 'cold', 'no_reply'
    }),
    z.strictObject({
      type: z.literal('cond_result'),
      value: z.boolean(),
    }),
    z.strictObject({
      type: z.literal('branch'),
      branch_id: edgeBranchIdSchema,
    }),
  ]),
});

export type FlowEdge = z.infer<typeof flowEdgeSchema>;
export type FlowEdgeCondition = FlowEdge['condition'];

/**
 * Configurações do fluxo (nível do grafo, não de um nó). Opcional: um grafo
 * antigo sem `settings` continua válido e cai nos defaults.
 */
export const flowSettingsSchema = z.strictObject({
  /**
   * Quantas vezes uma pergunta pode ser feita SEM resposta antes de ser
   * encerrada como não respondida (deixa de ser feita e não bloqueia a
   * conclusão). Default 3.
   */
  max_tentativas_pergunta: z.number().int().min(1).max(10).default(3),
  /**
   * Palavras/expressões que LIGAM este fluxo: quando a mensagem do cliente
   * contém uma delas, o MOTOR inicia o fluxo (entrada por gatilho, sem depender
   * do modelo). Vazio/ausente = este fluxo só começa por `etapas_do_funil`, pelo
   * roteador ou encadeado no fim de outro — `flow_start` não existe no código,
   * e citá-lo aqui prometia uma entrada que ninguém podia configurar.
   */
  gatilhos: z.array(z.string().min(1).max(60)).max(30).optional(),
  /**
   * As ETAPAS DO FUNIL que LIGAM este roteiro: quando o card do contato está
   * numa delas, o MOTOR começa o roteiro no próximo turno daquela conversa —
   * a entrada por etapa, irmã da palavra-gatilho, e sem depender da mensagem.
   *
   * ⚠️ POR QUE AQUI (no `settings` do grafo) E NÃO EM `trigger_config`. Para o
   * follow-up, a entrada por etapa mora no gatilho (`kind: 'stage_change'`,
   * `lib/followup/gatilho-etapa.ts`, event-driven). No roteiro de atendimento
   * isso é impossível por construção: o CHECK
   * `followup_flow_pointers_roteiro_so_manual` (0394) obriga
   * `trigger_config->>'kind' = 'manual'` na superfície `atendimento`, e o
   * publicador devolve 422 a qualquer outro kind. O `settings` é o lugar do
   * vocabulário do roteiro (é onde já vivem `gatilhos`, `expira_em_horas` e
   * `pode_recomecar`), é versionado junto do grafo e passa pelo schema.
   *
   * O id é o da ETAPA (`crm_stages.id`) — o mesmo que `crm_leads.stage_id`, que
   * é o que o turno lê. A etapa já identifica o funil, então não há par
   * (funil, etapa) a guardar; o nome do funil existe na tela, para distinguir
   * etapas homônimas de funis diferentes. Vazio/ausente = nenhuma etapa liga.
   */
  etapas_do_funil: z.array(z.string().min(1).max(64)).max(30).optional(),
  /**
   * Em quantas horas SEM mensagem do cliente o roteiro em andamento expira
   * (0397, `fn_encerrar_roteiros_vencidos`). Ausente = 72 h. Sem prazo, um
   * roteiro abandonado voltava a perguntar semanas depois (prova do #1130).
   */
  expira_em_horas: z.number().int().min(1).max(720).optional(),
  /**
   * O roteiro pode começar de novo para um cliente que JÁ o concluiu (#1130,
   * decisão do doc 69: cada roteiro escolhe). Ausente = NÃO recomeça: repetir a
   * palavra-gatilho de um cadastro já feito reabria as mesmas perguntas.
   * Agendamento, que precisa repetir, liga.
   */
  pode_recomecar: z.boolean().optional(),
  /**
   * SOMENTE INTERNO (#1540): o fluxo inteiro não fala com o cliente. A
   * publicação (`validate-publish.ts`) recusa qualquer nó de ENVIO num fluxo
   * com esta marca — é a garantia de que "só lembrete" não é uma intenção que
   * alguém esquece de conferir antes de publicar.
   */
  somente_interno: z.boolean().optional(),
});
export type FlowSettings = z.infer<typeof flowSettingsSchema>;

/**
 * Complete flow graph schema.
 * Contains nodes and edges defining the flow automation.
 *
 * O `strictObject` valida cada nó e cada aresta SOZINHOS; o `superRefine`
 * abaixo é a catraca de INTEGRIDADE entre eles. Sem ela, um grafo com aresta
 * apontando para nó inexistente ou com ids repetidos (o defeito que o #586
 * produz no canvas) passava no `safeParse` de qualquer consumidor — salvar o
 * rascunho (`draft_graph`), carregar a versão (engine, turn-bridge, enroll,
 * silence-sweep, intervenção) e publicar. A porta é a mesma para todos: quem
 * JÁ tiver rascunho corrompido recebe o erro com o id a corrigir em vez de um
 * grafo que só quebra adiante, no meio de um disparo. Sem migração de
 * rascunho — decisão registrada na issue #699.
 */
export const flowGraphSchema = z
  .strictObject({
    nodes: z.array(flowNodeSchema).min(2).max(60),
    edges: z.array(flowEdgeSchema).max(120),
    settings: flowSettingsSchema.optional(),
  })
  .superRefine((grafo, ctx) => {
    const idsDeNo = new Set<string>();
    grafo.nodes.forEach((no, i) => {
      if (idsDeNo.has(no.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `id de nó repetido: "${no.id}"`,
          path: ['nodes', i],
        });
      }
      idsDeNo.add(no.id);
    });

    const idsDeAresta = new Set<string>();
    grafo.edges.forEach((aresta, i) => {
      if (idsDeAresta.has(aresta.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `id de aresta repetido: "${aresta.id}"`,
          path: ['edges', i],
        });
      }
      idsDeAresta.add(aresta.id);

      if (!idsDeNo.has(aresta.source)) {
        ctx.addIssue({
          code: 'custom',
          message: `aresta "${aresta.id}" aponta para nó inexistente: "${aresta.source}"`,
          path: ['edges', i],
        });
      }
      if (!idsDeNo.has(aresta.target)) {
        ctx.addIssue({
          code: 'custom',
          message: `aresta "${aresta.id}" aponta para nó inexistente: "${aresta.target}"`,
          path: ['edges', i],
        });
      }
    });
  });

export type FlowGraph = z.infer<typeof flowGraphSchema>;

/**
 * ---------------------------------------------------------------------------
 * Branch resolution — the single reader of the storage dialect
 * ---------------------------------------------------------------------------
 * Node configs differ per type and per version (v1 `classes: string[]` vs v2
 * `branches`, `combinator` vs `per_check`). Everything downstream — the canvas
 * handles, the edge panel, publish validation, the engine's routing — must go
 * through `nodeBranches()` and never read the raw shape, so the compatibility
 * cost is paid exactly once, here.
 *
 * ⚠️ MIGRAR UM NÓ DE v1 PARA v2 NÃO É SÓ TROCAR A CONFIG. `branchIdForCondition`
 * aceita, num nó v2, uma aresta legada `class_match` casando pelo RÓTULO — isso
 * existe para o canvas continuar desenhando um nó meio-migrado sem perder a
 * linha. O ROTEAMENTO não tem essa cortesia: `classEdgeMatch` (node-handlers)
 * devolve `{type:'branch'}` e `selectEdge` não casa a aresta antiga, caindo no
 * `always`. O resultado é tela correta com roteamento errado, e nada acusa.
 *
 * Portanto: dar `branches` a um nó que já tem arestas exige reescrever essas
 * arestas no MESMO instante — operação de canvas, atômica. É por isso que o
 * `ClassifyForm` ainda emite v1 de propósito; a ressalva está lá também.
 */

/**
 * What branch resolution actually reads off a node: its type and its config.
 * Written as a mapped union instead of `Pick<FlowNode, 'type' | 'config'>`
 * because `Pick` over a union flattens it and loses the correlation between the
 * two — and because the builder holds React Flow nodes, which have no
 * `position` in the shape this file expects. A full `FlowNode` is assignable.
 */
export type BranchableNode = {
  [K in NodeType]: Pick<Extract<FlowNode, { type: K }>, 'type' | 'config'>;
}[NodeType];

/** `fallback` is the mandatory catch-all: exactly one per node, never deletable in the builder. */
export type FlowBranchKind = 'match' | 'fallback';

export type FlowBranch = {
  /** Stable within the node. Reserved ids are contract-owned; the rest come from the user's config. */
  id: string;
  /**
   * Text that is ALREADY decided: what the user typed (the rule's label, the
   * class name) or a fixed term of the contract. `null` on a `per_check` branch
   * the user never named — there the sentence is COMPOSED from `check`, and
   * composing pt-br out of a rule is the vocabulary's job (`vocabulario.ts`,
   * `fraseDaCondicao`), not the contract's. This file must not grow a second
   * field/operator dictionary next to that one.
   */
  label: string | null;
  /** The rule behind a `per_check` branch, so the vocabulary can phrase it. `null` on every other branch. */
  check: ConditionCheck | null;
  kind: FlowBranchKind;
  /** The condition an edge leaving through this branch must carry — canonical for THIS node's dialect. */
  condition: FlowEdgeCondition;
};

/** Nó de saída ÚNICA: a aresta sai por ali sempre, e é isso que o rótulo diz. */
const FALLBACK_ALWAYS_LABEL = 'Sempre';
/**
 * Nó que JÁ tem saídas específicas. O motor só usa esta aresta quando nenhuma
 * outra serve (`selectEdge`, node-handlers), e nunca manda o lead por duas ao
 * mesmo tempo — "Sempre" ao lado de "Interessado" e "Sem resposta" prometia
 * justamente isso, e quem montava o fluxo ligava aqui a mensagem que queria
 * mandar a todo mundo.
 */
const FALLBACK_OTHERS_LABEL = 'Outros casos';
/** O mesmo escape num nó cujas saídas são REGRAS: "o resto", dito com a palavra das regras. */
const FALLBACK_NONE_LABEL = 'Nenhuma delas';
const NO_REPLY_LABEL = 'Sem resposta';

function fallbackBranch(label: string): FlowBranch {
  return {
    id: FALLBACK_BRANCH_ID,
    label,
    check: null,
    kind: 'fallback',
    condition: { type: 'always' },
  };
}

const FALLBACK_DONE_LABEL = 'Concluído';

const RESPONDEU_LABEL = 'Respondeu';
const RESPOSTA_INVALIDA_LABEL = 'Resposta inválida';

function ramoDeErro(): FlowBranch {
  return {
    id: ERROR_BRANCH_ID,
    label: 'Erro',
    check: null,
    kind: 'match',
    condition: { type: 'branch', branch_id: ERROR_BRANCH_ID },
  };
}

function ramoSemResposta(): FlowBranch {
  return {
    id: NO_REPLY_BRANCH_ID,
    label: NO_REPLY_LABEL,
    check: null,
    kind: 'match',
    condition: { type: 'branch', branch_id: NO_REPLY_BRANCH_ID },
  };
}

/** Os dois desfechos de um bloco de efeito: deu certo (o `else`) ou deu erro. */
function ramosDeEfeito(): FlowBranch[] {
  return [ramoDeErro(), fallbackBranch(FALLBACK_DONE_LABEL)];
}


function ramo(id: string, label: string): FlowBranch {
  return { id, label, check: null, kind: 'match', condition: { type: 'branch', branch_id: id } };
}

/** "Responder em privado": Enviada (comum), Já respondido, Prazo de 7 dias vencido, Erro. */
function ramosDaRespostaPrivada(): FlowBranch[] {
  return [
    ramo(JA_RESPONDIDO_BRANCH_ID, 'Já respondido'),
    ramo(PRAZO_VENCIDO_BRANCH_ID, 'Prazo de 7 dias vencido'),
    ramoDeErro(),
    fallbackBranch('Enviada'),
  ];
}

/** "Responder no comentário": Enviada (comum), Já respondido, Erro. */
function ramosDaRespostaPublica(): FlowBranch[] {
  return [ramo(JA_RESPONDIDO_BRANCH_ID, 'Já respondido'), ramoDeErro(), fallbackBranch('Enviada')];
}

/** "Requisição HTTP": Deu certo (comum, resposta 2xx) e Falhou (erro, tempo esgotado, não-2xx, destino recusado). */
function ramosDaRequisicao(): FlowBranch[] {
  return [{ ...ramoDeErro(), label: 'Falhou' }, fallbackBranch('Deu certo')];
}

/**
 * "Sorteio": uma saída por ramo (A e B na forma antiga; A…J na ponderada), cada
 * uma com o seu percentual no rótulo. Todas são ramos nomeados (sem escape) —
 * inclusive a de peso 0, que o publish também exige ligada.
 */
function ramosDoSorteio(config: SorteioConfig): FlowBranch[] {
  return ramosDoSorteioConfig(config).map((r) => ramo(r.id, rotuloDoRamoDoSorteio(r)));
}

/** "Confere se segue": Segue, Não segue, e "Não deu para saber" (comum). */
function ramosDoConfereSeSegue(): FlowBranch[] {
  return [ramo(SEGUE_BRANCH_ID, 'Segue'), ramo(NAO_SEGUE_BRANCH_ID, 'Não segue'), fallbackBranch('Não deu para saber')];
}

type RamosDe<K extends NodeType> = (node: Pick<Extract<FlowNode, { type: K }>, 'type' | 'config'>) => FlowBranch[];

function saidaUnica(): FlowBranch[] {
  return [fallbackBranch(FALLBACK_ALWAYS_LABEL)];
}

/**
 * As saídas de cada tipo de nó — UMA entrada por tipo, exaustiva pelo tipo
 * (`registro-de-nos.ts` agrega este mapa com o resto do contrato do nó).
 */
export const RAMOS_POR_TIPO: { [K in NodeType]: RamosDe<K> } = {
  condition: (node) => {
    if (node.config.branching === 'per_check') {
      const branches: FlowBranch[] = node.config.checks.flatMap((check) =>
        check.id === undefined
          ? [] // unreachable for a parsed config: 'per_check' refines every check to have an id
          : [
              {
                id: check.id,
                label: check.label ?? null, // null: o vocabulário monta a frase a partir de `check`
                check,
                kind: 'match' as const,
                condition: { type: 'branch' as const, branch_id: check.id },
              },
            ]
      );
      return [...branches, fallbackBranch(FALLBACK_NONE_LABEL)];
    }
    return [
      {
        id: CONDITION_TRUE_BRANCH_ID,
        label: 'Sim',
        check: null,
        kind: 'match',
        condition: { type: 'cond_result', value: true },
      },
      {
        id: CONDITION_FALSE_BRANCH_ID,
        label: 'Não',
        check: null,
        kind: 'match',
        condition: { type: 'cond_result', value: false },
      },
      fallbackBranch(FALLBACK_OTHERS_LABEL),
    ];
  },

  ai_classify: (node) => {
    const declared = node.config.branches;
    const classBranches: FlowBranch[] = declared
      ? declared.map((b) => ({
          id: b.id,
          label: b.label,
          check: null,
          kind: 'match' as const,
          condition: { type: 'branch' as const, branch_id: b.id },
        }))
      : node.config.classes.map((cls) => ({
          id: cls, // v1: the class string is its own branch id
          label: cls,
          check: null,
          kind: 'match' as const,
          condition: { type: 'class_match' as const, value: cls },
        }));
    return [
      ...classBranches,
      {
        id: NO_REPLY_BRANCH_ID,
        label: NO_REPLY_LABEL,
        check: null,
        kind: 'match',
        condition: declared
          ? { type: 'branch', branch_id: NO_REPLY_BRANCH_ID }
          : { type: 'class_match', value: NO_REPLY_BRANCH_ID },
      },
      fallbackBranch(FALLBACK_OTHERS_LABEL),
    ];
  },

  match_reply: (node) => {
    const classBranches: FlowBranch[] = node.config.branches.map((b) => ({
      id: b.id,
      label: b.label,
      check: null,
      kind: 'match' as const,
      condition: { type: 'branch' as const, branch_id: b.id },
    }));
    return [
      ...classBranches,
      {
        id: NO_REPLY_BRANCH_ID,
        label: NO_REPLY_LABEL,
        check: null,
        kind: 'match',
        condition: { type: 'branch', branch_id: NO_REPLY_BRANCH_ID },
      },
      fallbackBranch(FALLBACK_OTHERS_LABEL),
    ];
  },

  repeat: () => [
    {
      id: REPEAT_BODY_BRANCH_ID,
      label: 'Próxima volta',
      check: null,
      kind: 'match',
      condition: { type: 'branch', branch_id: REPEAT_BODY_BRANCH_ID },
    },
    {
      id: REPEAT_DONE_BRANCH_ID,
      label: 'Acabou',
      check: null,
      kind: 'match',
      condition: { type: 'branch', branch_id: REPEAT_DONE_BRANCH_ID },
    },
    fallbackBranch(FALLBACK_OTHERS_LABEL),
  ],

  crm_action: ramosDeEfeito,
  field_op: ramosDeEfeito,

  // Sem opções a mensagem é um efeito como os outros (Concluído/Erro). Com
  // opções: uma saída por opção, "Sem resposta", "Erro" e a de escape, que é
  // "Resposta inválida" — a resposta que não casou com nenhuma opção.
  message: (node) => {
    const opcoes = node.config.options;
    if (!opcoes) return ramosDeEfeito();
    return [
      ...opcoes.items.map((item) => ({
        id: item.id,
        label: item.label,
        check: null,
        kind: 'match' as const,
        condition: { type: 'branch' as const, branch_id: item.id },
      })),
      ramoSemResposta(),
      ramoDeErro(),
      fallbackBranch(RESPOSTA_INVALIDA_LABEL),
    ];
  },
  // A pergunta respondida (válida e gravada) é o caminho comum: a de escape.
  question: () => [
    ramoSemResposta(),
    {
      id: INVALID_REPLY_BRANCH_ID,
      label: RESPOSTA_INVALIDA_LABEL,
      check: null,
      kind: 'match',
      condition: { type: 'branch', branch_id: INVALID_REPLY_BRANCH_ID },
    },
    ramoDeErro(),
    fallbackBranch(RESPONDEU_LABEL),
  ],

  instagram_private_reply: ramosDaRespostaPrivada,
  instagram_public_reply: ramosDaRespostaPublica,
  instagram_check_follow: ramosDoConfereSeSegue,
  http_request: ramosDaRequisicao,
  random_split: (node) => ramosDoSorteio(node.config),

  trigger: saidaUnica,
  wait: (node) =>
    node.config.mode === 'until_reply'
      ? [ramoSemResposta(), fallbackBranch(RESPONDEU_LABEL)]
      : node.config.mode === 'until_date_field'
        ? [ramo(SEM_DATA_BRANCH_ID, 'Sem data'), fallbackBranch('Chegou a data')]
        : saidaUnica(),
  collect: saidaUnica,
  skill: saidaUnica,
  action: saidaUnica,
  // Nós internos do upstream (#1540, #2065): avançam pela aresta única.
  internal_task: saidaUnica,
  move_lead: saidaUnica,
  edit_lead_tag: saidaUnica,
  end: saidaUnica,
};

/**
 * Every output of `node`, in the order the builder should draw the handles,
 * with the mandatory fallback last. A v1 node yields v1 conditions and a v2
 * node yields `branch` conditions — a published flow is never rewritten just
 * because the contract grew.
 */
export function nodeBranches(node: BranchableNode): FlowBranch[] {
  const ramos = RAMOS_POR_TIPO[node.type] as (n: BranchableNode) => FlowBranch[];
  return ramos(node);
}

/**
 * Which branch of `source` an edge condition serves, or `null` when it names
 * nothing on that node (a rule deleted while an edge still pointed at it —
 * publish validation's job to surface, not the parser's: rejecting it at parse
 * time would make a half-built draft unsaveable).
 * Accepts both dialects so a v2 node that still carries a leftover v1 edge
 * resolves instead of silently losing its route.
 */
export function branchIdForCondition(
  source: BranchableNode | undefined,
  condition: FlowEdgeCondition
): string | null {
  if (condition.type === 'always') return FALLBACK_BRANCH_ID;
  if (source === undefined) {
    return condition.type === 'branch'
      ? condition.branch_id
      : condition.type === 'class_match'
        ? condition.value
        : condition.value
          ? CONDITION_TRUE_BRANCH_ID
          : CONDITION_FALSE_BRANCH_ID;
  }

  const branches = nodeBranches(source);
  if (condition.type === 'branch') {
    return branches.some((b) => b.id === condition.branch_id) ? condition.branch_id : null;
  }
  if (condition.type === 'class_match') {
    // v1 spelling: the value is the branch id on a v1 node and the LABEL on a v2 one.
    const byId = branches.find((b) => b.id === condition.value);
    if (byId) return byId.id;
    const byLabel = branches.find((b) => b.kind === 'match' && b.label === condition.value);
    return byLabel?.id ?? null;
  }
  const id = condition.value ? CONDITION_TRUE_BRANCH_ID : CONDITION_FALSE_BRANCH_ID;
  return branches.some((b) => b.id === id) ? id : null;
}

/** The condition an edge must carry to leave `node` through `branchId` — `null` if no such branch. */
export function conditionForBranch(node: BranchableNode, branchId: string): FlowEdgeCondition | null {
  return nodeBranches(node).find((b) => b.id === branchId)?.condition ?? null;
}
