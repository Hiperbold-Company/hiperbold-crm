/**
 * A MÍDIA DO ENCAMINHAMENTO — de ONDE ela sai para poder ser reenviada (#2835).
 *
 * ─── O defeito que este arquivo conserta ────────────────────────────────────
 *
 * O encaminhamento nascia com uma premissa errada escrita no cabeçalho:
 * a `media_url` da mensagem RECEBIDA seria "a URL do CDN público do WhatsApp", e
 * bastaria repassá-la ao `sendMessageHandler`. Medido no que o inbound grava de
 * verdade: no provedor de canal padrão da instalação é
 * `http://localhost:3000/api/files/...` (o endereço que o provedor de canal manda, porque o
 * compose não define URL pública) e na Meta é `meta-media:<id>`.
 *
 * O `sendMessageHandler` passa toda `media_url` SEM `media_storage_path` pela
 * guarda anti-SSRF antes de criar a linha. A medida dele, literal:
 *
 *   RECUSA http://localhost:3000/api/files/default/ABC.jpg  unsafe_url:https_required
 *   RECUSA meta-media:123456                                unsafe_url:scheme
 *   PASSA  https://cdn.exemplo.com/a.jpg
 *
 * Resultado: encaminhar uma imagem recebida devolvia 422 `unsafe_media_url` e a
 * pessoa via o texto técnico "media_url recusada".
 *
 * ─── O caminho primário: o OBJETO, não a URL do provedor ────────────────────
 *
 * O envio normal tem um segundo caminho, e é o do upload e o da mídia que o
 * worker `media-persist` guarda: `media_storage_path`. O handler ASSINA o objeto
 * no bucket `whatsapp-media` e manda a URL assinada — nenhuma URL crua do
 * provedor, e a guarda anti-SSRF não é sequer consultada (ela só olha
 * `media_url` sem path).
 *
 * E o objeto pode ser COPIADO de pasta: `storage.copy` já é a forma usada para
 * levar a foto do catálogo para a pasta da conversa
 * (`lib/agent-engine/agent/fotos-do-produto.ts`). Então o encaminhamento copia o
 * objeto para a pasta da conversa de DESTINO — posse validada pela MESMA régua
 * do envio (`isMediaPathOwnedBy`) — e manda por `media_storage_path`. A partir
 * daí o encaminhamento manda MÍDIA de verdade.
 *
 * O nome no destino é o nome do arquivo de origem (`{mensagem}.{ext}`, que já é
 * único): encaminhar a mesma mensagem duas vezes reaproveita o objeto em vez de
 * encher a cota do cliente com duplicatas.
 *
 * ─── O nome que o cliente vê viaja junto (#4457) ────────────────────────────
 *
 * Esse nome do OBJETO não é o nome de ninguém: `{mensagem}.{ext}` na mídia
 * recebida, `out-<uuid>.<ext>` na enviada. O nome que a pessoa deu ao arquivo
 * mora em `metadata.media_filename` da origem — gravado pela ingestão (#2613) ou
 * pelo envio (#4484) — e sai daqui junto com a mídia. Quem decide qual nome vai
 * ao canal, e o grava na linha do destino, é o envio (`nomeDoAnexoParaEnviar`);
 * este arquivo só não o deixa para trás.
 *
 * ─── O que sobra para a URL crua, e por quê ─────────────────────────────────
 *
 * Quando a mensagem AINDA não tem objeto nosso — a janela entre a chegada e a
 * persistência, ou uma persistência que falhou —, só resta a `media_url`. Aí
 * vale a régua do envio: se ela passa na guarda anti-SSRF (mídia EXTERNA de
 * verdade, `https://` público), é ela que vai; se não passa (`localhost`, esquema
 * estranho), o encaminhamento RECUSA com motivo traduzido — nunca repassando o
 * texto técnico da guarda para a tela.
 */
