/**
 * GET   /api/v1/campaigns/:id — a campanha, com os números do snapshot.
 * PATCH /api/v1/campaigns/:id — edita o RASCUNHO.
 *
 * Só rascunho aceita edição: depois da preparação, cada destinatário carrega o
 * texto congelado com que foi preparado, e mudar a campanha ali faria a tela
 * mostrar um texto e a fila enviar outro. Para editar, volta-se ao rascunho
 * (o que invalida a lista) — e isso só vale enquanto nada saiu.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok, falhaInterna } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { carregarCampanha } from "@/lib/campanhas/acoes";
import { ehEditavel, ehTerminal } from "@/lib/campanhas/maquina-de-estados";
import { gravarPool, lerPoolExtra } from "@/lib/campanhas/pool-de-numeros";
import { erroDaJanela, FRASE_DA_JANELA, MENSAGEM_DA_JANELA_INVALIDA } from "@/lib/campanhas/janela";
import { decidirConteudo, decidirVelocidade, lerModoDoCanal } from "@/lib/campanhas/conteudo-do-canal";
import { variaveisDaCampanhaSchema } from "@/lib/campanhas/modelo";
import { editarCampanhaSchema } from "@/lib/campanhas/schemas";
import { legendaDoTextoPassaDoTeto, legendaPassaDoTeto, nomeDeExibicaoDaImagem } from "@/lib/campanhas/imagem";
import { apagarImagemQueSaiu, conferirImagemNoStorage } from "@/lib/campanhas/imagem-no-storage";
import { temCabecalhoDeImagem } from "@/lib/campanhas/modelo";
import { contratoDe, definicaoDaCampanha } from "@/lib/campanhas/modelo-da-conexao";
import { isCampaignMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const COLUNAS =
  "id, name, description, status, channel_session_id, message_body, base_legal, lia_ref, " +
  "audience_filter, audience_version, content_version, snapshot_total, snapshot_eligible, " +
  "snapshot_excluded, scheduled_at, prepared_at, started_at, paused_at, completed_at, " +
  "cancelled_at, failure_code, failure_detail, intervalo_segundos, janela_inicio_hora, janela_fim_hora, " +
  "teto_diario, teto_horario, pipeline_id, stage_id, agent_id, created_at, created_by, " +
  "message_mode, provider_template_name, provider_template_language, provider_template_variables, velocidade, split_messages, " +
  "intervalo_variacao_segundos, media_storage_path, media_mime, media_filename, media_size_bytes";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "campaigns" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id } = await ctx.params;

  const supabase = await createClient();
  const { data } = await supabase
    .from("campaigns")
    .select(COLUNAS)
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .maybeSingle();
  if (!data) return fail("campanha_nao_encontrada", t("Campanha não encontrada."), 404, { requestId });

  // O pool vem junto: a tela precisa dele para mostrar por quantos números a
  // campanha fala, e uma segunda chamada para isso seria round-trip à toa.
  const admin = createAdminClient();
  const extras = await lerPoolExtra(admin, authz.org.orgId, id);
  return ok({ ...(data as object), channel_session_ids: extras }, { requestId });
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "campaigns" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id } = await ctx.params;

  const parsed = editarCampanhaSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  const entrada = parsed.data;

  // Client ADMIN na escrita (ver o comentário em `campaigns/route.ts`): o papel
  // `authenticated` só tem SELECT. O GET acima segue na sessão de propósito —
  // ali a RLS é a segunda tranca, de graça.
  const supabase = createAdminClient();
  const carregada = await carregarCampanha(supabase, authz.org.orgId, id);
  if (!carregada.ok) {
    return fail(carregada.codigo, t(carregada.mensagem), carregada.status, { requestId });
  }
  const campanha = carregada.campanha;

  // ═══ Duas classes de campo, duas permissões ═══
  //
  // CONTEÚDO e PÚBLICO só mudam em rascunho: depois da preparação cada
  // destinatário carrega o texto congelado, e editar ali faria a tela mostrar um
  // texto e a fila enviar outro.
  //
  // RITMO muda em qualquer estado vivo, e isso é deliberado: quem vê a campanha
  // andando rápido demais precisa poder desacelerá-la AGORA. Obrigar a duplicar
  // a campanha para trocar um intervalo é obrigar a recomeçar o envio — ou, pior,
  // a deixar correndo do jeito errado porque recomeçar custa caro.
  const CAMPOS_DE_RITMO = [
    "channel_session_ids",
    "intervalo_segundos",
    "janela_inicio_hora",
    "janela_fim_hora",
    "teto_diario",
    "teto_horario",
    "velocidade",
    "split_messages",
    // Migration 1091: a faixa do intervalo é ritmo, como o intervalo — muda com
    // a campanha andando, conferida contra o estado final logo abaixo.
    "intervalo_variacao_segundos",
  ] as const;
  const mexeEmConteudo = Object.entries(entrada).some(
    ([campo, valor]) =>
      valor !== undefined && !(CAMPOS_DE_RITMO as readonly string[]).includes(campo),
  );

  if (ehTerminal(campanha.status)) {
    return fail(
      "campanha_nao_editavel",
      t("Campanha concluída ou cancelada não muda mais. Duplique para mandar de novo."),
      409,
      { requestId },
    );
  }
  if (mexeEmConteudo && !ehEditavel(campanha.status)) {
    return fail(
      "campanha_nao_editavel",
      t("Só um rascunho aceita mudar o texto e o público. O ritmo você pode ajustar a qualquer momento."),
      409,
      { requestId },
    );
  }

  const baseLegal = entrada.base_legal ?? campanha.base_legal;
  const liaRef = entrada.lia_ref === undefined ? campanha.lia_ref : entrada.lia_ref;
  if (baseLegal === "legitimate_interest" && (liaRef ?? "").trim() === "") {
    return fail(
      "campanha_base_legal_invalida",
      t("Interesse legítimo exige a referência da avaliação (LIA)."),
      422,
      { requestId },
    );
  }

  // A janela vale pelo PAR final: o que veio, combinado com o que está gravado, e
  // é o par inteiro que se grava. Com uma ponta só no UPDATE, duas edições em
  // corrida deixariam meia janela, que o CHECK do banco aceita e o envio ignora.
  // Quem não mexe em horário não é recusado por causa dele.
  let janela: { janela_inicio_hora: number | null; janela_fim_hora: number | null } | null = null;
  if (entrada.janela_inicio_hora !== undefined || entrada.janela_fim_hora !== undefined) {
    janela = {
      janela_inicio_hora:
        entrada.janela_inicio_hora !== undefined ? entrada.janela_inicio_hora : campanha.janela_inicio_hora,
      janela_fim_hora: entrada.janela_fim_hora !== undefined ? entrada.janela_fim_hora : campanha.janela_fim_hora,
    };
    const erro = erroDaJanela(janela.janela_inicio_hora, janela.janela_fim_hora);
    if (erro) return fail("validation_failed", t(FRASE_DA_JANELA[erro]), 422, { requestId });
  }

  const mudanca: Record<string, unknown> = { updated_by: authz.user.id, ...janela };
  for (const campo of [
    "name",
    "description",
    "message_body",
    "audience_filter",
    "intervalo_segundos",
    "teto_diario",
    "teto_horario",
    "split_messages",
    "channel_session_id",
    "pipeline_id",
    "stage_id",
    "agent_id",
  ] as const) {
    if (entrada[campo] !== undefined) mudanca[campo] = entrada[campo];
  }
  if (entrada.base_legal !== undefined) mudanca.base_legal = entrada.base_legal;
  if (entrada.lia_ref !== undefined) mudanca.lia_ref = entrada.lia_ref;
  // Mexer no TEXTO sobe a versão do conteúdo: é ela que o destinatário carrega,
  // e é por ela que se sabe se a mensagem preparada é a mensagem de hoje.
  if (entrada.message_body !== undefined && entrada.message_body !== campanha.message_body) {
    mudanca.content_version = campanha.content_version + 1;
  }

  // ═══ O conteúdo segue o que o número aceita (migration 0710) ═══
  //
  // Trocar o número, o modelo, o mapa de variáveis ou os números extras passa
  // pela MESMA decisão da criação: texto livre no QR, modelo aprovado e
  // conferido no oficial, um número só quando há modelo. Trocar de número sem
  // dizer o modelo descarta o anterior — cada número tem os próprios modelos.
  const tocaConteudo = (
    [
      "channel_session_id",
      "channel_session_ids",
      "message_mode",
      "provider_template_name",
      "provider_template_language",
      "provider_template_variables",
    ] as const
  ).some((campo) => entrada[campo] !== undefined);
  // ═══ A imagem (migration 1091): a decisão sai ANTES do conteúdo ═══
  // A imagem final é o cabeçalho de imagem do modelo: com ela, o mapa não precisa
  // de origem para esse slot (`decidirConteudo`).
  const imagemAtual = campanha.media_storage_path ?? null;
  const imagemFinal = entrada.media_storage_path !== undefined ? entrada.media_storage_path : imagemAtual;
  const trocaImagem = entrada.media_storage_path !== undefined && entrada.media_storage_path !== imagemAtual;
  if (entrada.media_storage_path === null) {
    mudanca.media_storage_path = null;
    mudanca.media_mime = null;
    mudanca.media_filename = null;
    mudanca.media_size_bytes = null;
  } else if (entrada.media_storage_path !== undefined && trocaImagem) {
    const caminho = entrada.media_storage_path;
    // O caminho é da pasta DESTA campanha nesta organização (o banco também
    // prende); nunca de outra campanha nem de outra organização.
    if (!isCampaignMediaPathOwnedBy(caminho, authz.org.orgId, campanha.id)) {
      return fail("campanha_conteudo_invalido", t("Essa imagem não é desta campanha. Envie a imagem de novo."), 422, {
        requestId,
        details: { motivo: "imagem_fora_da_campanha" },
      });
    }
    // Tipo e tamanho vêm do OBJETO, nunca do corpo.
    const conferida = await conferirImagemNoStorage(supabase, caminho);
    if (!conferida.ok) {
      return fail(
        "campanha_conteudo_invalido",
        t(
          conferida.motivo === "inexistente"
            ? "A imagem não foi encontrada. Envie a imagem de novo."
            : conferida.motivo === "tamanho"
              ? "A imagem precisa ter até 5 MB."
              : "A imagem precisa ser JPG ou PNG.",
        ),
        422,
        { requestId, details: { motivo: `imagem_${conferida.motivo}` } },
      );
    }
    mudanca.media_storage_path = caminho;
    mudanca.media_mime = conferida.mime;
    mudanca.media_size_bytes = conferida.tamanho;
    mudanca.media_filename = nomeDeExibicaoDaImagem(entrada.media_filename ?? caminho);
  } else if (entrada.media_storage_path !== undefined && entrada.media_filename) {
    mudanca.media_filename = nomeDeExibicaoDaImagem(entrada.media_filename);
  }
  // Trocar a imagem é trocar o que o destinatário recebe: sobe a versão do conteúdo.
  if (trocaImagem && mudanca.content_version === undefined) {
    mudanca.content_version = campanha.content_version + 1;
  }

  if (tocaConteudo) {
    const canalAlvo = entrada.channel_session_id ?? campanha.channel_session_id;
    const canal = await lerModoDoCanal(supabase, authz.org.orgId, canalAlvo);
    if (!canal.existe) {
      return fail(
        "campanha_canal_indisponivel",
        t("Escolha uma conexão de WhatsApp desta organização."),
        409,
        { requestId },
      );
    }
    const trocouDeNumero = canalAlvo !== campanha.channel_session_id;
    const antigo = <T,>(novo: T | undefined, velho: T): T | null =>
      novo !== undefined ? novo : trocouDeNumero ? null : velho;
    const variaveisAntigas = variaveisDaCampanhaSchema.safeParse(campanha.provider_template_variables ?? {});
    const decisao = await decidirConteudo(supabase, {
      organizationId: authz.org.orgId,
      channelSessionId: canalAlvo,
      extras: entrada.channel_session_ids ?? (await lerPoolExtra(supabase, authz.org.orgId, id)),
      modoDoCanal: canal.modo,
      imagemDaCampanha: imagemFinal !== null || entrada.imagem_a_seguir === true,
      pedido: {
        message_mode: entrada.message_mode,
        provider_template_name: antigo(entrada.provider_template_name, campanha.provider_template_name),
        provider_template_language: antigo(entrada.provider_template_language, campanha.provider_template_language),
        provider_template_variables:
          entrada.provider_template_variables ??
          (trocouDeNumero || !variaveisAntigas.success ? {} : variaveisAntigas.data),
      },
    });
    if (!decisao.ok) {
      return fail(decisao.codigo, t(decisao.mensagem), decisao.status, { requestId });
    }
    Object.assign(mudanca, decisao.colunas);
    if (decisao.modo === "template") mudanca.message_body = null;
    // Trocar o modelo ou o mapa é trocar o texto: sobe a versão do conteúdo.
    const mudouOModelo =
      decisao.colunas.provider_template_name !== campanha.provider_template_name ||
      decisao.colunas.provider_template_language !== campanha.provider_template_language ||
      JSON.stringify(decisao.colunas.provider_template_variables) !==
        JSON.stringify(campanha.provider_template_variables ?? {});
    if (mudouOModelo && mudanca.content_version === undefined) {
      mudanca.content_version = campanha.content_version + 1;
    }
  }

  // ═══ A velocidade segue o conteúdo (migration 0711) ═══
  // Rápida só com modelo. Pedida num número por QR, recusa; uma campanha rápida
  // que trocou para um número por QR volta a gradual (a única que ali existe).
  if (entrada.velocidade !== undefined || mudanca.message_mode !== undefined) {
    const velocidade = decidirVelocidade({
      pedida: entrada.velocidade,
      atual: campanha.velocidade === "rapida" ? "rapida" : "gradual",
      modo: (mudanca.message_mode ?? campanha.message_mode) === "template" ? "template" : "text",
    });
    if (!velocidade.ok) {
      return fail(velocidade.codigo, t(velocidade.mensagem), velocidade.status, { requestId });
    }
    mudanca.velocidade = velocidade.velocidade;
  }

  // ═══ Imagem e faixa do intervalo contra o ESTADO FINAL (migration 1091) ═══
  // Conferido aqui, depois do conteúdo e da velocidade, para o CHECK do banco
  // nunca virar 23514 (500): troca de número que leva ao modelo, troca de
  // modelo, intervalo baixado com a campanha andando.
  const modoFinal = (mudanca.message_mode ?? campanha.message_mode) === "template" ? "template" : "text";
  // D-251: com imagem, o texto vira legenda, e a legenda vai até 1024.
  //
  // Duas portas, e só elas conferem:
  // - o pedido mexe no que compõe a mensagem (texto, imagem, modo, número);
  // - o pedido DESLIGA os balões (salvo `true`, pedido `false`): o texto
  //   inteiro passa a ser a legenda.
  // O "Salvar ritmo" manda `split_messages` sempre, igual ao salvo: valor igual,
  // ou ligar os balões, nunca confere — senão uma campanha antiga com imagem e
  // texto longo não conseguiria nem desacelerar.
  if (modoFinal === "text" && imagemFinal !== null) {
    const textoFinal = ((mudanca.message_body !== undefined ? mudanca.message_body : campanha.message_body) ??
      "") as string;
    const tocaOConteudo = (["message_body", "media_storage_path", "message_mode", "channel_session_id"] as const).some(
      (campo) => entrada[campo] !== undefined,
    );
    const desligaOsBaloes = entrada.split_messages === false && campanha.split_messages === true;
    // Com balões, só o 1º vira legenda — a mesma divisão do envio.
    const dividirFinal = (entrada.split_messages !== undefined ? entrada.split_messages : campanha.split_messages) === true;
    const recusaPeloConteudo = tocaOConteudo && legendaDoTextoPassaDoTeto(textoFinal, dividirFinal);
    // Ao desligar os balões, o texto inteiro de cada pessoa vira legenda.
    // - Rascunho: mede o texto cru, sem folga. A medida exata por destinatário é a
    //   da preparação (`legenda_longa`), que ainda vai rodar.
    // - Fora do rascunho a lista está congelada e ninguém mede de novo: mede o
    //   `rendered_body` (o texto já com os dados de cada pessoa) de quem ainda não
    //   recebeu. Basta um passar de 1024 para recusar.
    let recusaAoDesligar = false;
    if (desligaOsBaloes && !recusaPeloConteudo) {
      if (campanha.status === "draft") {
        recusaAoDesligar = legendaPassaDoTeto(textoFinal);
      } else {
        const medida = await pendentePassaDaLegenda(supabase, authz.org.orgId, campanha.id, textoFinal);
        if (!medida.ok) return falhaInterna("internal_error", medida.erro, { requestId });
        recusaAoDesligar = medida.passa;
      }
    }
    if (recusaPeloConteudo || recusaAoDesligar) {
      return fail(
        "campanha_conteudo_invalido",
        t("Com imagem, o texto vira legenda e vai até 1024 caracteres."),
        422,
        { requestId, details: { motivo: "legenda_longa" } },
      );
    }
  }
  if (imagemFinal !== null && modoFinal === "template") {
    const nome = (mudanca.provider_template_name !== undefined
      ? mudanca.provider_template_name
      : campanha.provider_template_name) as string | null;
    const idioma = (mudanca.provider_template_language !== undefined
      ? mudanca.provider_template_language
      : campanha.provider_template_language) as string | null;
    const canalFinal = (mudanca.channel_session_id ?? campanha.channel_session_id) as string;
    const definicao =
      nome && idioma
        ? await definicaoDaCampanha(supabase, {
            organizationId: authz.org.orgId,
            channelSessionId: canalFinal,
            name: nome,
            language: idioma,
          })
        : null;
    if (!definicao || !temCabecalhoDeImagem(contratoDe(definicao))) {
      return fail(
        "campanha_conteudo_invalido",
        t("Este modelo não tem cabeçalho de imagem. Escolha um modelo com imagem ou tire a imagem da campanha."),
        422,
        { requestId, details: { motivo: "modelo_sem_cabecalho_de_imagem" } },
      );
    }
  }
  const variacaoFinal = entrada.intervalo_variacao_segundos ?? campanha.intervalo_variacao_segundos ?? 0;
  const intervaloFinal =
    entrada.intervalo_segundos !== undefined ? entrada.intervalo_segundos : campanha.intervalo_segundos;
  if (variacaoFinal > 0 && modoFinal !== "text") {
    return fail(
      "validation_failed",
      t("O intervalo aleatório é só do número por QR. Tire a variação para usar modelo aprovado."),
      422,
      { requestId, details: { motivo: "variacao_no_modelo" } },
    );
  }
  if (variacaoFinal > 0 && (intervaloFinal === null || intervaloFinal < 60)) {
    return fail(
      "validation_failed",
      t("O intervalo aleatório precisa de um mínimo de pelo menos 1 minuto."),
      422,
      { requestId, details: { motivo: "variacao_sem_intervalo" } },
    );
  }
  if (entrada.intervalo_variacao_segundos !== undefined) {
    mudanca.intervalo_variacao_segundos = entrada.intervalo_variacao_segundos;
  }

  // O compare-and-set prende o estado que foi CONFERIDO acima — não o literal
  // `draft`: ajuste de ritmo numa campanha `running` tem de passar, e continua
  // recusando se o estado mudou entre a conferência e a escrita.
  // Quando mexe na imagem, prende também a imagem lida: dois PATCH em corrida não
  // apagam a imagem que o outro acabou de ligar.
  const mexeNaImagem = entrada.media_storage_path !== undefined;
  let escrita = supabase
    .from("campaigns")
    .update(mudanca)
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .eq("status", campanha.status);
  if (mexeNaImagem) {
    escrita = imagemAtual === null ? escrita.is("media_storage_path", null) : escrita.eq("media_storage_path", imagemAtual);
  }
  const { data, error } = await escrita.select(COLUNAS).maybeSingle();
  // Rede de segurança: o CHECK do banco também recusa fim antes do início.
  if (error?.message?.includes("campaigns_janela_check")) {
    return fail("validation_failed", t(MENSAGEM_DA_JANELA_INVALIDA), 422, { requestId });
  }
  if (error) return falhaInterna("internal_error", error, { requestId });
  if (!data && mexeNaImagem) {
    return fail(
      "conflito_de_edicao",
      t("A campanha mudou enquanto esta edição era salva. Recarregue a tela."),
      409,
      { requestId },
    );
  }
  if (!data) {
    return fail(
      "campanha_nao_editavel",
      t("O estado da campanha mudou enquanto esta edição era salva. Recarregue a tela."),
      409,
      { requestId },
    );
  }

  if (entrada.channel_session_ids !== undefined) {
    const r = await gravarPool(supabase, {
      organizationId: authz.org.orgId,
      campanhaId: id,
      principal: (data as unknown as { channel_session_id: string }).channel_session_id,
      extras: entrada.channel_session_ids,
    });
    if (!r.ok) {
      return fail(
        "campanha_canal_indisponivel",
        t("Um dos números escolhidos não é uma conexão desta organização."),
        409,
        { requestId },
      );
    }
  }

  // A imagem que saiu (trocada ou removida) deixa o Storage DEPOIS de salvar:
  // cancelar ou sair sem salvar não perde o arquivo. Falha só registra.
  if (trocaImagem && imagemAtual && isCampaignMediaPathOwnedBy(imagemAtual, authz.org.orgId, campanha.id)) {
    await apagarImagemQueSaiu(supabase, imagemAtual, requestId);
  }

  // Editar rascunho NÃO audita: nada saiu dele, e auditar cada tecla encheria o
  // log com o que não tem consequência. Quem audita são as mudanças de estado.
  return ok({ ...(data as object), channel_session_ids: await lerPoolExtra(supabase, authz.org.orgId, id) }, { requestId });
}

/** Quem ainda não recebeu: os mesmos estados que o cancelamento trata como "não saiu". */
const AINDA_NAO_ENVIADOS = ["pending", "queued"] as const;
const PAGINA_DA_MEDIDA = 1000;

