import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";
import { motivoNormalizado } from "@/lib/leads/motivos-da-organizacao-regua";
import { CANONICAL_LOST_REASONS, rotuloDoMotivoDePerda } from "@/lib/schemas/leads";

/**
 * O MOTIVO DA PERDA — o ponto de decisão único de quem escreve ETAPA (issue #917).
 *
 * ─── A regra é do banco, e está certa ────────────────────────────────────────
 * `trg_crm_lead_close_on_stage` fecha o negócio quando a etapa de destino é de
 * perda (escreve `status = 'lost'`), e a CHECK `crm_leads_lost_reason_required`
 * recusa um negócio perdido sem motivo. Quem estava errado eram os três caminhos
 * que trocavam só o `stage_id`: arrasto, movimento em lote e movimento feito pela
 * IA. Escritos assim, o Postgres recusava a linha DEPOIS de o usuário já ter
 * decidido — e a recusa chegava como 500 (`internal_error`), que não diz a quem
 * opera o que fazer para completar a ação que ele pediu.
 *
 * ─── A pergunta é UMA ───────────────────────────────────────────────────────
 * "Esta escrita deixa o negócio PERDIDO sem motivo?" Ela mora aqui, e não em cada
 * rota, porque duas respostas para a mesma pergunta divergem no primeiro ajuste —
 * foi exatamente assim que os três caminhos passaram a responder diferente (um
 * recusava, outro estourava, o terceiro estourava calado num worker).
 *
 * ⚠️ O motivo sai na MESMA escrita que muda a etapa. Uma segunda escrita (antes ou
 * depois) tem janela: entre as duas o negócio está `lost` sem motivo — o estado
 * que a CHECK existe para impedir — e um erro entre as duas deixa o motivo
 * gravado na linha de um negócio que NÃO foi perdido.
 *
 * ⚠️ O motivo que o negócio JÁ tem vale — para quem ARRASTA. Reordenar um card
 * dentro da coluna de perda não é uma perda nova: a CHECK é satisfeita pelo motivo
 * que já está na linha, e exigir um segundo motivo transformaria uma operação
 * legítima que hoje funciona numa recusa nova. Quem manda um motivo novo continua
 * podendo corrigir. (Trocar "Perdido" por "Desistiu" NÃO é caso real, embora este
 * parágrafo já o tenha dito: `uniq_crm_stages_pipeline_lost` admite UMA etapa de
 * perda não arquivada por funil.)
 *
 * ⚠️ O AGENTE não usa essa licença: `resolveDestinoDoAgente`
 * (lib/leads/agent-stage-sync.ts) chama esta decisão SEM `motivoAtual`. O único
 * negócio com motivo gravado que ele alcança é o reaberto, e ali o motivo é o da
 * perda anterior — o porquê completo está no tipo `perda_sem_motivo` de lá.
 *
 * ⚠️ O QUE NÃO ESTÁ AQUI: o ganho (`is_won`). Nenhuma CHECK e nenhum trigger
 * exigem campo nenhum para fechar como ganho — inventar uma exigência só para o
 * desenho ficar simétrico quebraria escritas que hoje passam.
 */

/**
 * ⚠️ A ÚNICA ESCRITA QUE FECHA COMO PERDA SEM PERGUNTAR O MOTIVO: a troca de
 * funil (`POST /api/v1/leads/[id]/clone`). Ela mora AQUI, e não no módulo do
 * clone, porque duas decisões sobre o motivo da perda em dois arquivos é
 * exatamente o defeito que a #917 veio eliminar — e a divergência entraria
 * calada, já que os dois lados nunca tocam a mesma linha.
 *
 * Por que a exceção é legítima: no clone o negócio NÃO se perdeu. Ele foi
 * levado para outro funil, e a origem é encerrada como perda porque é o único
 * desfecho que o schema oferece para "saiu daqui". Perguntar um motivo ao
 * operador o obrigaria a inventar uma causa comercial para um movimento
 * administrativo. O motivo é PRÓPRIO e canônico — `moved_to_another_pipeline`, e
 * não `other` —, porque as duas coisas se separam na hora de olhar a métrica:
 * quem perdeu para o concorrente e quem foi levado para outro funil não são a
 * mesma perda, e `fn_attendant_metrics` EXCLUI este motivo da contagem de perdas
 * (migration 0266), de modo que a transferência não engorda o número de perdas
 * de ninguém. Para onde o negócio foi fica em `source_metadata.movido_para`, que
 * é onde a informação sobrevive. A instrução original da P-01 —
 * `lost_reason='moved_to_pipeline_X'` — seria recusada com 22023
 * `lost_reason_invalid` e perderia a troca inteira, não só a informação.
 *
 * ⚠️ Exigir motivo também na troca de funil é decisão do dono do produto, não
 * um ajuste de consistência: hoje a troca funciona sem perguntar.
 */
