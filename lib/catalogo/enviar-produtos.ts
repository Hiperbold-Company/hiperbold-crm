/**
 * ENVIAR PRODUTOS NA CONVERSA — a sequência, sem banco nem canal (quem os conhece é a rota).
 *
 * Um produto por vez: a foto leva o texto como legenda (`enviarComFotos`, a mesma do agente de IA),
 * com a pausa do número entre as mensagens. Para na primeira falha e conta o que saiu, por produto.
 *
 * ⚠️ Depois que a primeira mensagem existe, esta função NÃO lança. Quem a chama está dentro de
 * `comIdempotencia`, que solta a chave quando o efeito lança: a repetição mandaria tudo de novo. Só a
 * recusa da PRIMEIRA mensagem (contato bloqueado, número de outra pessoa) propaga, porque nada saiu.
 */
import { createHash } from "node:crypto";

import { enviarComFotos, type FotoParaEnvio } from "@/lib/agent-engine/agent/fotos-do-produto";
import { ApiError } from "@/lib/api/types";
import type { DesfechoDoProduto } from "@/lib/schemas/envio-de-produtos";
import type { Message } from "@/lib/types/messaging";

/**
 * O pedido inteiro cabe na reserva de idempotência (`JANELA_DA_RESERVA_MS`, 60 s): vencida a reserva,
 * a mesma chave poderia rodar outra vez com esta ainda no canal.
 *
 * - `TETO_DO_ENVIO_MS`: depois disto nenhuma mensagem NOVA começa. A pausa do número conta antes de ser
 *   dormida, e ela pode ser de minutos. Somado aos 30 s de um envio pela API não oficial, dá 55 s.
 * - `LIMITE_DA_RESPOSTA_MS`: nem todo canal tem prazo próprio, e a foto pela API não oficial são duas
 *   chamadas de 30 s. Aqui a rota deixa de esperar a que está em voo e responde que ela pode ter chegado.
 */
export const TETO_DO_ENVIO_MS = 25_000;
export const LIMITE_DA_RESPOSTA_MS = 55_000;

export interface ProdutoParaEnvio {
  id: string;
  nome: string;
  texto: string;
}

export interface MensagemDoProduto {
  texto: string;
  foto: FotoParaEnvio | null;
}

/** `incerta`: o canal não confirmou, e a mensagem pode ter chegado ao cliente. */
export type MensagemEnviada = Pick<Message, "status"> & { incerta?: boolean };

type Desfecho = { kind: "sent" | "queued" | "failed"; incerta?: boolean; mensagem: string | null };

const PRAZO_ESGOTADO = Symbol("prazo esgotado");

/** A promessa, ou `PRAZO_ESGOTADO` se ela não terminar a tempo. Ela segue rodando sozinha. */
async function comPrazo<T>(promessa: Promise<T>, ms: number): Promise<T | typeof PRAZO_ESGOTADO> {
  let relogio: ReturnType<typeof setTimeout> | undefined;
  const fim = new Promise<typeof PRAZO_ESGOTADO>((resolve) => {
    relogio = setTimeout(() => resolve(PRAZO_ESGOTADO), Math.max(0, ms));
  });
  try {
    return await Promise.race([promessa, fim]);
  } finally {
    clearTimeout(relogio);
  }
}

/**
 * Id estável de cada mensagem: se o mesmo pedido rodar de novo (a reserva venceu, o processo caiu), o
 * handler acha a linha que já existe em vez de mandar outra. `partes` leva o CONTEÚDO (o texto ou o
 * arquivo da foto), e não a posição: se numa das vezes a capa não copiar, as posições mudam.
 */