/**
 * Algum destinatário ainda por enviar tem o texto congelado acima do teto da
 * legenda? Pagina (o PostgREST corta em 1000 linhas e a lista vai a 5000) e para
 * no primeiro que passa. Sem `rendered_body`, vale o texto da campanha — o mesmo
 * recuo da rodada. Erro de leitura não vira "ninguém passa": quem chama falha.
 */
async function pendentePassaDaLegenda(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  campanhaId: string,
  textoDaCampanha: string,
): Promise<{ ok: true; passa: boolean } | { ok: false; erro: unknown }> {
  for (let de = 0; ; de += PAGINA_DA_MEDIDA) {
    const { data, error } = await admin
      .from("campaign_recipients")
      .select("id, rendered_body")
      .eq("organization_id", organizationId)
      .eq("campaign_id", campanhaId)
      .eq("eligibility_status", "eligible")
      .in("status", [...AINDA_NAO_ENVIADOS])
      .order("id", { ascending: true })
      .range(de, de + PAGINA_DA_MEDIDA - 1);
    if (error) return { ok: false, erro: error };
    const linhas = (data ?? []) as Array<{ rendered_body: string | null }>;
    if (linhas.some((l) => legendaPassaDoTeto(l.rendered_body ?? textoDaCampanha))) return { ok: true, passa: true };
    if (linhas.length < PAGINA_DA_MEDIDA) return { ok: true, passa: false };
  }
}
