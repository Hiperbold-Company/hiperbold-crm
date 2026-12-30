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
 * Depois disto nenhum produto NOVO começa; os que faltam voltam como `tempo`. Fica abaixo dos 60 s da
 * reserva de idempotência (`JANELA_DA_RESERVA_MS`), para a resposta existir antes de a chave vencer.
 */
export const TETO_DO_ENVIO_MS = 40_000;

export interface ProdutoParaEnvio {
  id: string;
  nome: string;
  texto: string;
}

export interface MensagemDoProduto {
  texto: string;
  foto: FotoParaEnvio | null;
  /** Posição da mensagem dentro do produto; com o id dele, identifica a mensagem. */
  parte: number;
}

type Desfecho = { kind: "sent" | "queued" | "failed"; mensagem: string | null };

/**
 * Id estável de cada mensagem: se o mesmo pedido rodar de novo (a reserva venceu, o processo caiu), o
 * handler acha a linha que já existe em vez de mandar outra.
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
    enviar: (produto: ProdutoParaEnvio, mensagem: MensagemDoProduto) => Promise<Pick<Message, "status">>;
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

    if (!parou && deps.agora() - inicio >= TETO_DO_ENVIO_MS) parou = "tempo";
    if (parou) {
      desfecho.motivo = parou;
      continue;
    }

    let fotos: FotoParaEnvio[] = [];
    try {
      const preparadas = await deps.prepararFotos(produto);
      fotos = preparadas.fotos;
      desfecho.fotos_previstas = preparadas.tinha;
    } catch (erro) {
      if (!algumaExiste) throw erro;
      desfecho.motivo = "falha";
      parou = "interrompido";
      continue;
    }
    if (algumaExiste) await deps.sleep(deps.pausa());

    let parte = 0;
    let sairam = 0;
    const enviarUma = async (texto: string, foto: FotoParaEnvio | null): Promise<Desfecho> => {
      let status: string;
      try {
        ({ status } = await deps.enviar(produto, { texto, foto, parte: parte++ }));
      } catch (erro) {
        if (!algumaExiste) throw erro;
        return { kind: "failed", mensagem: erro instanceof ApiError ? erro.message : null };
      }
      algumaExiste = true;
      if (status === "failed") return { kind: "failed", mensagem: null };
      sairam += 1;
      if (foto) desfecho.fotos_enviadas += 1;
      if (status === "queued") desfecho.na_fila = true;
      return { kind: status === "queued" ? "queued" : "sent", mensagem: null };
    };

    const ultimo = await enviarComFotos<Desfecho>(produto.texto, fotos, {
      enviarTexto: (texto) => enviarUma(texto, null),
      enviarFoto: (foto, legenda) => enviarUma(legenda, foto),
      sleep: deps.sleep,
      jitter: deps.pausa,
      limiteDaLegenda: deps.limiteDaLegenda,
    });

    if (ultimo.kind === "failed") {
      desfecho.situacao = sairam > 0 ? "parcial" : "nao_enviado";
      desfecho.motivo = "falha";
      desfecho.mensagem = ultimo.mensagem;
      parou = "interrompido";
    } else {
      desfecho.situacao = "enviado";
    }
  }
  return saida;
}