export const MOTIVO_DA_TRANSFERENCIA = "moved_to_another_pipeline";

/** O motivo com que a troca de funil encerra a ORIGEM. */
export const MOTIVO_PADRAO_DA_TROCA = MOTIVO_DA_TRANSFERENCIA;

/** O motivo com que a troca de funil encerra a ORIGEM. */
export function motivoDaPerdaDaOrigem(informado?: string | null): string {
  const limpo = informado?.trim();
  return limpo && limpo.length > 0 ? limpo : MOTIVO_PADRAO_DA_TROCA;
}

/** O texto base da recusa — o dicionário (`traduzir`) traduz a partir daqui. */
/**
 * A recusa diz a SAÍDA, não só a falta: quem arrastou o card para a etapa de perda
 * não tem onde digitar o motivo no arrasto, e a janela que pede o motivo mora no
 * menu do card. O nome citado aqui é o rótulo do item de menu — um teste prende os
 * dois, para renomear o menu quebrar o teste em vez de deixar a recusa apontando
 * para um lugar que não existe.
 */
export const MOTIVO_DA_PERDA_OBRIGATORIO =
  "Informe o motivo da perda: use “Marcar como perdido” no menu do card, que pede o motivo.";

/** O texto base da recusa por vocabulário — o mesmo que a rede de segurança usa. */
export const MOTIVO_DA_PERDA_FORA_DO_VOCABULARIO =
  "Esse motivo de perda não está na lista deste funil — escolha um dos motivos configurados.";

/**
 * A etapa de destino, com o mínimo que a decisão precisa saber dela. Aceita `null`
 * e campos ausentes de propósito: o chamador que não achou a etapa recebe a mesma
 * resposta que o chamador que achou uma etapa que não é de perda (nada a exigir),
 * e quem decide se "etapa inexistente" é 404 continua sendo a rota.
 */
export interface EtapaDeDestino {
  id?: string;
  name?: string | null;
  is_lost?: boolean | null;
}

/** O que entra na escrita quando a decisão autoriza. Vazio = nada a gravar. */
export type PatchDoMotivoDaPerda = { lost_reason?: string };

export type VereditoDoMotivoDaPerda =
  | { ok: true; patch: PatchDoMotivoDaPerda }
  | {
      ok: false;
      /**
       * `lost_reason_required`: mesmo código que a rota `/lose` já usa — uma só
       * gramática. `lost_reason_invalid`: o motivo de SISTEMA da troca de funil
       * escrito por quem está perdendo o negócio (`recusaMotivoDeSistema`).
       */
      codigo: "lost_reason_required" | "lost_reason_invalid";
      mensagem: string;
    };

/**
 * O MOTIVO DE SISTEMA NÃO É ESCOLHA DE QUEM PERDE O NEGÓCIO.
 *
 * `moved_to_another_pipeline` é canônico (o trigger o aceita) porque é com ele
 * que o `/clone` encerra a origem. Só que ele sai das métricas de perda (0266)
 * e, desde 07/12/2026, o Kanban esconde o perdido com ele
 * (`lib/kanban/levados-para-outro-funil.ts`): escrito numa perda comercial por
 * `/move`, `/lose`, lote, MCP ou automação, ele tirava a perda do relatório E do
 * quadro, sem rastro para quem audita. A janela já não o oferecia
 * (`opcoesDeMotivoDePerda`); esta é a recusa do SERVIDOR, que vale nas rotas
 * `/api/v1` e nas ações do app (todo cliente que passa por elas). O banco AINDA
 * ACEITA o motivo: o trigger de `crm_leads` não o recusa, então quem tem JWT e
 * escreve direto pelo PostgREST consegue gravá-lo — a trava no banco é item
 * pendente. Só a troca de funil pode gravá-lo (`encerraDemanda` com
 * `motivoDeSistema: true`, que só o `/clone` passa).
 *
 * Devolve `null` quando o motivo é outro (ou nenhum). A frase é a de motivo fora
 * da lista do funil — e é verdade: a lista oferecida nunca o contém.
 */
