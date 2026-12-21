/**
 * Ação "Avisar atendente no WhatsApp" (`notify_whatsapp`): manda um modelo
 * aprovado (ou texto, onde o canal aceita) a membros da equipe, pela credencial
 * que a conexão já guarda.
 *
 * ─── Para quem ──────────────────────────────────────────────────────────────
 *
 * Sempre membro ativo desta organização, nunca um telefone escrito no grafo. O
 * responsável é relido do negócio: um bloco que sorteia o dono e avisa em
 * seguida não tem o dono novo na foto dos fatos. O telefone é o número da conexão
 * de que a pessoa é dona, que é o de trabalho; só quem não tem conexão com número
 * recebe no WhatsApp do cadastro (`user_organizations.whatsapp_e164`), que pode
 * ser pessoal. `numero-do-atendente.ts` não serve aqui:
 * ele responde quem ATENDE um número (lista de distribuição), não de quem é.
 *
 * Quem tem o MESMO número da conexão que envia é pulado sem erro: já vê o lead
 * ali, e o WhatsApp não entrega mensagem de um número para ele mesmo.
 *
 * ─── Nunca duas vezes ───────────────────────────────────────────────────────
 *
 * O motor roda o bloco no máximo uma vez por passo (`effect_started` antes,
 * `effect_done` depois) e não repete o que foi interrompido; isso cobre todos os
 * destinatários. Aqui não há retentativa, e um envio sem resposta certa (prazo,
 * conexão cortada, 408, 5xx) tem desfecho DESCONHECIDO: não devolve a vaga do
 * ritmo. Só o estouro do prazo encerra a lista; nos outros, o próximo recebe.
 *
 * ─── Ritmo ──────────────────────────────────────────────────────────────────
 *
 * A vaga é a atômica do número (`criarPacingDoCanal().reserva`), só em canal com
 * risco de banimento. A janela de horário não vale: é aviso interno. Os tetos
 * por hora (pessoa e organização) existem para cortar automação em laço.
 *
 * ⚠️ Service role: a organização vem da INSCRIÇÃO (`c.org`) e toda consulta
 * filtra por ela. Privacidade: telefone, nome e texto não entram no log, no
 * evento nem no detalhe; só ids, motivos e contagens.
 */
import { checkRateLimit, type RateLimitResult } from "@/lib/ai/dispatcher/rate-limit";
import {
  criarPacingDoCanal,
  type ResultadoDaReserva,
} from "@/lib/agent-engine/pacing/ledger-supabase";
import { ehCanalDeWhatsapp } from "@/lib/channels/canal-de-whatsapp";
import { canalTemRiscoDeBanimento, modoDeCampanhaDoCanal } from "@/lib/channels/capabilities";
import { canalDesativado } from "@/lib/channels/desativado";
import { STATUS_CONECTADO } from "@/lib/channels/dona-da-conexao";
import { envioFoiRecusado } from "@/lib/channels/desfecho-do-envio";
import { linhaDoEspelho } from "@/lib/channels/linha-do-espelho";
import { isStatusSendable } from "@/lib/channels/meta/template-binding";
import { samePhone } from "@/lib/channels/phone-variants";
import { normalizarTelefoneDeAviso, telefoneDeAvisoValido } from "@/lib/escalacao/estado-do-aviso";
import { carregaWhatsappsDosMembros } from "@/lib/escalacao/membros-do-aviso";
import { TETO_DO_VALOR_DO_MODELO, umaLinhaParaOModelo } from "@/lib/escalacao/modelo-do-aviso";
import { modelosQueOFluxoEnvia, type LinhaDeModeloDoCanal } from "@/lib/followup/modelos-aprovados";
import { logger } from "@/lib/logger";

import { textoDaVariavel, type AcaoDeAvisoNoWhatsapp } from "../aviso-ao-atendente";
import { impressaoDaMensagem, rastreioDoAviso, referenciaDoAviso } from "../entrega-do-aviso";
import { registrarConteudoDoAviso, registrarIdDoAviso } from "../aviso-na-ingestao";
import { renderizar } from "../template-vars";
import type { Contexto, Passo } from "./index";

