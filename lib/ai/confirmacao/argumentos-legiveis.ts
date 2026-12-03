/**
 * Os argumentos de uma ação pendente como a equipe os lê no cartão de confirmação (IA › Sugestões).
 *
 * Pura e SEM servidor: roda no componente. Um só derivador para os dois visuais do cartão (chave do
 * redesign ligada ou desligada) — com a chave desligada o cartão fica legível igual, só sem o estilo v2.
 *
 * O que o servidor resolve chega em `rotulos` (ids da organização: negócio, etapa, tarefa com prazo no
 * fuso dela, rótulo de campo personalizado em `campos.<chave>`). O resto se resolve aqui:
 *  - `motivo` da lista fechada de encerramento → rótulo (mesma lista da ferramenta);
 *  - `due_at` → data e hora. O argumento JÁ é hora de parede da organização, sem fuso
 *    (`AAAA-MM-DD` ou `AAAA-MM-DDTHH:MM`; só a data vence às 09:00, como em `instanteDoPrazo`):
 *    formata pelos pedaços, nunca por `new Date(valor)`, que deslocaria pelo fuso do navegador;
 *  - `campos` (de `crm_update_contact`) → um item por campo.
 *
 * Nome desconhecido mostra a própria chave e o valor cru: nada some do que vai rodar na aprovação.
 */
import { ehMotivoDeFechamento, rotuloDoMotivoDeFechamento } from "@/lib/ai/motivos-de-fechamento";

export interface ItemDoArgumento {
  /** Chave estável para a lista (o nome do argumento, ou `campos.<chave>`). */
  chave: string;
  /** O nome técnico, para o `title` de quem quiser conferir. */
  nomeTecnico: string;
  rotulo: string;
  valor: string;
  /** O valor cru embaixo, em mono (ids e códigos resolvidos). `null` = nada a mais. */
  detalhe: string | null;
}

type T = (texto: string) => string;

/** Hora em que vence o prazo informado só com a data (a mesma de `instanteDoPrazo`). */
const HORA_DO_PRAZO_SO_DATA = 9;
const PRAZO_LOCAL = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/;

/** Rótulo legível de cada argumento conhecido das ferramentas; chave desconhecida mostra a própria chave. */
export function rotuloDoArgumento(chave: string, t: T): string {
  switch (chave) {
    case "lead_id":
      return t("Negócio");
    case "stage_id":
      return t("Etapa");
    case "to_stage_id":
      return t("Etapa de destino");
    case "from_stage_id":
      return t("Etapa de origem");
    case "pipeline_id":
      return t("Funil");
    case "contact_id":
      return t("Contato");
    case "owner_user_id":
      return t("Responsável");
    case "user_id":
    case "to_user_id":
    case "target_user_id":
    case "assigned_to_user_id":
      return t("Pessoa");
    case "agent_id":
      return t("Agente");
    case "task_id":
      return t("Tarefa");
    case "reason":
    case "motivo":
      return t("Motivo");
    case "note":
      return t("Observação");
    case "outcome":
      return t("Desfecho");
    case "tags":
      return t("Marcadores");
    case "title":
      return t("Título");
    case "description":
      return t("Descrição");
    case "due_at":
      return t("Prazo");
    default:
      return chave;
  }
}

/**
 * `AAAA-MM-DD[THH:MM]` (hora de parede da organização) → data e hora no idioma de quem lê.
 * O instante montado em UTC e formatado em UTC devolve exatamente os pedaços: nenhum fuso entra.
 * Valor fora da forma volta como veio.
 */
export function prazoLegivel(valor: string, tagDeIdioma: string): string {
  const m = PRAZO_LOCAL.exec(valor.trim());
  if (!m) return valor;
  const [, a, me, d, h, mi] = m;
  const instante = Date.UTC(Number(a), Number(me) - 1, Number(d), h ? Number(h) : HORA_DO_PRAZO_SO_DATA, mi ? Number(mi) : 0);
  if (Number.isNaN(instante)) return valor;
  try {
    return new Intl.DateTimeFormat(tagDeIdioma, {
      timeZone: "UTC",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(instante);
  } catch {
    return valor;
  }
}

function rotuloDoCampoDaFicha(chave: string, rotulos: Record<string, string> | null | undefined, t: T): string {
  const normal = chave.trim().toLowerCase();
  if (normal === "email") return t("E-mail");
  if (normal === "name") return t("Nome");
  return rotulos?.[`campos.${normal}`] ?? chave;
}

function cru(valor: unknown): string {
  return typeof valor === "string" ? valor : JSON.stringify(valor);
}

export function itensDosArgumentos(
  args: Record<string, unknown> | null | undefined,
  rotulos: Record<string, string> | null | undefined,
  t: T,
  tagDeIdioma: string,
): ItemDoArgumento[] {
  const itens: ItemDoArgumento[] = [];
  for (const [chave, valor] of Object.entries(args ?? {})) {
    // `crm_update_contact`: o mapa { campo: valor } vira um item por campo.
    if (chave === "campos" && valor !== null && typeof valor === "object" && !Array.isArray(valor)) {
      for (const [campo, v] of Object.entries(valor as Record<string, unknown>)) {
        itens.push({
          chave: `campos.${campo}`,
          nomeTecnico: campo,
          rotulo: rotuloDoCampoDaFicha(campo, rotulos, t),
          valor: cru(v),
          detalhe: null,
        });
      }
      continue;
    }
    const bruto = cru(valor);
    const rotulo = rotuloDoArgumento(chave, t);
    if (chave === "due_at" && typeof valor === "string") {
      itens.push({ chave, nomeTecnico: chave, rotulo, valor: prazoLegivel(valor, tagDeIdioma), detalhe: null });
      continue;
    }
    const nomeado =
      chave === "outcome" && valor === "won"
        ? t("Ganho")
        : chave === "outcome" && valor === "lost"
          ? t("Perdido")
          : chave === "motivo" && ehMotivoDeFechamento(valor)
            ? rotuloDoMotivoDeFechamento(valor, t)
            : rotulos?.[chave];
    itens.push(
      nomeado
        ? { chave, nomeTecnico: chave, rotulo, valor: nomeado, detalhe: bruto }
        : { chave, nomeTecnico: chave, rotulo, valor: bruto, detalhe: null },
    );
  }
  return itens;
}