export function recusaMotivoDeSistema(
  motivo: string | null | undefined,
  idioma?: Idioma | null,
): { codigo: "lost_reason_invalid"; mensagem: string } | null {
  if ((motivo ?? "").trim() !== MOTIVO_DA_TRANSFERENCIA) return null;
  return {
    codigo: "lost_reason_invalid",
    mensagem: traduzir(MOTIVO_DA_PERDA_FORA_DO_VOCABULARIO, idioma ?? IDIOMA_PADRAO),
  };
}

/**
 * O motivo GRAVADO que uma perda nova pode herdar. Reabrir não limpa
 * `lost_reason` (`fn_crm_lead_close_on_stage`), então um negócio que foi origem
 * de uma troca de funil e depois reabriu ainda carrega `moved_to_another_pipeline`
 * — e a próxima perda sem motivo o herdaria, sumindo do quadro e da métrica. Para
 * negócio que NÃO está perdido agora, o motivo de sistema conta como ausente.
 * Para o que JÁ está perdido (reposicionar dentro da coluna de perda não é perda
 * nova), ele fica como está.
 */
function motivoHerdavel(motivoAtual: string | null | undefined, statusAtual: string | null | undefined): string {
  const atual = (motivoAtual ?? "").trim();
  if (atual === MOTIVO_DA_TRANSFERENCIA && statusAtual !== "lost") return "";
  return atual;
}

/**
 * A linha da timeline de uma perda: "Perdido — <motivo>". Uma só frase para os
 * dois caminhos que perdem um negócio — o card (`/lose`, via `encerraDemanda`) e o
 * lote (`leads/bulk`). Enquanto o lote escrevia só "Movido de X para Perdido",
 * o dossiê de quem foi perdido em lote não dizia por quê (#2868).
 */
export function razaoDaPerdaNaTimeline(motivo: string, detalhe?: string | null): string {
  const texto = detalheDoMotivoOutro(motivo, detalhe);
  // Canônico em português: quem traduz é a LEITURA (`t(item.reason)`), e o
  // detalhe é dado do operador, nunca traduzido.
  return texto ? `Perdido — Outro motivo: ${texto}` : `Perdido — ${motivo}`;
}

/** O teto do detalhe do "Outro motivo" — o mesmo do `lost_reason`. */
export const DETALHE_DO_MOTIVO_MAX = 500;

/**
 * O DETALHE DO "OUTRO MOTIVO" — texto do operador que NÃO passa pelo vocabulário.
 *
 * `lost_reason` é vocabulário (canônico ∪ `settings.lost_reasons`, vigiado pelo
 * trigger `fn_validate_lost_reason_required`): texto livre ali é recusado com
 * 22023. O que o operador escreve em "Outro" vai, portanto, SEPARADO: o motivo
 * gravado é sempre o canônico `other`, e o detalhe mora na linha da timeline da
 * perda (`reason` e `payload.lost_reason_detail` da atividade). Relatórios e
 * métricas continuam contando por `lost_reason`.
 *
 * Só vale quando o motivo é `other`: detalhe junto de um motivo da lista é
 * ignorado, em vez de gravar texto que o motivo não pediu.
 */
export function detalheDoMotivoOutro(
  motivo: string | null | undefined,
  detalhe: string | null | undefined,
): string | null {
  if ((motivo ?? "").trim() !== "other") return null;
  const limpo = (detalhe ?? "").trim();
  return limpo.length > 0 ? limpo.slice(0, DETALHE_DO_MOTIVO_MAX) : null;
}

/**
 * O MOTIVO COMPARADO PELA CHAVE, NUNCA PELO TEXTO COMO VEIO (condição «Motivo da perda» do
 * follow-up, portada do oficial e adaptada à 1021).
 *
 * `crm_leads.lost_reason` guarda a chave canônica (`price`, `other`) ou o rótulo da lista da
 * ORGANIZAÇÃO (`Comprou com outro corretor`). A lista da organização não tem id: o identificador
 * estável é a chave canônica ou o rótulo normalizado com a MESMA régua da fusão da 1021
 * (`motivoNormalizado`: maiúsculas e espaços não contam). O canônico vira o rótulo pt-BR antes, então
 * «Preço» e `price` são o mesmo motivo. «Outro motivo» compara como `other`; o detalhe livre nunca
 * entra aqui (ele vai à timeline, não à coluna).
 *
 * `null`/vazio devolve `null`: motivo AUSENTE não é motivo nenhum, e quem compara trata `null` como
 * «não sei» — nunca como «não é X».
 */
