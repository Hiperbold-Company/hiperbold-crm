import { randomUUID } from "node:crypto";

import type { CamposDoProduto, PlanoDaRodada } from "@/lib/catalogo/feed";
import { caminhoJaGuardado, nomeDaFotoDoFeed } from "@/lib/catalogo/foto-do-feed";
import { apagarDoBucket } from "@/lib/catalogo/fotos-no-bucket";
import { guardarFotosPorUrl } from "@/lib/catalogo/fotos-por-url";
import { ORIGEM_DO_FEED, ORIGEM_DO_WHATSAPP, type OrigemSincronizada } from "@/lib/catalogo/origem";
import type { RedeDoFeed } from "@/lib/catalogo/rede-do-feed";

/**
 * APLICAR O PLANO — a única parte da sincronização que ESCREVE no catálogo.
 *
 * ─── Por que o banco entra por uma interface, e não por um client ───────────
 *
 * Quem aplica é a rota (cliente do usuário, RLS ligada) e o cron (service role,
 * que bypassa RLS). São dois clients com tipos e poderes diferentes; o que os
 * dois precisam fazer é sempre o mesmo trio: inserir, atualizar e desativar.
 * Passar o client cru faria o cron herdar a checagem de papel da sessão (que
 * ele não tem) e a rota herdar o poder de apagar qualquer linha. Com a
 * interface, cada um implementa o trio com o próprio client e a REGRA — o que
 * criar, o que atualizar, o que desativar — mora num lugar só.
 *
 * ─── NADA AQUI APAGA ────────────────────────────────────────────────────────
 *
 * Não existe método de DELETE nesta interface. "Saiu do feed" vira
 * `ativo = false`, porque a linha do produto é referenciada por histórico de
 * conversa e por proposta enviada: apagá-la deixaria a proposta apontando para
 * o nada e o relatório do mês passado sem o produto que foi vendido.
 *
 * ─── A foto é baixada ANTES da linha existir ────────────────────────────────
 *
 * O caminho no bucket é `<org>/<produto>/<uuid>.<ext>`, então o id do produto
 * precisa existir antes do download — o id é gerado aqui, como na rota de
 * produto avulso e na planilha. E a falha de UMA foto recusa o ITEM (não a
 * rodada): um produto com a capa errada é pior que o item esperando a correção
 * do feed. Se o insert falhar depois do upload, os arquivos são removidos —
 * senão ficariam órfãos no bucket, pagos por ninguém.
 *
 * ─── A foto que não mudou não é baixada de novo (migration 1141) ────────────
 *
 * Junto dos caminhos vai `fotos_origem`, as URLs do feed de onde eles vieram. É
 * contra ela que o plano compara (`lib/catalogo/feed.ts`). Quando o feed troca
 * as fotos de um produto, os caminhos ANTIGOS saem do bucket depois que o update
 * deu certo; se o update falhar, saem os NOVOS que acabaram de subir. Nos dois
 * casos o bucket fica só com o que a linha referencia.
 *
 * ─── O orçamento da rodada ──────────────────────────────────────────────────
 *
 * Cada foto é um download de até 15 s. Quem chama passa um prazo final e um
 * teto de fotos; o item que não cabe mais fica ADIADO (`adiados`), sem escrita
 * nenhuma — ele continua no feed, então não é desativado, e a próxima rodada o
 * aplica. A desativação é uma consulta só e roda mesmo com itens adiados.
 */

/** O que a tabela `catalog_products` recebe de uma criação pelo feed. */
export interface LinhaDoProduto {
  id: string;
  organization_id: string;
  codigo: string;
  nome: string;
  descricao: string | null;
  preco_cents: number | null;
  /** Só o catálogo do WhatsApp grava: sem preço lá = `variavel` aqui. */
  tipo_de_preco?: "fixo" | "variavel";
  moeda: string;
  origem: string;
  id_externo: string;
  ativo: boolean;
  /** `false` quando o feed não mandou quantidade: sem isso o default (`true`, saldo 0) vira "sem estoque" (#5605). */
  controla_estoque: boolean;
  fotos?: string[];
  /** As URLs do feed de onde vieram as `fotos`, na mesma ordem (migration 1141). */
  fotos_origem?: string[];
  quantidade?: number;
}

/** O que o UPDATE aceita. `ativo: true` = o produto voltou ao feed. */
export interface CamposDoUpdate {
  nome?: string;
  descricao?: string | null;
  preco_cents?: number | null;
  tipo_de_preco?: "fixo" | "variavel";
  /** CAMINHOS no bucket — já baixados, nunca URLs. */
  fotos?: string[];
  /** As URLs de onde vieram as `fotos` — sempre junto delas. */
  fotos_origem?: string[];
  quantidade?: number;
  controla_estoque?: true;
  ativo?: true;
}

/**
 * O mínimo que aplicar exige do banco. Cada método devolve `null` quando deu
 * certo e a MENSAGEM do erro quando não deu — o desfecho é por item, e a
 * rodada continua.
 */