/** Avisos por hora para a MESMA pessoa, somando todas as automações. */
export const TETO_POR_PESSOA_POR_HORA = 60;
/** Avisos por hora da organização inteira. */
export const TETO_POR_ORGANIZACAO_POR_HORA = 600;
/** Teto do texto livre no WhatsApp. */
const TETO_DO_TEXTO = 4096;
/** Teto de cada valor de variável no texto livre: o lead escolhe o próprio nome. */
const TETO_DO_VALOR_NO_TEXTO = 200;
/** Um envio só começa com pelo menos isto de prazo: começar no último instante vira "sem confirmação". */
export const MARGEM_DO_ENVIO_MS = 5_000;
/** O que vai no lugar da variável que ficou vazia (a plataforma recusa vazio; lead novo pode não ter nome). */
export const VARIAVEL_VAZIA = "—";

const UMA_HORA_SEG = 3600;

export interface DepsDoAviso {
  /** Confere se a pessoa é atendente ativa desta organização (a régua das ações irmãs). */
  membroAtivo: (c: Contexto, userId: string) => Promise<boolean>;
  /** Instante (ms) até o qual este bloco pode enviar; vem do executor e é dividido entre as ações. */
  ate: number;
  limitar?: (
    bucket: string,
    teto: number,
    janelaSeg: number,
  ) => Promise<Pick<RateLimitResult, "allowed">>;
  relogio?: () => number;
  dormir?: (ms: number) => Promise<void>;
}

interface Conexao {
  id: string;
  provider: string;
  status: string | null;
  phone_number: string | null;
  metadata: unknown;
}

interface Resultado {
  user_id: string;
  resultado: "enviado" | "pulado" | "falhou";
  motivo?: string;
  /** Referência do envio que a entrega repete (`entrega-do-aviso.ts`); só no canal que a devolve. */
  aviso?: string;
  /** Impressão do id da mensagem na plataforma: o id cru carrega o telefone. */
  mensagem?: string;
}

/** O envio passou do prazo: pode ter saído. */
class SemConfirmacao extends Error {}

/**
 * Só a etiqueta do erro (`meta_131026`, `template_not_approved`): o resto da
 * mensagem pode trazer o telefone ou o valor da variável.
 */
function codigoDoEnvio(err: unknown): string {
  const msg = err instanceof Error ? err.message : "";
  return /^([a-z]+(?:_[a-z]+){0,4}(?:_\d{1,6})?)(?=:|$)/.exec(msg)?.[1]?.slice(0, 60) ?? "erro_desconhecido";
}

async function lerConexao(c: Contexto, id: string): Promise<Conexao | null> {
  const { CHANNEL_SESSION_REF_COLUMNS } = await import("@/lib/channels");
  const { data, error } = await c.admin
    .from("channel_sessions")
    .select(`id, status, phone_number, metadata, ${CHANNEL_SESSION_REF_COLUMNS}`)
    .eq("organization_id", c.org)
    .eq("id", id)
    .is("archived_at", null)
    .maybeSingle();
  if (error) throw new Error("conexao_indeterminada");
  const linha = data as unknown as Conexao | null;
  return linha && ehCanalDeWhatsapp(linha.provider) ? linha : null;
}

type Conteudo =
  | { m: "text"; body: string }
  | { m: "template"; name: string; language: string; values: Record<string, string> };

async function montarConteudo(
  c: Contexto,
  acao: AcaoDeAvisoNoWhatsapp,
  conexao: Conexao,
): Promise<{ ok: true; conteudo: Conteudo } | { ok: false; erro: string }> {
  const { content } = acao;
  if (content.m === "text") {
    if (modoDeCampanhaDoCanal(conexao.provider) !== "text") return { ok: false, erro: "aviso_exige_modelo" };
    // Cada valor numa linha só e curto: as quebras são do autor, nunca do lead.
    const body = renderizar(content.body, c.fatos, c.agora, (valor) =>
      umaLinhaParaOModelo(valor, TETO_DO_VALOR_NO_TEXTO),
    ).trim();
    if (!body) return { ok: false, erro: "aviso_texto_vazio" };
    if (body.length > TETO_DO_TEXTO) return { ok: false, erro: "texto_longo" };
    return { ok: true, conteudo: { m: "text", body } };
  }
  const { data: linha, error } = await linhaDoEspelho<LinhaDeModeloDoCanal>(
    c.admin,
    "id, name, language, status, parameter_format, components",
    {
      organizationId: c.org,
      channelSessionId: conexao.id,
      name: content.name,
      language: content.language,
    },
  );
  if (error) throw new Error("modelo_indeterminado");
  if (!linha) return { ok: false, erro: "aviso_modelo_inexistente" };
  if (!isStatusSendable(linha.status)) return { ok: false, erro: "aviso_modelo_nao_aprovado" };
  const [modelo] = modelosQueOFluxoEnvia([linha]);
  if (!modelo) return { ok: false, erro: "aviso_modelo_nao_serve" };

  const teto = Math.floor(TETO_DO_VALOR_DO_MODELO / Math.max(1, modelo.variaveis.length));
  const values: Record<string, string> = {};
  for (const { chave } of modelo.variaveis) {
    const texto = textoDaVariavel(content.values, chave);
    if (texto === null) return { ok: false, erro: "aviso_variavel_vazia" };
    values[chave] =
      umaLinhaParaOModelo(renderizar(texto, c.fatos, c.agora), teto) || VARIAVEL_VAZIA;
  }
  return {
    ok: true,
    conteudo: { m: "template", name: content.name, language: content.language, values },
  };
}

