/**
 * channel-health — o vigia que PERGUNTA se a conexão está de pé.
 *
 * ─── Por que perguntar, se o webhook já conta ──────────────────────────────
 *
 * Porque o webhook emudece exatamente quando mais falta. Ele avisa em segundos
 * enquanto o transporte está vivo; quando o transporte morre, o container cai ou
 * a assinatura do webhook se perde, não chega evento nenhum — e "nenhum evento"
 * é indistinguível de "tudo bem". A coluna segue dizendo `WORKING` para sempre.
 *
 * Foi assim que uma desconexão real passou horas despercebida numa instalação de
 * verdade: nada quebrou, nada alertou, e o dono só descobriu ao estranhar que
 * ninguém escrevia e ir olhar por conta própria.
 *
 * Este cron fecha esse buraco pelo único jeito que existe: fazendo a pergunta.
 * Silêncio deixa de ser resposta.
 *
 * ─── O que ele NÃO faz ─────────────────────────────────────────────────────
 *
 * Não reinicia sessão. Religar sozinho uma conexão que caiu por bloqueio da
 * plataforma é a receita para transformar uma suspensão temporária em definitiva
 * — e reconectar exige, com frequência, um humano com o celular na mão. O vigia
 * informa; a decisão é de quem lê.
 *
 * ─── E o watchdog do worker, que RELIGA? ───────────────────────────────────
 *
 * `lib/agent-engine/edge/crm/session-reconciler.ts` religa — e as duas regras
 * não se contradizem porque falam de estados diferentes. Ele retoma APENAS
 * `STOPPED`, que é a sessão que o transporte não iniciou (contêiner reiniciado,
 * com a credencial intacta no volume), e NUNCA `FAILED` nem `SCAN_QR_CODE`, que
 * são justamente os estados de sessão derrubada pela plataforma ou deslogada. É
 * sobre esses dois que o parágrafo acima fala, e sobre eles nada religa sozinho.
 *
 * Se alguém for afrouxar aquele filtro, é este parágrafo que precisa cair
 * primeiro — e a razão dele continua de pé.
 *
 * Auth: Bearer INTERNAL_CRON_SECRET|INTERNAL_SECRET (fail-closed), como os demais.
 *
 * NOTA DE DEPLOY: o agendamento vive no serviço `scheduler` do
 * `docker-compose.prod.yml` — não há `vercel.json` neste repo (self-host).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok, falhaInterna } from "@/lib/api/wrappers";
import {
  CHANNEL_SESSION_REF_COLUMNS,
  DEFAULT_CHANNEL_PROVIDER,
  getAdapter,
  resolveSessionRef,
  canalConhecidoSemMensagem,
  type ChannelProvider,
  type ChannelSessionRef,
} from "@/lib/channels";
import { capabilitiesOf } from "@/lib/channels/capabilities";
import {
  decidirPassagem,
  enviarEmailDeQuedaPendente,
  falhasSeguidasDepois,
  METADATA_PASSAGEM_DESDE,
  STATUS_SAUDAVEL,
  sincronizarSaudeDaConexao,
} from "@/lib/channels/health";
import { alterarMetadataDaConexao } from "@/lib/channels/metadata-da-conexao";
import { pareamentoQrPendente } from "@/lib/channels/pareamento-qr";
import { vigiarSessaoMuda } from "@/lib/channels/sessao-muda";
import { ehNomeDeSessaoE2E } from "@/lib/channels/sessoes-e2e";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";

export const dynamic = "force-dynamic";

/** Sessões por página de leitura. */
const PAGINA = 50;
/** Teto de páginas por rodada: cada sessão é uma chamada de rede ao transporte. */
const MAX_PAGINAS = 20;

type LinhaDeSessao = ChannelSessionRef & {
  id: string;
  organization_id: string;
  status: string | null;
  display_name: string | null;
  phone_number: string | null;
  archived_at: string | null;
  pareamento_qr_estado: string | null;
  consecutive_health_fails: number | null;
  last_status_change_at: string | null;
  metadata: Record<string, unknown> | null;
};

