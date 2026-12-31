import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/leads/import — o funil a partir da planilha que a empresa já tem.
 * GET  /api/v1/leads/import — a planilha modelo, para quem não sabe por onde começar.
 *
 * Extraído do PR #418 (@clinicacentrodosorrisosc-code). A capacidade é dele; o
 * que muda é ONDE ela roda e com o quê — o racional está em
 * `lib/leads/planilha.ts`.
 *
 * ─── Desfecho POR LINHA, nunca do lote inteiro ─────────────────────────────
 *
 * Uma planilha de 400 nomes não pode morrer inteira pelo valor malformado da
 * linha 7. Linha inválida é pulada com o motivo nominal, que volta no response
 * e fica NA TELA — um toast que some em quatro segundos não serve para quem
 * precisa saber quais linhas corrigir.
 *
 * ─── Reusa `createLeadHandler`, e paga o preço disso ───────────────────────
 *
 * Cada linha passa pelo MESMO caminho de um negócio criado à mão: mesma
 * validação de etapa contra a organização, mesma `position_in_stage`, mesmo
 * `emit_event` e mesmo audit `lead.created`. Custa consultas a mais por linha, e
 * o teto de `CSV_MAX_DATA_ROWS` é o que torna o preço aceitável. A alternativa —
 * um insert em lote com a regra reescrita aqui — criaria a segunda verdade sobre
 * "como um negócio nasce", e é ela que envelhece sozinha.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ApiError } from "@/lib/api/types";
import { ok, fail, falhaInterna } from "@/lib/api/wrappers";
import { lerMultipartComTeto } from "@/lib/api/multipart-com-teto";
import { audit } from "@/lib/audit";
import { podeCriar } from "@/lib/billing/planos/pode-criar";
import { bloqueioValeParaOrganizacao } from "@/lib/billing/planos/bloqueio-vale";
import { STATUS_RECUSA_DO_PLANO } from "@/lib/billing/planos/recusa-do-plano";
import { requireRole } from "@/lib/auth/require-role";
import { exigirPermissao } from "@/lib/permissoes/servidor";
import { recusarEscritaEmModoLeitura } from "@/lib/billing/assinatura/recusa-de-escrita";
import { contatosDonosDosExtras } from "@/lib/channels/contato-por-telefone";
import { canonicalPhoneBR, phoneLookupVariants } from "@/lib/channels/phone-variants";
import { CSV_MAX_BYTES, CSV_MAX_DATA_ROWS, decodificarCsv } from "@/lib/contacts/csv";
import { traduzir } from "@/lib/i18n/dicionario";
import { EU_NAO_RECEBO_NEGOCIO } from "@/lib/team/recebe-atendimento";
import { criadorNoModoOwn, type CriadorNoModoOwn } from "@/lib/leads/dono-no-modo-own";
import { lerPlanilhaDeLeads, type ErroDaLinha } from "@/lib/leads/planilha";
import { fichaPrincipal } from "@/lib/lgpd/ficha-principal";
import { createLeadHandler } from "@/app/api/v1/leads/_handler";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";

export const dynamic = "force-dynamic";