/**
 * A conexão de WhatsApp de que cada pessoa é dona: a conectada primeiro, depois a
 * mais antiga. Conexão sem número não serve de destino, salvo a que envia: ela
 * entra (com `telefone: null`) para a dona ser pulada em vez de avisada por fora.
 */
async function numerosDasConexoesProprias(
  c: Contexto,
  userIds: string[],
  conexaoQueEnvia: string,
): Promise<Map<string, { id: string; telefone: string | null }>> {
  const numeros = new Map<string, { id: string; telefone: string | null }>();
  if (userIds.length === 0) return numeros;
  const { data, error } = await c.admin
    .from("channel_sessions")
    .select("id, owner_user_id, provider, status, phone_number, metadata, created_at")
    .eq("organization_id", c.org)
    .in("owner_user_id", userIds)
    .is("archived_at", null);
  if (error) throw new Error("conexao_indeterminada");
  const linhas = (data ?? []) as Array<Conexao & { owner_user_id: string; created_at: string }>;
  const ordem = (l: (typeof linhas)[number]) =>
    `${l.status === STATUS_CONECTADO && !canalDesativado(l.metadata) ? 0 : 1}|${l.created_at}|${l.id}`;
  for (const l of [...linhas].sort((a, b) => (ordem(a) < ordem(b) ? -1 : 1))) {
    if (numeros.has(l.owner_user_id) || !ehCanalDeWhatsapp(l.provider)) continue;
    const telefone = normalizarTelefoneDeAviso(l.phone_number ?? "");
    if (telefoneDeAvisoValido(telefone)) numeros.set(l.owner_user_id, { id: l.id, telefone });
    else if (l.id === conexaoQueEnvia) numeros.set(l.owner_user_id, { id: l.id, telefone: null });
  }
  return numeros;
}

/** O responsável gravado AGORA no negócio da execução. */
async function responsavelDoNegocio(c: Contexto, leadId: string): Promise<string | null> {
  const { data, error } = await c.admin
    .from("crm_leads")
    .select("owner_user_id")
    .eq("organization_id", c.org)
    .eq("id", leadId)
    .maybeSingle();
  if (error) throw new Error("negocio_indeterminado");
  return (data as { owner_user_id: string | null } | null)?.owner_user_id ?? null;
}