export interface BancoDoFeed {
  criar(linha: LinhaDoProduto): Promise<string | null>;
  atualizar(id: string, campos: CamposDoUpdate): Promise<string | null>;
  desativar(ids: readonly string[]): Promise<string | null>;
}

export interface FalhaDaAplicacao {
  referencia: string;
  motivo: string;
}

export interface ResultadoDaAplicacao {
  criados: string[];
  atualizados: string[];
  desativados: string[];
  falhas: FalhaDaAplicacao[];
  /** Itens que não couberam no orçamento (tempo ou fotos): nada escrito, ficam para a próxima rodada. */
  adiados: string[];
}

export interface ContextoDaAplicacao {
  orgId: string;
  /** A moeda da ORGANIZAÇÃO, nunca a do feed: o feed de uma revenda não manda na moeda da loja. */
  moeda: string;
  t: (texto: string) => string;
  /** Só para o log de limpeza do bucket; a rota passa o `requestId`. */
  requestId: string;
  /** Epoch em ms. Passou dele, o resto dos itens a criar/atualizar fica adiado. */
  prazoFinal?: number;
  /** Teto de fotos BAIXADAS nesta rodada. Item cujas fotos não cabem fica adiado. */
  maximoDeFotos?: number;
  /** O que `catalog_products.origem` recebe nos produtos criados. Padrão: `feed`. */
  origem?: OrigemSincronizada;
  /**
   * Quando as `fotos` do plano são identidades estáveis e não endereços (o catálogo do WhatsApp,
   * cuja URL assinada muda a cada leitura): devolve o endereço desta rodada. O nome do arquivo e
   * `fotos_origem` seguem a identidade.
   */
  urlDaFoto?: (identidade: string) => string;
  /** Teste: troca a resolução e a rede das fotos. */
  rede?: RedeDoFeed;
}