export function chaveDoMotivoDePerda(valor: string | null | undefined): string | null {
  const limpo = valor?.trim();
  if (!limpo) return null;
  return motivoNormalizado(rotuloDoMotivoDePerda(limpo));
}

/**
 * O motivo da perda que uma condição pode ler: só o do negócio PERDIDO. Reabrir não limpa a coluna,
 * então o negócio aberto, ganho ou reaberto devolve `null` (= «não sei»), nunca o motivo velho.
 */
export function motivoDoNegocioPerdido(
  lead: { status?: string | null; lost_reason?: string | null } | null | undefined,
): string | null {
  if (lead?.status !== "lost") return null;
  const motivo = lead.lost_reason?.trim();
  return motivo ? motivo : null;
}

/** Esta etapa fecha o negócio como PERDA? (Coluna do banco, nunca o nome da etapa.) */
export function etapaDePerda(etapa: EtapaDeDestino | null | undefined): boolean {
  return etapa?.is_lost === true;
}

/**
 * A decisão única: exige o motivo quando a escrita fecharia o negócio como perda
 * sem motivo, e devolve o `patch` que grava o motivo junto com a etapa.
 *
 * `motivoAtual` é o `lost_reason` que o negócio JÁ tem (a rota lê a linha antes de
 * escrever; `null`/vazio = nunca teve motivo). `idioma` só muda o texto da recusa.
 *
 * O motivo de sistema da troca de funil: informado, é recusado
 * (`recusaMotivoDeSistema`); gravado num negócio que não está perdido, não é
 * herdado (`motivoHerdavel` — sem `statusAtual`, conta como não perdido).
 */
export function decideMotivoDaPerda(input: {
  etapaDeDestino: EtapaDeDestino | null | undefined;
  /** O motivo que ESTA operação mandou — o que o usuário digitou agora. */
  motivo?: string | null;
  /** O motivo que o negócio já tem gravado (card que já está na etapa de perda). */
  motivoAtual?: string | null;
  /** O `status` do negócio agora — decide se o motivo de sistema gravado é herdável. */
  statusAtual?: string | null;
  idioma?: Idioma | null;
}): VereditoDoMotivoDaPerda {
  if (!etapaDePerda(input.etapaDeDestino)) return { ok: true, patch: {} };

  const motivo = (input.motivo ?? "").trim();
  const recusaDeSistema = recusaMotivoDeSistema(motivo, input.idioma);
  if (recusaDeSistema) return { ok: false, ...recusaDeSistema };
  if (motivo.length > 0) return { ok: true, patch: { lost_reason: motivo } };

  const atual = motivoHerdavel(input.motivoAtual, input.statusAtual);
  if (atual.length > 0) return { ok: true, patch: {} };

  return {
    ok: false,
    codigo: "lost_reason_required",
    mensagem: traduzir(MOTIVO_DA_PERDA_OBRIGATORIO, input.idioma ?? IDIOMA_PADRAO),
  };
}

/** O texto da recusa, no idioma pedido — para quem precisa montá-la sem decidir. */
export function recusaDeMotivoDaPerda(idioma?: Idioma | null): {
  codigo: "lost_reason_required";
  mensagem: string;
} {
  return {
    codigo: "lost_reason_required",
    mensagem: traduzir(MOTIVO_DA_PERDA_OBRIGATORIO, idioma ?? IDIOMA_PADRAO),
  };
}

/**
 * A recusa do BANCO traduzida em recusa de negócio — ou `null` quando o erro não é
 * desta classe.
 *
 * ⚠️ REDE DE SEGURANÇA, e não o caminho esperado: com a decisão acima, nenhum dos
 * três caminhos chega aqui. Ela existe para o caminho NOVO — o worker que alguém
 * escrever amanhã trocando `stage_id` direto —, porque o defeito da #917 é
 * exatamente este: a regra do banco chegar ao operador como 500. Cobre as três
 * recusas que a CHECK e o trigger `fn_validate_lost_reason_required` produzem:
 *
 *  - `23514` em `crm_leads_lost_reason_required` — perda sem motivo (a CHECK);
 *  - `22023` `lost_reason_required` — o mesmo caso pelo trigger, em UPDATE que
 *    escreve `status`/`lost_reason` na lista de colunas;
 *  - `22023` `lost_reason_invalid` — o motivo não está no vocabulário do funil (o
 *    conjunto canônico mais `crm_pipelines.settings.lost_reasons` do tenant).
 *
 * A comparação é pelo NOME da constraint e pelos marcadores (`lost_reason_*`) que
 * o SQL do repo levanta — nunca por texto solto, que muda de idioma e de versão.
 */