interface ResumoDaImportacao {
  total_linhas: number;
  criados: number;
  contatos_criados: number;
  erros: ErroDaLinha[];
  colunas_ignoradas: string[];
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  // Mesma régua do POST unitário de lead: escrita é `agent` para cima.
  const authz = await exigirPermissao("contatos.importar", { requestId, resource: "crm_leads" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  // D-154: conta em modo leitura não escreve em massa pela API.
  const emLeitura = await recusarEscritaEmModoLeitura(orgId, requestId, authz.user.idioma);
  if (emLeitura) return emLeitura;

  // Teto lido ANTES de o corpo entrar na memória (D-105).
  const leitura = await lerMultipartComTeto(req, CSV_MAX_BYTES);
  if (!leitura.ok && leitura.motivo === "grande") {
    return fail(
      "validation_failed",
      t("Arquivo maior que ") + `${Math.floor(CSV_MAX_BYTES / 1024 / 1024)}MB.`,
      413,
      { requestId },
    );
  }

  let form: FormData;
  try {
    if (!leitura.ok) throw new Error("multipart inválido");
    form = leitura.form;
  } catch {
    return fail("validation_failed", t("Envie o arquivo como multipart/form-data."), 422, {
      requestId,
    });
  }

  const arquivo = form.get("file");
  // ⚠️ POR FORMA, e não `instanceof File`, que é o que as duas rotas de
  // importação mais antigas usam.
  //
  // `instanceof` compara contra o construtor do REALM em que o código roda, e
  // aqui há três: undici (o runtime do Next), jsdom (o ambiente da suíte) e o
  // browser. O objeto que o `formData()` devolve é um File legítimo em todos, e
  // mesmo assim o `instanceof` é falso quando o construtor global vem de outro
  // realm. Consequência prática: a guarda de entrada daquelas rotas NUNCA foi
  // exercitada por teste — o único teste que as menciona lê o código-fonte
  // delas, não o comportamento. Guarda que ninguém consegue exercitar é guarda
  // que ninguém sabe se funciona.
  //
  // O que interessa é o que a rota vai FAZER com o valor: ler os bytes e o
  // tamanho. É isso que a forma abaixo exige, e é isso que um campo de texto
  // solto no multipart não tem.
  const pareceArquivo =
    typeof arquivo === "object" &&
    arquivo !== null &&
    typeof (arquivo as { arrayBuffer?: unknown }).arrayBuffer === "function" &&
    typeof (arquivo as { size?: unknown }).size === "number";
  if (!pareceArquivo) {
    return fail("validation_failed", t("Envie o arquivo no campo 'file'."), 422, { requestId });
  }
  const enviado = arquivo as unknown as File;
  // ⚠️ O funil vem do FORM, e é conferido contra a organização ativa logo
  // abaixo por `createLeadHandler` — que já responde 404 para etapa de outra
  // org e 422 para etapa que não é do funil informado. É o mesmo gate do POST
  // unitário; reescrevê-lo aqui seria a segunda verdade.
  const pipelineId = String(form.get("pipeline_id") ?? "");
  // `stage_id` é OPCIONAL de propósito: o `ImportarLeads.tsx` nunca manda esse
  // campo (comentário no próprio componente — planilha traz gente NOVA, e
  // gente nova entra na primeira etapa ABERTA do funil). Resolvida logo abaixo,
  // depois que o Supabase client existir.
  //
  // ⚠️ CONVERGÊNCIA INDEPENDENTE entre os PRs #597 e #600. O #597 REMOVEU a
  // validação que exigia `stage_id` (o front nunca manda esse campo, então ela
  // devolvia 422 em 100% das importações); o #600, saído da mesma main, envolveu
  // ESSA MESMA linha errada em `t()`. Nenhum dos dois lados sozinho está certo —
  // um devolve o bug, o outro perde a tradução. Vale a lógica do #597 com a
  // tradução do #600, e as duas frases novas entraram no dicionário.
  let stageId = String(form.get("stage_id") ?? "");
  if (!pipelineId) {
    return fail("validation_failed", t("Escolha o funil de destino."), 422, { requestId });
  }

  if (enviado.size > CSV_MAX_BYTES) {
    return fail(
      "validation_failed",
      t("Arquivo maior que ") + `${Math.floor(CSV_MAX_BYTES / 1024 / 1024)}MB.`,
      413,
      { requestId },
    );
  }

  const decodificado = decodificarCsv(await enviado.arrayBuffer());
  if ("erro" in decodificado) {
    return fail("validation_failed", t(decodificado.erro), 422, { requestId });
  }

  const lido = lerPlanilhaDeLeads(decodificado.texto, t);
  if ("erro" in lido) {
    return fail("validation_failed", lido.erro, 422, { requestId });
  }
  if (lido.leads.length > CSV_MAX_DATA_ROWS) {
    return fail(
      "validation_failed",
      `${t("A planilha tem")} ${lido.leads.length} ${t("linhas; o limite é")} ${CSV_MAX_DATA_ROWS} ${t("por importação.")}`,
      422,
      { requestId },
    );
  }

  const supabase = await createClient();

  if (!stageId) {
    // Primeira etapa ABERTA do funil, por posição, dentro da organização ativa —
    // nunca confia em `pipeline_id` sozinho (poderia ser de outro tenant).
    //
    // ⚠️ `is_won`/`is_lost` fora, espelhando `funilDeEntrada` em
    // `lib/leads/nascimento-do-lead.ts` — que é a irmã canônica desta consulta e
    // carrega o racional: um lead não nasce fechado, e um funil mal ordenado não
    // pode fazer alguém entrar como "Perdido". Sem os dois filtros, um funil em
    // que "Pago" foi arrastado para a primeira coluna faz a planilha inteira
    // nascer como negócio JÁ GANHO (o trigger `fn_crm_lead_close_on_stage`
    // sobrescreve o `status: "open"` que o handler grava), e no caso simétrico de
    // perda o segundo trigger aborta cada linha com `lost_reason_required` — 200
    // na tela, zero leads criados.
    const { data: primeiraEtapa, error: erroEtapa } = await supabase
      .from("crm_stages")
      .select("id")
      .eq("pipeline_id", pipelineId)
      .eq("organization_id", orgId)
      .eq("is_archived", false)
      .eq("is_won", false)
      .eq("is_lost", false)
      .order("position", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (erroEtapa) {
      return falhaInterna("internal_error", erroEtapa, { requestId });
    }
    if (!primeiraEtapa) {
      return fail("validation_failed", t("Este funil não tem etapas abertas."), 422, { requestId });
    }
    stageId = (primeiraEtapa as { id: string }).id;
  }

  // F3, decisão 5 (Tarefa 7): confere a QUANTIDADE antes de começar a criar
  // linha por linha. O gatilho `trg_crm_leads_billing_bloqueio` segura a
  // criação UMA A UMA (READ COMMITTED enxerga a linha já commitada), então
  // sem este pré-cheque uma planilha maior que o espaço restante do plano
  // criaria as N primeiras e recusaria as demais, uma por uma, com o MESMO
  // PT402 repetido em cada linha. `podeCriar` (fail-open em leitura falha,
  // mesma regra de sempre): teto nulo = sem limite, e leitura que falhou
  // libera em vez de travar a importação por um alarme de leitura.
  //
  // Correção do defeito achado na sessão principal, dois problemas na mesma
  // linha: (1) `podeCriar` não perguntava antes se o bloqueio VALE para a
  // organização: no modo `avisar` de hoje isso recusava planilha que o modo
  // atual deixaria passar; (2) o cliente era o da SESSÃO do usuário, e
  // `fn_billing_pode_criar` só executa como `service_role` (revoke de
  // `authenticated` na migration 0905), então toda leitura caía em
  // "leitura_falhou" por 403/RPC ausente, mascarado pelo fail-open. As duas
  // funções agora usam o cliente de serviço.
  const admin = createAdminClient();
  if (await bloqueioValeParaOrganizacao(admin, orgId)) {
    const capacidade = await podeCriar(admin, orgId, "leads");
    if (
      capacidade.teto !== null &&
      capacidade.atual !== null &&
      capacidade.atual + lido.leads.length > capacidade.teto
    ) {
      const restam = Math.max(0, capacidade.teto - capacidade.atual);
      return fail(
        "plano_limite_atingido",
        restam > 0
          ? `${t("O plano desta organização só tem espaço para mais")} ${restam} ${t("lead(s), e esta planilha tem")} ${lido.leads.length}. ${t("Fale com o suporte para ampliar o limite, ou reduza a planilha.")}`
          : t("O plano desta organização chegou ao limite de leads. Fale com o suporte para ampliar."),
        STATUS_RECUSA_DO_PLANO,
        { requestId },
      );
    }
  }

  // No "Só os seus", o negócio que o atendente importa é dele, como na criação pela tela. O modo é lido uma
  // vez; a carteira, por linha. Cliente de colega recusa só a linha dele.
  let criador: CriadorNoModoOwn | null;
  try {
    criador = await criadorNoModoOwn(admin, {
      organizationId: orgId,
      userId: authz.user.id,
      papel: authz.org.role,
      requestId,
      idioma: authz.user.idioma,
    });
  } catch (err) {
    if (err instanceof ApiError) return fail(err.code, err.message, err.status, { requestId });
    throw err;
  }
  // Vale para a planilha inteira: recusa antes de criar contato.
  if (criador?.naoRecebe) {
    return fail("validation_failed", t(EU_NAO_RECEBO_NEGOCIO), 422, { requestId });
  }

  const resumo: ResumoDaImportacao = {
    total_linhas: lido.leads.length + lido.erros.length,
    criados: 0,
    contatos_criados: 0,
    erros: [...lido.erros],
    colunas_ignoradas: lido.colunasIgnoradas,
  };

  // O mesmo telefone repetido na planilha vira UM contato, não N. Sem isto, uma
  // lista com três negócios do mesmo cliente criaria três contatos idênticos —
  // e o produto passaria a ter duplicata que ele mesmo fabricou.
  const contatoPorTelefone = new Map<string, string>();

  // Só os contatos que ESTA requisição criou, na ordem em que criou — é esta
  // lista que `desfazContatosCriados` devolve ao banco quando a importação cai
  // no meio (#2297, caminho 3). Os contatos que JÁ existiam não entram aqui:
  // apagá-los seria destruir dado de quem veio antes de nós.
  const contatosCriados: string[] = [];

  for (const linha of lido.leads) {
    try {
      let contactId: string | null = null;
      if (linha.telefone) {
        contactId = contatoPorTelefone.get(linha.telefone) ?? null;
        if (!contactId) {
          const { data: existente } = await supabase
            .from("contacts")
            .select("id")
            .eq("organization_id", orgId)
            // A ficha unida guarda o número antigo, mas não recebe negócio.
            .is("is_merged_into", null)
            .in("phone_number", phoneLookupVariants(linha.telefone))
            .limit(1)
            .maybeSingle();

          // Sem principal com o número, a ficha que o tem como EXTRA é o contato:
          // o negócio entra nela, e não se tenta um insert que o banco recusaria.
          const donaDoExtra = existente
            ? null
            : ((await contatosDonosDosExtras(supabase, orgId, [linha.telefone])).get(
                canonicalPhoneBR(linha.telefone),
              ) ?? null);

          // Número que só ficou numa ficha unida: o negócio vai para a que ficou.
          const queFicou =
            existente || donaDoExtra
              ? null
              : await fichaQueFicou(supabase, orgId, linha.telefone);

          if (existente) {
            contactId = (existente as { id: string }).id;
          } else if (donaDoExtra) {
            contactId = donaDoExtra;
          } else if (queFicou) {
            contactId = queFicou;
          } else {
            const { data: criado, error: erroContato } = await supabase
              .from("contacts")
              .insert({
                organization_id: orgId,
                display_name: linha.nome_do_contato ?? linha.title,
                phone_number: linha.telefone,
                email: linha.email,
                source: linha.source,
              })
              .select("id")
              .single();
            if (erroContato) {
              // Contato que não entra NÃO derruba o negócio: o card entra sem
              // contato e a pessoa liga o telefone depois, corrigindo um card em
              // vez de reimportar a planilha inteira.
              resumo.erros.push({
                linha: linha.linha,
                motivo: t("o contato não pôde ser criado — o negócio entrou sem ele"),
              });
            } else {
              contactId = (criado as { id: string }).id;
              resumo.contatos_criados += 1;
              contatosCriados.push(contactId);
            }
          }
          if (contactId) contatoPorTelefone.set(linha.telefone, contactId);
        }
      }

      const dono = criador ? await criador.donoPara(contactId) : undefined;
      await createLeadHandler(
        supabase,
        { organization_id: orgId, actor: { type: "user", id: authz.user.id }, requestId },
        {
          pipeline_id: pipelineId,
          stage_id: stageId,
          title: linha.title,
          description: linha.description,
          contact_id: contactId,
          value_cents: linha.value_cents,
          tags: linha.tags,
          source: linha.source,
          ...(dono ? { owner_user_id: dono } : {}),
          via_planilha: true,
        },
      );
      resumo.criados += 1;
    } catch (err) {
      // A ETAPA ERRADA DERRUBA A IMPORTAÇÃO INTEIRA, e de propósito: se a etapa
      // não é desta organização, ela não será na linha 2 nem na 300. Seguir
      // gastaria 300 tentativas para dar o mesmo erro 300 vezes. O PT402
      // (F3, Tarefa 7) entra no mesmo balaio pelo mesmo motivo: se o teto foi
      // atingido na linha 7, a linha 8 recusa igual, e o pré-cheque de
      // quantidade acima só cobre o caso comum (ninguém mais criando leads ao
      // mesmo tempo); esta é a rede de segurança da corrida.
      if (
        err instanceof ApiError &&
        (err.status === 404 || err.status === 422 || err.status === STATUS_RECUSA_DO_PLANO)
      ) {
        // Achado da revisão da F3 (baixo 8): um PT402 no MEIO da planilha
        // (linha 7 de 300, por exemplo) devolvia 402 "no escuro", sem dizer
        // quantas linhas já tinham entrado (`resumo.criados`, só na memória
        // local, era descartado neste `return` antecipado) e sem auditoria
        // nenhuma (o `audit()` do fim da função só roda depois do loop
        // inteiro, nunca alcançado por este `return`). Quem recebe o 402 não
        // tinha como saber se reimportar a planilha inteira duplicava os N
        // já criados. Agora: o resumo PARCIAL (mesmo formato de
        // `ResumoDaImportacao`) vai junto no corpo da recusa
        // (`details.resumo`), e a auditoria grava o que de fato aconteceu
        // antes da recusa, com `parcial: true` para não se confundir com uma
        // importação completa.
        // O QUE JÁ TINHA SIDO FEITO NÃO PODE SOBRAR (#2297, caminho 3): o
        // contato da linha 1 é criado ANTES do `createLeadHandler` da linha 1 —
        // e a recusa morre a importação inteira logo em seguida. Sem este
        // desfazimento o cadastro ficava com um contato órfão que ninguém pediu
        // e que nenhum negócio aponta. Só os contatos DESTA requisição, e só os
        // que ficaram sem negócio: o de linha que já virou card é do cliente e fica.
        await desfazContatosCriados(supabase, orgId, contatosCriados);
        resumo.total_linhas = lido.leads.length + lido.erros.length;
        await audit({
          organizationId: orgId,
          actorUserId: authz.user.id,
          action: "lead.imported",
          resourceType: "crm_leads",
          requestId,
          metadata: {
            pipeline_id: pipelineId,
            stage_id: stageId,
            total_linhas: resumo.total_linhas,
            criados: resumo.criados,
            recusadas: resumo.erros.length,
            parcial: true,
            motivo_da_interrupcao: err.code,
          },
        });
        return fail(err.code, err.message, err.status, { requestId, details: { resumo } });
      }
      resumo.erros.push({
        linha: linha.linha,
        // Falha interna sem frase própria traz só o código: a tela diz que a linha não entrou.
        motivo:
          err instanceof Error && !(err instanceof ApiError && err.message === err.code)
            ? err.message
            : t("linha recusada pelo banco"),
      });
    }
  }

  await audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "lead.imported",
    resourceType: "crm_leads",
    requestId,
    metadata: {
      pipeline_id: pipelineId,
      stage_id: stageId,
      total_linhas: resumo.total_linhas,
      criados: resumo.criados,
      recusadas: resumo.erros.length,
    },
  });

  return ok(resumo, { requestId });
}

/**
 * A ficha VIVA em que virou a ficha unida que guarda este telefone, seguindo a
 * cadeia dentro da organização. `null` quando não há ficha unida com o número ou
 * a cadeia não termina numa ficha viva.
 */
async function fichaQueFicou(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orgId: string,
  telefone: string,
): Promise<string | null> {
  const { data: unida, error } = await supabase
    .from("contacts")
    .select("id")
    .eq("organization_id", orgId)
    .not("is_merged_into", "is", null)
    .in("phone_number", phoneLookupVariants(telefone))
    .order("merged_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!unida) return null;
  const fim = await fichaPrincipal(supabase, orgId, (unida as { id: string }).id);
  const { data: viva, error: erroViva } = await supabase
    .from("contacts")
    .select("id")
    .eq("organization_id", orgId)
    .eq("id", fim)
    .is("is_merged_into", null)
    .maybeSingle();
  if (erroViva) throw new Error(erroViva.message);
  return viva ? fim : null;
}

/**
 * Devolve ao banco os contatos que ESTA importação criou e que ficaram sem
 * negócio (#2297, caminho 3).
 *
 * A ordem da rota é a defeituosa: o contato nasce antes do `createLeadHandler`
 * da mesma linha, e um 404 (etapa de outra organização) ou um 422 (a régua de
 * campos obrigatórios) derruba a importação INTEIRA logo depois — a linha 1 já
 * tinha gravado o contato, e ele ficava órfão no cadastro.
 *
 * O corte é deliberado em DUAS pontas:
 *
 *   - só contatos DESTA requisição (a lista `contatosCriados`), nunca os que a
 *     busca por telefone já encontrava: apagar um contato pré-existente seria
 *     destruir dado do cliente para consertar o nosso erro;
 *   - só os que NENHUM negócio aponta (`crm_leads.contact_id`): uma linha que
 *     passou antes daquela que derrubou já nasceu com card, e o contato dela é
 *     dado de verdade.
 *
 * Nunca lança e nunca mascara o erro original: falhou, loga com os ids e a rota
 * devolve o 404/422 que a pessoa precisa ver. Um desfazimento que virasse 500
 * trocaria um resto rastreável por uma importação sem diagnóstico.
 */
async function desfazContatosCriados(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orgId: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  try {
    // Em lotes: a recusa na linha 300 traz ~300 ids, ~11 KB num `.in()` só — o
    // gateway recusava a URL e o desfazimento morria no `catch` com os órfãos lá.
    const { data: usados, error: erroDaLeitura } = await buscaEmLotes(ids, (lote) =>
      supabase.from("crm_leads").select("contact_id").eq("organization_id", orgId).in("contact_id", lote),
    );
    if (erroDaLeitura) throw new Error(erroDaLeitura.message);

    const comNegocio = new Set(
      usados.map((linha) => (linha as { contact_id: string | null }).contact_id),
    );
    const orfaos = ids.filter((id) => !comNegocio.has(id));
    if (orfaos.length === 0) return;

    const { error: erroDoDelete } = await buscaEmLotes(orfaos, async (lote) => {
      const { error } = await supabase.from("contacts").delete().eq("organization_id", orgId).in("id", lote);
      return { data: [], error };
    });
    if (erroDoDelete) throw new Error(erroDoDelete.message);
  } catch (err) {
    logger.warn("[leads.import] não devolvi os contatos criados após a recusa", {
      organizationId: orgId,
      contatos: ids,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
  }
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "crm_leads" });
  if (!authz.ok) return authz.response;

  // ⚠️ VALOR E TAGS ENTRE ASPAS, e não é estilo: "12.500,00" tem uma vírgula
  // dentro, e o delimitador desta planilha É a vírgula. Sem as aspas o modelo
  // que a gente entrega seria lido errado pelo importador que a gente escreveu —
  // e a primeira coisa que a pessoa faz é mandar o modelo de volta.
  const modelo = [
    "nome,nome do contato,telefone,email,valor,origem,tags,observacao",
    'Reforma do apartamento 402,Ana Souza,11988887777,ana@exemplo.com,"12.500,00",indicacao,"quente;retorno",Pediu orcamento para junho',
    'Plano anual,Bruno Lima,(21) 97777-6666,,"1.200,00",site,,Veio pelo formulario',
  ].join("\n");

  return new Response(`﻿${modelo}\n`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="modelo-leads.csv"',
      "x-request-id": requestId,
    },
  });
}