export async function aplicarPlano(
  banco: BancoDoFeed,
  plano: PlanoDaRodada,
  ctx: ContextoDaAplicacao,
): Promise<ResultadoDaAplicacao> {
  const resultado: ResultadoDaAplicacao = {
    criados: [],
    atualizados: [],
    desativados: [],
    falhas: [],
    adiados: [],
  };

  const sinal =
    ctx.prazoFinal !== undefined ? AbortSignal.timeout(Math.max(0, ctx.prazoFinal - Date.now())) : undefined;
  let fotosBaixadas = 0;
  const origem = ctx.origem ?? ORIGEM_DO_FEED;
  /** O tipo de preço acompanha o preço só no WhatsApp; no feed ele segue como sempre foi. */
  const tipoDePreco = (preco: number | null): { tipo_de_preco?: "fixo" | "variavel" } =>
    origem === ORIGEM_DO_WHATSAPP ? { tipo_de_preco: preco === null ? "variavel" : "fixo" } : {};

  /** O item cabe no orçamento? Reserva as fotos dele quando cabe. */
  const cabe = (fotos: readonly string[] | null | undefined): boolean => {
    if (ctx.prazoFinal !== undefined && Date.now() >= ctx.prazoFinal) return false;
    const n = fotos?.length ?? 0;
    if (n > 0 && ctx.maximoDeFotos !== undefined && fotosBaixadas + n > ctx.maximoDeFotos) return false;
    fotosBaixadas += n;
    return true;
  };

  /**
   * Devolve os CAMINHOS na ordem das URLs, ou o motivo da recusa. A URL que já
   * tem foto gravada no produto reaproveita o caminho; só a nova é baixada
   * (#5604) — trocar a capa não baixa nada.
   */
  const guardarFotos = async (
    produtoId: string,
    urls: readonly string[],
    atuais: readonly string[] | null = null,
  ): Promise<{ ok: true; caminhos: string[] } | { ok: false; motivo: string }> => {
    const novas = urls.filter((url) => caminhoJaGuardado(atuais, url) === null);
    const identidadePorUrl = new Map(novas.map((foto) => [ctx.urlDaFoto ? ctx.urlDaFoto(foto) : foto, foto]));
    const guardadas = await guardarFotosPorUrl({
      orgId: ctx.orgId,
      produtoId,
      urls: novas.map((foto) => (ctx.urlDaFoto ? ctx.urlDaFoto(foto) : foto)),
      t: ctx.t,
      conexao: "feed",
      nomear: (url) => nomeDaFotoDoFeed(identidadePorUrl.get(url) ?? url),
      ...(sinal ? { sinal } : {}),
      ...(ctx.rede ? { rede: ctx.rede } : {}),
    });
    if (!guardadas.ok) {
      // A URL assinada é longa, temporária e não diz nada a quem lê: fora do motivo.
      const motivo = ctx.urlDaFoto ? guardadas.motivo.replace(/:?\s*https?:\/\/\S+/g, "") : guardadas.motivo;
      return { ok: false, motivo };
    }
    const baixadas = guardadas.caminhos;
    return {
      ok: true,
      caminhos: urls.map((url) => caminhoJaGuardado(atuais, url) ?? baixadas[novas.indexOf(url)]!),
    };
  };

  for (const item of plano.criar) {
    if (!cabe(item.fotos)) {
      resultado.adiados.push(item.id_externo);
      continue;
    }
    const id = randomUUID();
    let caminhos: string[] | undefined;
    if (item.fotos && item.fotos.length > 0) {
      const fotos = await guardarFotos(id, item.fotos);
      if (!fotos.ok) {
        resultado.falhas.push({ referencia: item.id_externo, motivo: fotos.motivo });
        continue;
      }
      caminhos = fotos.caminhos;
    }

    const erro = await banco.criar({
      id,
      organization_id: ctx.orgId,
      codigo: item.codigo,
      nome: item.nome,
      descricao: item.descricao,
      preco_cents: item.preco_cents,
      ...tipoDePreco(item.preco_cents),
      moeda: ctx.moeda,
      origem,
      id_externo: item.id_externo,
      ativo: true,
      ...(caminhos && caminhos.length > 0 && item.fotos ? { fotos: caminhos, fotos_origem: [...item.fotos] } : {}),
      controla_estoque: item.quantidade !== null,
      ...(item.quantidade !== null ? { quantidade: item.quantidade } : {}),
    });

    if (erro !== null) {
      // Os arquivos já subiram e a linha não existe: sem esta limpeza, um código
      // repetido deixaria fotos órfãs no bucket pagas por ninguém.
      if (caminhos && caminhos.length > 0) {
        await apagarDoBucket(ctx.orgId, id, caminhos, ctx.requestId);
      }
      resultado.falhas.push({ referencia: item.id_externo, motivo: erro });
      continue;
    }
    resultado.criados.push(item.id_externo);
  }

  for (const item of plano.atualizar) {
    if (!cabe(item.campos.fotos)) {
      resultado.adiados.push(item.id_externo);
      continue;
    }
    const campos: CamposDoUpdate = {};
    if (item.campos.nome !== undefined) campos.nome = item.campos.nome;
    if (item.campos.descricao !== undefined) campos.descricao = item.campos.descricao;
    if (item.campos.preco_cents !== undefined) {
      campos.preco_cents = item.campos.preco_cents;
      Object.assign(campos, tipoDePreco(item.campos.preco_cents));
    }
    if (item.campos.quantidade !== undefined) campos.quantidade = item.campos.quantidade;
    if (item.campos.controla_estoque) campos.controla_estoque = true;

    let novos: string[] = [];
    if (item.campos.fotos !== undefined) {
      const fotos = await guardarFotos(item.id, item.campos.fotos, item.fotosAnteriores);
      if (!fotos.ok) {
        resultado.falhas.push({ referencia: item.id_externo, motivo: fotos.motivo });
        continue;
      }
      if (fotos.caminhos.length > 0) {
        novos = fotos.caminhos;
        campos.fotos = fotos.caminhos;
        campos.fotos_origem = [...item.campos.fotos];
      }
    }

    // `ativo` não está em `campos` do plano: quem sabe que o produto voltou é o
    // desfecho (`mudou`), e é aqui que ele vira escrita.
    const query: CamposDoUpdate = item.mudou.includes("ativo") ? { ...campos, ativo: true } : campos;

    const erro = await banco.atualizar(item.id, query);
    if (erro !== null) {
      // A linha continua apontando para as fotos antigas: só as que subiram AGORA
      // não são de ninguém. Os caminhos reaproveitados (#5604) seguem na linha e
      // não podem sair do bucket, senão o produto fica sem foto para sempre.
      const subiramAgora = novos.filter((caminho) => !(item.fotosAnteriores ?? []).includes(caminho));
      if (subiramAgora.length > 0) await apagarDoBucket(ctx.orgId, item.id, subiramAgora, ctx.requestId);
      resultado.falhas.push({ referencia: item.id_externo, motivo: erro });
      continue;
    }
    // Só depois do update: antes dele, a linha ainda apontava para estes caminhos.
    if (novos.length > 0) {
      const sairam = (item.fotosAnteriores ?? []).filter((caminho) => !novos.includes(caminho));
      if (sairam.length > 0) await apagarDoBucket(ctx.orgId, item.id, sairam, ctx.requestId);
    }
    resultado.atualizados.push(item.id_externo);
  }

  if (plano.desativar.length > 0) {
    const ids = plano.desativar.map((item) => item.id);
    const erro = await banco.desativar(ids);
    if (erro !== null) {
      for (const item of plano.desativar) {
        resultado.falhas.push({ referencia: item.id_externo, motivo: erro });
      }
    } else {
      resultado.desativados.push(...plano.desativar.map((item) => item.id_externo));
    }
  }

  return resultado;
}

/** Os campos do produto que o plano toca — usado pelo teste para não repetir a lista. */
export const CAMPOS_QUE_O_FEED_ESCREVE: (keyof CamposDoProduto)[] = [
  "nome",
  "descricao",
  "preco_cents",
  "fotos",
  "quantidade",
  "controla_estoque",
];