export function recusaDeMotivoDaPerdaPeloBanco(
  erro: { code?: string | null; message?: string | null } | null | undefined,
  idioma?: Idioma | null,
): { codigo: "lost_reason_required" | "lost_reason_invalid"; mensagem: string } | null {
  const codigo = erro?.code ?? "";
  const texto = erro?.message ?? "";

  if (codigo === "23514" && texto.includes("crm_leads_lost_reason_required")) {
    return recusaDeMotivoDaPerda(idioma);
  }
  if (codigo === "22023" && texto.includes("lost_reason_required")) {
    return recusaDeMotivoDaPerda(idioma);
  }
  if (codigo === "22023" && texto.includes("lost_reason_invalid")) {
    return {
      codigo: "lost_reason_invalid",
      mensagem: traduzir(MOTIVO_DA_PERDA_FORA_DO_VOCABULARIO, idioma ?? IDIOMA_PADRAO),
    };
  }
  return null;
}

/**
 * O motivo está no vocabulário do funil? — a MESMA pergunta que
 * `fn_validate_lost_reason_required` faz (supabase/baseline.sql), antes de a
 * escrita acontecer.
 *
 * ⚠️ POR QUE PERGUNTAR ANTES, se o banco já recusa: porque há um caminho em que a
 * recusa do banco chega TARDE DEMAIS. A troca de funil
 * (`POST /api/v1/leads/[id]/clone`) são duas escritas sem transação entre elas —
 * cria o clone, depois encerra a origem. Um `lost_reason` fora do vocabulário só
 * era recusado na SEGUNDA, e o operador recebia 500 com o negócio já duplicado no
 * destino e a origem ainda aberta. Barrar aqui custa uma leitura e não deixa
 * meia-execução nenhuma.
 *
 * `settingsDoFunil` é o settings EFETIVO do funil (`settingsDoFunil()` de
 * `lib/leads/campos-exigidos.ts`, migration 1021): `lost_reasons` é a lista da
 * organização e `lost_reasons_do_funil` a legada do funil. O settings cru também
 * serve (sem a organização, só a lista do funil), e `settings` sem lista
 * significa "só os canônicos" — o `coalesce(..., '{}')` do trigger.
 *
 * Devolve `null` quando não há o que recusar (sem motivo informado, ou motivo
 * aceito): quem decide se motivo AUSENTE é recusa é `decideMotivoDaPerda`.
 */
export function recusaDeMotivoForaDoVocabulario(input: {
  motivo?: string | null;
  settingsDoFunil: unknown;
  idioma?: Idioma | null;
}): { codigo: "lost_reason_invalid"; mensagem: string } | null {
  const motivo = (input.motivo ?? "").trim();
  if (motivo.length === 0) return null;

  const settings = input.settingsDoFunil as
    | { lost_reasons?: unknown; lost_reasons_do_funil?: unknown }
    | null
    | undefined;
  const rotulos = (lista: unknown): string[] =>
    Array.isArray(lista)
      ? lista
          .map((v) => (typeof v === "string" ? v : (v as { label?: unknown } | null)?.label))
          .filter((v): v is string => typeof v === "string" && v.length > 0)
      : [];
  const aceitos = new Set<string>([
    ...CANONICAL_LOST_REASONS,
    // #1537: o item é texto puro OU `{ label, categoria }` — o mesmo que o trigger
    // aceita; ler só o texto recusava aqui o motivo que o banco aceitaria.
    ...rotulos(settings?.lost_reasons),
    // 1021: no settings EFETIVO (`settingsDoFunil`), `lost_reasons` é a lista da ORGANIZAÇÃO e a
    // legada do funil mora em `lost_reasons_do_funil` — o gatilho aceita as duas, e aqui também.
    ...rotulos(settings?.lost_reasons_do_funil),
  ]);
  if (aceitos.has(motivo)) return null;

  return {
    codigo: "lost_reason_invalid",
    mensagem: traduzir(MOTIVO_DA_PERDA_FORA_DO_VOCABULARIO, input.idioma ?? IDIOMA_PADRAO),
  };
}