export async function executarAvisarAtendente(
  c: Contexto,
  acao: AcaoDeAvisoNoWhatsapp,
  deps: DepsDoAviso,
): Promise<Passo> {
  const base = { tipo: acao.type, conexao_id: acao.channel_session_id };
  const recusa = (erro: string): Passo => ({ ok: false, erro, detalhe: base });
  const relogio = deps.relogio ?? Date.now;
  const dormir = deps.dormir ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const limitar = deps.limitar ?? checkRateLimit;

  // 1. Quem.
  let pessoas: string[];
  if (acao.to === "owner") {
    const leadId = c.fatos?.negocio?.id;
    if (!leadId) return recusa("sem_negocio");
    const dono = await responsavelDoNegocio(c, leadId);
    if (!dono) return recusa("aviso_sem_responsavel");
    pessoas = [dono];
  } else {
    pessoas = [...new Set(acao.to)];
  }

  // 2. Por onde, e o quê.
  const conexao = await lerConexao(c, acao.channel_session_id);
  if (!conexao) return recusa("aviso_conexao_inexistente");
  if (conexao.status !== STATUS_CONECTADO || canalDesativado(conexao.metadata)) {
    return recusa("aviso_conexao_desligada");
  }
  const { getAdapter, resolveSessionRef } = await import("@/lib/channels");
  const adapter = getAdapter(conexao.provider as never);
  if (!adapter.isConfigured()) return recusa("aviso_conexao_desligada");
  const montado = await montarConteudo(c, acao, conexao);
  if (!montado.ok) return recusa(montado.erro);
  const { conteudo } = montado;
  const sessionRef = resolveSessionRef(conexao as never);

  // 3. O telefone de cada um.
  const ativos = new Set<string>();
  for (const id of pessoas) if (await deps.membroAtivo(c, id)) ativos.add(id);
  const daConexao = await numerosDasConexoesProprias(c, [...ativos], conexao.id);
  const doCadastro = await carregaWhatsappsDosMembros(
    c.admin,
    c.org,
    [...ativos].filter((id) => !daConexao.has(id)),
  );

  // Só a plataforma oficial devolve o rastreio nos status da mensagem.
  const rastreavel = conteudo.m === "template" && !adapter.sendTemplate;

  /**
   * O id do aviso, para a ingestão não o gravar no chat em nenhuma das pontas
   * (D-261). Gravado AQUI, assim que a plataforma devolve, e não depois do
   * `comPrazo`: o envio que responde depois do prazo perdeu a corrida, mas saiu,
   * e o id dele ainda tem de chegar à tabela.
   */
  const registrarId = async (externalId: string | null): Promise<string | null> => {
    await registrarIdDoAviso(c.admin, { organizationId: c.org, channelSessionId: conexao.id, externalId });
    return externalId;
  };

  const enviar = async (to: string, telefone: string, referencia: string): Promise<string | null> => {
    if (conteudo.m === "text") {
      // ANTES do envio: o eco do canal por QR pode chegar antes de o id voltar (D-261).
      await registrarConteudoDoAviso(c.admin, {
        organizationId: c.org,
        channelSessionId: conexao.id,
        telefone,
        texto: conteudo.body,
      });
      const enviado = await adapter.send({
        organizationId: c.org,
        sessionRef,
        to,
        kind: "text",
        body: conteudo.body,
      } as never);
      return registrarId(enviado?.externalId ?? null);
    }
    const { enviarModeloDireto } = await import("@/lib/channels/modelo-direto");
    const { externalId } = await enviarModeloDireto(c.admin, {
      organizationId: c.org,
      channelSessionId: conexao.id,
      provider: conexao.provider,
      sessionRef,
      to,
      name: conteudo.name,
      language: conteudo.language,
      values: conteudo.values,
      ...(rastreavel ? { rastreio: rastreioDoAviso(c.enrollmentId, referencia, c.chave) } : {}),
    });
    return registrarId(externalId);
  };

  /** Corre contra o que resta do prazo: o transporte do modelo não tem limite próprio. */
  const comPrazo = async <T>(envio: Promise<T>): Promise<T> => {
    let alarme: ReturnType<typeof setTimeout> | undefined;
    const estouro = new Promise<never>((_, recusar) => {
      alarme = setTimeout(
        () => recusar(new SemConfirmacao("aviso_sem_confirmacao")),
        Math.max(0, deps.ate - relogio()),
      );
    });
    try {
      return await Promise.race([envio, estouro]);
    } finally {
      clearTimeout(alarme);
    }
  };

  const cabe = async (bucket: string, teto: number): Promise<boolean> => {
    try {
      return (await limitar(bucket, teto, UMA_HORA_SEG)).allowed;
    } catch {
      // `checkRateLimit` já cai para a contagem em memória quando o Redis falha;
      // aqui só chega um erro inesperado, e na dúvida não se envia.
      return false;
    }
  };

  const freia = canalTemRiscoDeBanimento(conexao.provider);
  const pacing = freia ? await criarPacingDoCanal(c.admin) : null;
  const jaAvisados: string[] = [];
  let encerrado = false;
  const semMargem = () => deps.ate - relogio() < MARGEM_DO_ENVIO_MS;

  /** Um destinatário, do telefone ao envio. */
  const avisar = async (userId: string): Promise<Omit<Resultado, "user_id">> => {
    const falhou = (motivo: string) => ({ resultado: "falhou" as const, motivo });
    if (!ativos.has(userId)) return falhou("usuario_invalido");
    const propria = daConexao.get(userId);
    if (propria?.id === conexao.id) return { resultado: "pulado", motivo: "aviso_mesmo_numero" };
    const telefone = propria?.telefone ?? doCadastro.get(userId);
    if (!telefone) return falhou("aviso_sem_telefone");
    if (conexao.phone_number && samePhone(telefone, conexao.phone_number)) {
      return { resultado: "pulado", motivo: "aviso_mesmo_numero" };
    }
    if (jaAvisados.some((t) => samePhone(t, telefone))) {
      return { resultado: "pulado", motivo: "aviso_numero_repetido" };
    }
    if (encerrado || semMargem()) return falhou("aviso_tempo_esgotado");
    const to = adapter.resolveRecipient({
      isGroup: false,
      groupChatId: null,
      phoneNumber: telefone,
      waIdentity: null,
      waLid: null,
    });
    if (!to) return falhou("aviso_sem_telefone");
    if (
      !(await cabe(`automacao-aviso-pessoa:${c.org}:${userId}`, TETO_POR_PESSOA_POR_HORA)) ||
      !(await cabe(`automacao-aviso-org:${c.org}`, TETO_POR_ORGANIZACAO_POR_HORA))
    ) {
      return falhou("aviso_limite_por_hora");
    }

    let vaga: Extract<ResultadoDaReserva, { liberado: true }> | null = null;
    // Devolver a vaga é melhor esforço: sem ela o número só fica mais conservador.
    const devolverVaga = async () => {
      if (pacing && vaga) await pacing.libera(c.org, conexao.id, vaga.vagaId).catch(() => {});
    };
    if (pacing) {
      const agora = relogio();
      let reserva: ResultadoDaReserva;
      try {
        reserva = await pacing.reserva(
          c.org,
          conexao.id,
          new Date(agora),
          Math.max(0, deps.ate - MARGEM_DO_ENVIO_MS - agora),
        );
      } catch {
        return falhou("aviso_ritmo_indisponivel");
      }
      if (!reserva.liberado) {
        return falhou(reserva.motivo === "teto_diario" ? "aviso_limite_do_numero" : "aviso_tempo_esgotado");
      }
      vaga = reserva;
      const espera = reserva.liberaEm.getTime() - relogio();
      if (espera > 0) await dormir(espera);
    }
    // A espera e as consultas gastaram prazo: reconfere na hora de enviar.
    if (semMargem()) {
      await devolverVaga();
      return falhou("aviso_tempo_esgotado");
    }

    const referencia = referenciaDoAviso(c.enrollmentId, c.chave, userId);
    const rastro = rastreavel ? { aviso: referencia } : {};
    try {
      const externalId = await comPrazo(enviar(to, telefone, referencia));
      jaAvisados.push(telefone);
      return {
        resultado: "enviado",
        ...rastro,
        ...(rastreavel && externalId ? { mensagem: impressaoDaMensagem(externalId) } : {}),
      };
    } catch (err) {
      const recusado = envioFoiRecusado(err);
      const codigo = codigoDoEnvio(err);
      logger.warn("automacao: aviso ao atendente não confirmado", {
        organization_id: c.org,
        conexao_id: conexao.id,
        codigo,
        recusado,
      });
      if (!recusado) {
        jaAvisados.push(telefone);
        if (err instanceof SemConfirmacao) encerrado = true;
        // Pode ter saído: com a referência, a entrega que chegar depois ainda se explica.
        return { ...falhou("aviso_sem_confirmacao"), ...rastro };
      }
      await devolverVaga();
      return falhou(codigo === "template_not_approved" ? "aviso_modelo_nao_aprovado" : `aviso_envio_falhou:${codigo}`);
    }
  };

  const resultados: Resultado[] = [];
  for (const userId of pessoas) {
    try {
      resultados.push({ user_id: userId, ...(await avisar(userId)) });
    } catch {
      // Um destinatário que quebra não pode apagar do histórico os que já receberam.
      resultados.push({ user_id: userId, resultado: "falhou", motivo: "efeito_falhou" });
    }
  }

  const quantos = (r: Resultado["resultado"]) => resultados.filter((x) => x.resultado === r).length;
  const detalhe = {
    ...base,
    destinatarios: resultados.length,
    enviados: quantos("enviado"),
    pulados: quantos("pulado"),
    falhas: quantos("falhou"),
    resultados,
  };
  const ok = detalhe.enviados > 0 || detalhe.falhas === 0;
  if (ok) return { ok, detalhe };
  return {
    ok,
    erro: resultados.find((r) => r.resultado === "falhou")?.motivo ?? "efeito_falhou",
    detalhe,
  };
}