export function idDaMensagemDoProduto(partes: readonly (string | number)[]): string {
  const h = createHash("sha256").update(["produto", ...partes].join("\u001f")).digest("hex");
  const variante = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variante}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export async function enviarProdutos(
  produtos: readonly ProdutoParaEnvio[],
  deps: {
    prepararFotos: (produto: ProdutoParaEnvio) => Promise<{ fotos: FotoParaEnvio[]; tinha: number }>;
    enviar: (produto: ProdutoParaEnvio, mensagem: MensagemDoProduto) => Promise<MensagemEnviada>;
    limiteDaLegenda: number;
    pausa: () => number;
    sleep: (ms: number) => Promise<void>;
    agora: () => number;
  },
): Promise<DesfechoDoProduto[]> {
  const inicio = deps.agora();
  const saida: DesfechoDoProduto[] = [];
  let algumaExiste = false;
  let parou: "interrompido" | "tempo" | null = null;
  const passou = () => deps.agora() - inicio;
  /** Dá para esperar `pausa` e ainda começar uma mensagem? */
  const cabe = (pausa: number) => passou() + pausa < TETO_DO_ENVIO_MS;

  for (const produto of produtos) {
    const desfecho: DesfechoDoProduto = {
      product_id: produto.id,
      nome: produto.nome,
      situacao: "nao_enviado",
      na_fila: false,
      fotos_previstas: 0,
      fotos_enviadas: 0,
      motivo: null,
      mensagem: null,
    };
    saida.push(desfecho);

    const pausa = algumaExiste ? deps.pausa() : 0;
    if (!parou && !cabe(pausa)) parou = "tempo";
    if (parou) {
      desfecho.motivo = parou;
      continue;
    }

    let fotos: FotoParaEnvio[] = [];
    try {
      const preparadas = await comPrazo(deps.prepararFotos(produto), LIMITE_DA_RESPOSTA_MS - passou());
      if (preparadas === PRAZO_ESGOTADO) {
        desfecho.motivo = parou = "tempo";
        continue;
      }
      fotos = preparadas.fotos;
      desfecho.fotos_previstas = preparadas.tinha;
    } catch (erro) {
      if (!algumaExiste) throw erro;
      desfecho.motivo = "falha";
      parou = "interrompido";
      continue;
    }
    // A cópia das fotos também gasta tempo: confere de novo antes de dormir.
    if (!cabe(pausa)) {
      desfecho.motivo = parou = "tempo";
      continue;
    }
    if (pausa > 0) await deps.sleep(pausa);

    let tentadas = 0;
    let sairam = 0;
    const enviarUma = async (texto: string, foto: FotoParaEnvio | null): Promise<Desfecho> => {
      tentadas += 1;
      let enviada: MensagemEnviada | typeof PRAZO_ESGOTADO;
      try {
        enviada = await comPrazo(deps.enviar(produto, { texto, foto }), LIMITE_DA_RESPOSTA_MS - passou());
      } catch (erro) {
        // Só o `ApiError` é recusa antes do canal. Qualquer outro erro pode ser de depois do envio.
        if (!(erro instanceof ApiError)) return { kind: "failed", incerta: true, mensagem: null };
        if (!algumaExiste) throw erro;
        return { kind: "failed", mensagem: erro.message };
      }
      if (enviada === PRAZO_ESGOTADO) return { kind: "failed", incerta: true, mensagem: null };
      algumaExiste = true;
      const { status, incerta } = enviada;
      if (status === "failed" || incerta) return { kind: "failed", incerta, mensagem: null };
      sairam += 1;
      if (foto) desfecho.fotos_enviadas += 1;
      if (status === "queued") desfecho.na_fila = true;
      return { kind: status === "queued" ? "queued" : "sent", mensagem: null };
    };

    let proximaPausa = 0;
    let faltouTempo = false;
    const ultimo = await enviarComFotos<Desfecho>(produto.texto, fotos, {
      enviarTexto: (texto) => enviarUma(texto, null),
      enviarFoto: (foto, legenda) => enviarUma(legenda, foto),
      sleep: deps.sleep,
      jitter: () => proximaPausa,
      // Consultado antes de cada pausa: a que não cabe no teto encerra as fotos sem dormir.
      restantes: () => {
        if (tentadas === 0) return 1;
        proximaPausa = deps.pausa();
        faltouTempo = !cabe(proximaPausa);
        return faltouTempo ? 0 : 1;
      },
      limiteDaLegenda: deps.limiteDaLegenda,
    });

    if (ultimo.kind === "failed") {
      desfecho.situacao = sairam > 0 ? "parcial" : ultimo.incerta ? "incerto" : "nao_enviado";
      desfecho.motivo = "falha";
      desfecho.mensagem = ultimo.mensagem;
      parou = "interrompido";
    } else if (faltouTempo) {
      desfecho.situacao = "parcial";
      desfecho.motivo = parou = "tempo";
    } else {
      desfecho.situacao = "enviado";
    }
  }
  return saida;
}
