/**
 * O ESTADO da instância — traduzido uma vez só, e lido por dois caminhos.
 *
 * ─── Por que isto não mora dentro do adapter ────────────────────────────────
 *
 * O mesmo vocabulário chega de duas portas: a varredura PERGUNTA
 * (`/instance/status`, no adapter) e o servidor EMPURRA (evento `connection`,
 * no webhook). Com a tradução escrita duas vezes, a primeira divergência
 * aparece do pior jeito possível: a varredura diz "peça o QR" e o empurrão diz
 * "está tudo bem" para o MESMO estado, e o aviso da Central passa a piscar
 * sozinho a cada cinco minutos.
 *
 * ─── O estado que eu NÃO conheço ────────────────────────────────────────────
 *
 * O vocabulário do servidor é aberto e não está no contrato publicado. Estado
 * que não está na lista NÃO vira "tudo bem" nem "caiu": vira `reachable:false`
 * com o nome dele no detalhe, que é o que alguém lê no arquivo do webhook
 * quando quiser descobrir o que apareceu de novo.
 */
import { DETALHE_ESTADO_DE_PASSAGEM } from "../health";
import type { ChannelHealth } from "../types";

/**
 * `instance.status` do servidor → o que o vigia de conexão entende.
 *
 * `disconnected` entra como "precisa parear" e não como falha de credencial: o
 * token continua valendo, quem saiu foi o aparelho. Quem lê o aviso precisa
 * escanear o QR, e é isso que `SCAN_QR_CODE` diz.
 */
export function saudeDoEstadoUazapi(estado: string | null | undefined): ChannelHealth {
  switch ((estado ?? "").trim().toLowerCase()) {
    case "connected":
      return { reachable: true, status: "WORKING", detail: null };
    // `connecting` é a instância se reconectando sozinha: estado de PASSAGEM,
    // marcado para o vigia só rebaixar quando persistir (ver
    // `DETALHE_ESTADO_DE_PASSAGEM`). `disconnected` é queda e avisa na hora.
    case "connecting":
      return { reachable: true, status: "SCAN_QR_CODE", detail: DETALHE_ESTADO_DE_PASSAGEM };
    case "disconnected":
      return { reachable: true, status: "SCAN_QR_CODE", detail: null };
    case "hibernated":
      return { reachable: true, status: "STOPPED", detail: "instancia_hibernada" };
    default:
      return { reachable: false, status: null, detail: `estado_desconhecido_${(estado ?? "").trim().toLowerCase() || "vazio"}` };
  }
}