/**
 * O QUE RODA DEPOIS DO PORTÃO DO PISO OCIOSO (#3773), na ordem do arquivo.
 *
 * O portão abaixo é saída antecipada da ROTA INTEIRA: em instalação ociosa a
 * rota sai antes de tudo isto. `tests/unit/cron-passa-pelo-portao.test.ts` lê o
 * AST deste arquivo e reprova quando o que está de fato abaixo do portão diverge
 * desta lista — passo novo que não roda na instalação parada não pode nascer
 * sem alguém ver.
 */
const PASSOS_DEPOIS_DO_PORTAO = [
  "const admin",
  "const {sessoes, error}",
  "if (error)",
  "let verificadas",
  "const desfechos",
  "let ignoradas",
  "for (s of sessoes)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  // O PISO OCIOSO (#3731): Sem sessão de canal ativa não há saúde de canal a vigiar.
  // A saída vem antes de qualquer consulta da rodada, e o portão responde de um
  // retrato em memória (`lib/cron/piso-ocioso.ts`): esta rota ia ao PostgREST a
  // cada batida só para descobrir que a fila está vazia.
  if (await recursoOcioso("canal_vigiado")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  const admin = createAdminClient();

  const { sessoes, error } = await lerSessoesVigiadas(admin, requestId);
  if (error) {
    logger.error("[channel-health] query falhou", { detail: error.message, requestId });
    return falhaInterna("internal_error", error, { requestId });
  }

  let verificadas = 0;
  const desfechos: Record<string, number> = {};
  let ignoradas = 0;

  for (const s of sessoes) {
    // Canal CONHECIDO que não transporta mensagem não tem saúde de mensagem a
    // vigiar — e a linha de chamada de voz (spec 18) é uma dessas. Este
    // `continue` vem ANTES de `getAdapter` de propósito: é decisão de escopo,
    // não erro, e um `warn` por sessão de voz a cada minuto seria ruído
    // perpétuo. É `canalConhecidoSemMensagem` e não `!transportaMensagem`
    // justamente para que um provider DESCONHECIDO não caia aqui em silêncio:
    // ele segue para o `getAdapter` abaixo, que lança, e o `catch` da iteração
    // deixa o rastro.
    if (canalConhecidoSemMensagem(s.provider)) {
      ignoradas++;
      continue;
    }

    // Pareamento por QR ainda não lido: o servidor responde "conectando", que o vigia
    // leria como número caído (aviso crítico e e-mail por um QR que o cliente está
    // lendo agora). A limpeza própria (`pareamento-qr-limpeza`) cuida desta linha.
    if (pareamentoQrPendente(s)) {
      ignoradas++;
      continue;
    }

    // Só a sessão de fato vigiada (passou dos filtros de escopo e de seed) pode
    // receber o e-mail de queda atrasado, no `finally` abaixo.
    let vigiada = false;
    let numeroNoAr = false;
    const apelido = s.display_name ?? s.phone_number ?? "sem nome";
    try {
      // Sessão de teste não é conexão de ninguém (#1032): os seeds do e2e
      // gravam em `channel_sessions` e nada apaga a linha, então ela continua
      // aqui entre uma suíte e outra — parada, num status que abre aviso. A
      // pergunta abaixo transformaria esse resíduo de teste em alarme
      // permanente na Central de quem opera, e é o alarme que ninguém lê que
      // faz o alarme verdadeiro deixar de ser lido.
      //
      // O nome vem do seam (`resolveSessionRef`), como no resto do vigia: a
      // rota continua sem nomear coluna nem provedor, e a lista é a MESMA que a
      // limpeza de fim de suíte apaga — uma segunda cópia envelheceria ao lado
      // da primeira e passaria verde sozinha.
      const sessionRef = resolveSessionRef(s);
      if (ehNomeDeSessaoE2E(sessionRef)) {
        ignoradas++;
        continue;
      }
      vigiada = true;

      // Pergunta ao CANAL, não ao provider: quem tem sessão para consultar
      // implementa `checkHealth`; quem não tem simplesmente não o expõe, e o
      // vigia segue adiante sem nunca perguntar QUEM ele é — o invariante 1 da
      // doutrina.
      //
      // DENTRO do try, e a diferença é a rodada inteira: `getAdapter` falha
      // FECHADO (`unknown_channel_provider`), e o `catch` desta iteração fica
      // logo abaixo. Enquanto a chamada morava fora, um provider que o banco já
      // aceita e esta imagem ainda não conhece — o clone que aplicou o baseline
      // antes de puxar a imagem nova — abortava `handle()` no meio do laço:
      // TODOS os tenants seguintes daquela rodada ficavam sem vigia, e o
      // operador via 500 no cron sem nenhuma pista de qual linha o derrubou.
      const adapter = getAdapter((s.provider ?? DEFAULT_CHANNEL_PROVIDER) as ChannelProvider);
      if (!adapter.checkHealth || !sessionRef) continue;

      const saude = await adapter.checkHealth({
        organizationId: s.organization_id,
        sessionRef,
      });
      verificadas++;
      numeroNoAr =
        saude.reachable &&
        saude.status === STATUS_SAUDAVEL &&
        capabilitiesOf((s.provider ?? DEFAULT_CHANNEL_PROVIDER) as ChannelProvider).saudeMedeONumero;

      // Estado de PASSAGEM (a instância se reconectando sozinha) só vira queda
      // na 2ª leitura seguida. Na 1ª, nada muda: nem a coluna `status` (que
      // dispararia `channel_session.status_changed`), nem a Central, nem o
      // e-mail — e, sem episódio aberto, também não sai "voltou" depois. Ver
      // `DETALHE_ESTADO_DE_PASSAGEM` em `lib/channels/health.ts`.
      const marcaAntes = s.metadata?.[METADATA_PASSAGEM_DESDE] ?? null;
      const passagem = decidirPassagem(saude, s.status, marcaAntes, new Date());
      if ((passagem.marca ?? null) !== marcaAntes) {
        await gravarMarcaDePassagem(admin, s, passagem.marca);
      }

      // O status novo vale para o banco, mas SÓ quando deu para perguntar:
      // gravar por cima com um erro de rede transitório trocaria informação boa
      // por ruído, e é o mesmo cuidado que a tela de conexões já toma.
      //
      // E as checagens SEGUIDAS sem resposta são contadas: uma ou duas são
      // soluço de rede e não avisam ninguém (`LIMIAR_FALHAS_SEGUIDAS_SEM_RESPOSTA`
      // em `lib/channels/health.ts`). Só escreve quando o número muda.
      let statusFinal = s.status;
      const falhasAntes = s.consecutive_health_fails ?? 0;
      const falhasSeguidas = falhasSeguidasDepois(falhasAntes, saude);
      const patch: Record<string, unknown> = {};
      if (!passagem.segurar && saude.reachable && saude.status && saude.status !== s.status) {
        statusFinal = saude.status;
        patch.status = saude.status;
        patch.last_status_change_at = new Date().toISOString();
      }
      if (falhasSeguidas !== falhasAntes) patch.consecutive_health_fails = falhasSeguidas;
      if (Object.keys(patch).length > 0) {
        await admin
          .from("channel_sessions")
          .update(patch)
          .eq("id", s.id)
          .eq("organization_id", s.organization_id);
      }

      if (passagem.segurar) {
        desfechos.passagem_tolerada = (desfechos.passagem_tolerada ?? 0) + 1;
        continue;
      }

      const desfecho = await sincronizarSaudeDaConexao(
        admin,
        { id: s.id, organization_id: s.organization_id, status: statusFinal },
        saude,
        apelido,
        "varredura",
        falhasSeguidas,
      );
      desfechos[desfecho] = (desfechos[desfecho] ?? 0) + 1;

      // O número que o transporte jura conectado e não entrega: só avisa, nunca reinicia
      // (decisão do dono, e a razão no cabeçalho). Onde o envio não é confirmado mensagem a
      // mensagem não há como medir.
      if (capabilitiesOf((s.provider ?? DEFAULT_CHANNEL_PROVIDER) as ChannelProvider).confirmaAckPorMensagem) {
        const muda = await vigiarSessaoMuda(admin, {
          id: s.id,
          organization_id: s.organization_id,
          status: saude.reachable ? statusFinal : null,
          apelido,
          mudancaDeStatusEm: patch.last_status_change_at ? Date.now() : Date.parse(s.last_status_change_at ?? ""),
        });
        if (muda !== "sem_mudanca") desfechos[`muda_${muda}`] = (desfechos[`muda_${muda}`] ?? 0) + 1;
      }
    } catch (err) {
      // Uma sessão problemática não derruba o lote — as outras ainda precisam
      // ser vigiadas, e é justamente numa rodada assim que alguma pode ter caído.
      logger.warn("[channel-health] falhou numa sessão", {
        sessionId: s.id,
        detail: err instanceof Error ? err.message : "erro",
        requestId,
      });
    } finally {
      // O e-mail de queda espera a conexão ficar 30 minutos fora
      // (`ESPERA_PARA_EMAIL_DE_QUEDA_MS`), e quem o manda é esta rodada. No
      // `finally` porque os caminhos que saem cedo (passagem segurada, adapter
      // sem pergunta, leitura que falhou) também podem ter uma queda vencida —
      // a do empurrão do provedor, por exemplo, que a varredura não fecha.
      // Não lança: o retrato `s.metadata` decide sem ir ao banco quando não há
      // queda vencida.
      if (vigiada) {
        const email = await enviarEmailDeQuedaPendente(admin, s, apelido, s.metadata, numeroNoAr);
        if (email === "enviado") desfechos.email_de_queda = (desfechos.email_de_queda ?? 0) + 1;
      }
    }
  }

  return ok({ sessoes: sessoes.length, verificadas, ignoradas, ...desfechos }, { requestId });
}

/**
 * Todas as conexões não arquivadas, em páginas por `id`.
 *
 * Era uma leitura só, de 50 linhas e sem ordem: com mais conexões que isso, as
 * que ficavam de fora não eram vigiadas nem recebiam o e-mail de queda vencido,
 * e quais ficavam de fora dependia do banco. Erro na primeira página derruba a
 * rodada; depois dela, a rodada segue com o que já foi lido.
 *
 * Arquivada não é vigiada: ela foi desligada de propósito, e avisar que uma
 * conexão aposentada está parada é exatamente o ruído que faz o operador
 * ignorar a Central.
 */
async function lerSessoesVigiadas(
  admin: ReturnType<typeof createAdminClient>,
  requestId: string,
): Promise<{ sessoes: LinhaDeSessao[]; error: { message: string } | null }> {
  const sessoes: LinhaDeSessao[] = [];
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    let consulta = admin
      .from("channel_sessions")
      .select(
        `id, organization_id, status, display_name, phone_number, archived_at, pareamento_qr_estado, consecutive_health_fails, last_status_change_at, metadata, ${CHANNEL_SESSION_REF_COLUMNS}`,
      )
      .is("archived_at", null);
    const ultima = sessoes.at(-1);
    if (ultima) consulta = consulta.gt("id", ultima.id);
    const { data, error } = await consulta.order("id", { ascending: true }).limit(PAGINA);
    if (error) {
      if (pagina === 0) return { sessoes, error };
      logger.error("[channel-health] leitura das conexões parou no meio", { detail: error.message, pagina, requestId });
      return { sessoes, error: null };
    }
    const linhas = (data ?? []) as unknown as LinhaDeSessao[];
    sessoes.push(...linhas);
    if (linhas.length < PAGINA) return { sessoes, error: null };
  }
  logger.warn("[channel-health] teto de conexões por rodada atingido", { lidas: sessoes.length, requestId });
  return { sessoes, error: null };
}

/**
 * Grava (ou apaga) a marca de passagem em `channel_sessions.metadata`.
 *
 * Relê o `metadata` na hora de escrever, em vez de regravar o retrato do select da
 * rodada, e não grava quando a leitura falha: as outras chaves (`ai_gate*`,
 * `guardar_historico`, id do webhook) moram na mesma coluna.
 */
async function gravarMarcaDePassagem(
  admin: ReturnType<typeof createAdminClient>,
  s: LinhaDeSessao,
  marca: string | null,
): Promise<void> {
  const r = await alterarMetadataDaConexao(admin, s, (metadata) => {
    if (marca === null) delete metadata[METADATA_PASSAGEM_DESDE];
    else metadata[METADATA_PASSAGEM_DESDE] = marca;
    return metadata;
  });
  if (r.desfecho === "falhou") {
    logger.warn("[channel-health] a marca de passagem não foi gravada", { sessionId: s.id, detail: r.motivo });
  }
}

export const GET = handle;
export const POST = handle;