import { campanhaDoCaminhoDaImagem } from "@/lib/campanhas/imagem";
import { nomeOriginalDaMensagem } from "@/lib/messaging/media/nome-de-arquivo";
import { isMaterialMediaPathOwnedBy, isMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";
import { assertUrlDeMidiaSegura } from "@/lib/messaging/media/url-de-midia-externa";
import { createAdminClient } from "@/lib/supabase/admin";

/** O bucket em que vivem a mídia da conversa e a do catálogo. */
export const BUCKET_DA_MIDIA = "whatsapp-media";

/** O que o encaminhamento precisa saber da origem para resolver a mídia. */
export interface MidiaDaOrigem {
  organization_id: string;
  conversation_id: string;
  media_url: string | null;
  media_storage_path: string | null;
  media_mime: string | null;
  /**
   * Lido só pelo nome original do arquivo (`media_filename`), por VALOR: o
   * JSONB é entrada de fora. O resto do `metadata` da origem (quem enviou,
   * agente, botões) é da mensagem de origem e não viaja.
   */
  metadata?: unknown;
}

/**
 * O desfecho da resolução da mídia.
 *
 * `copia` e `externa` são os dois enviáveis; `aguardando`, `falhou` e
 * `fora_da_conversa` são recusas com motivo próprio, e `sem_midia` é a mensagem
 * que só tem texto.
 */
export type MidiaParaEncaminhar =
  /**
   * Objeto nosso, já copiado para a pasta do destino. `media_filename` é o nome
   * original da origem, `null` quando ela não tinha um (nunca inventado).
   */
  | {
      tipo: "copia";
      media_storage_path: string;
      media_mime: string | null;
      media_filename: string | null;
    }
  /** URL externa que passa na guarda anti-SSRF do envio. */
  | { tipo: "externa"; media_url: string; media_mime: string | null; media_filename: string | null }
  /** A mídia chegou e ainda não está no nosso Storage: tente de novo. */
  | { tipo: "aguardando" }
  /** Objeto nosso que não copiou: Storage indisponível ou objeto ausente. */
  | { tipo: "falhou" }
  /**
   * Objeto fora da pasta da conversa de origem — a proposta em PDF, que mora no
   * bucket `propostas` (`{org}/{proposta}.pdf`). Nunca vai poder ser copiado,
   * então a recusa não pode dizer "tente de novo". A imagem da campanha desta
   * organização não cai aqui: é copiada como a mídia da conversa (D-251).
   */
  | { tipo: "fora_da_conversa" }
  /**
   * A imagem da campanha não existe mais no Storage (a retenção a apagou, ou a
   * campanha trocou de imagem). Diferente de `falhou`: tentar de novo não
   * adianta, então a recusa não diz "tente de novo" (D-251).
   */
  | { tipo: "indisponivel" }
  | { tipo: "sem_midia" };

/**
 * Copia um objeto dentro do bucket da mídia. `true` = o arquivo está no destino;
 * `"inexistente"` = a ORIGEM não existe (o Storage respondeu "não encontrado");
 * `false` = qualquer outra falha, que pode ser passageira.
 */
export type CopiarObjeto = (origem: string, destino: string) => Promise<boolean | "inexistente">;

/**
 * O Storage disse que o OBJETO de origem não existe — e não que está fora do ar,
 * nem que o bucket sumiu.
 *
 * Forma real do erro (`StorageApiError`, `@supabase/storage-js`): `status` é o
 * HTTP, `statusCode` vem do corpo (`err.statusCode || err.code || status`) e
 * `message` do corpo. O servidor do Storage responde objeto ausente com
 * `statusCode "404"` e "Object not found", às vezes sob HTTP 400 — por isso
 * vale qualquer um dos dois 404. "Bucket not found" também é 404 e NÃO é
 * objeto apagado: é instalação quebrada, e cai em `falhou`.
 */
export function erroDeObjetoInexistente(error: { message?: string; statusCode?: string; status?: number }): boolean {
  const mensagem = error.message ?? "";
  if (/bucket/i.test(mensagem)) return false;
  const e404 = error.statusCode === "404" || error.status === 404;
  return e404 || /^\s*object not found\s*$/i.test(mensagem);
}

/**
 * A cópia por service role: a pasta de destino é de OUTRA conversa e o cliente
 * do request não tem por que poder escrever nela (nem o path sai do request).
 */
export function copiarObjetoNoStorage(): CopiarObjeto {
  return async (origem, destino) => {
    const { error } = await createAdminClient()
      .storage.from(BUCKET_DA_MIDIA)
      .copy(origem, destino);
    if (!error) return true;
    // Já copiado antes: o arquivo que precisamos está lá — é o desfecho de quem
    // encaminha a mesma mensagem duas vezes.
    if (
      /already exists/i.test(error.message) ||
      (error as { statusCode?: string }).statusCode === "409"
    ) {
      return true;
    }
    if (erroDeObjetoInexistente(error as { message?: string; statusCode?: string; status?: number })) {
      return "inexistente";
    }
    return false;
  };
}

/**
 * Resolve a mídia da mensagem de origem para o destino escolhido.
 *
 * A ordem é a do que dá certo primeiro: objeto nosso (o caso comum da mídia
 * recebida, já persistida) → URL externa segura → recusa com motivo.
 */
export async function resolverMidiaDoEncaminhamento(
  origem: MidiaDaOrigem,
  conversationIdDestino: string,
  copiar: CopiarObjeto = copiarObjetoNoStorage(),
): Promise<MidiaParaEncaminhar> {
  // A mesma leitura que o balão e o download fazem da linha: limpa e `null`
  // quando não há nome.
  const media_filename = nomeOriginalDaMensagem(origem.metadata);

  if (origem.media_storage_path) {
    // Só caminho desta organização E desta conversa — ou a imagem de uma
    // CAMPANHA desta organização (D-251: a mensagem de campanha aponta para
    // `{org}/campanhas/{campanha}/{uuid}.jpg`, não para a pasta da conversa).
    // Um path de fora copiaria o arquivo de outro cliente para dentro desta conversa.
    const daConversa = isMediaPathOwnedBy(origem.media_storage_path, origem.organization_id, origem.conversation_id);
    const daCampanha = campanhaDoCaminhoDaImagem(origem.media_storage_path, origem.organization_id) !== null;
    // A cópia única de um material da empresa desta organização.
    const doMaterial = isMaterialMediaPathOwnedBy(origem.media_storage_path, origem.organization_id);
    if (!daConversa && !daCampanha && !doMaterial) {
      return { tipo: "fora_da_conversa" };
    }
    const nome = origem.media_storage_path.split("/").pop() ?? "";
    if (!nome) return { tipo: "falhou" };
    const destino = `${origem.organization_id}/${conversationIdDestino}/${nome}`;
    const copiou = await copiar(origem.media_storage_path, destino);
    // A imagem da campanha que sumiu não volta: "indisponível", não "tente de novo".
    if (copiou === "inexistente" && daCampanha && !daConversa) return { tipo: "indisponivel" };
    if (copiou !== true) return { tipo: "falhou" };
    return { tipo: "copia", media_storage_path: destino, media_mime: origem.media_mime, media_filename };
  }

  if (origem.media_url) {
    try {
      // A MESMA guarda que o envio aplica: a decisão de hoje é a do envio, e
      // amanhã muda junto com ele.
      await assertUrlDeMidiaSegura(origem.media_url);
    } catch {
      return { tipo: "aguardando" };
    }
    return { tipo: "externa", media_url: origem.media_url, media_mime: origem.media_mime, media_filename };
  }

  return { tipo: "sem_midia" };
}
