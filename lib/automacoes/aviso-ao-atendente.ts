/**
 * Ação "Avisar atendente no WhatsApp" (`notify_whatsapp`): as regras PURAS que a
 * tela, a publicação e o motor compartilham, para a tela nunca aceitar o que o
 * envio recusa. O envio mora em `efeitos/avisar-atendente.ts`.
 *
 * Quais modelos servem e como se chama cada variável é pergunta já respondida
 * pelo construtor de fluxo (`modelosQueOFluxoEnvia`): aprovado, e só com
 * variável de texto no corpo ou no cabeçalho.
 */
import type { CrmAction } from "./schemas";

export type AcaoDeAvisoNoWhatsapp = Extract<CrmAction, { type: "notify_whatsapp" }>;

/**
 * Tempo que os avisos de UM bloco têm, somados (o bloco aceita várias ações e
 * cada uma até 10 pessoas, com espaçamento entre envios). O motor só começa o
 * bloco quando o lease cobre este prazo mais a folga (`leaseCobreOHttp`): sem
 * isso outro tick reclamaria a execução e gravaria `efeito_interrompido` por
 * cima de um aviso que saiu.
 */
export const PRAZO_DOS_AVISOS_MS = 40_000;

/** O bloco "Ação no CRM" tem algum aviso no WhatsApp? */
export function temAvisoNoWhatsapp(config: { actions: readonly CrmAction[] }): boolean {
  return config.actions.some((a) => a.type === "notify_whatsapp");
}

/** O que a pessoa escreveu para a variável, ou `null` quando deixou em branco. */
export function textoDaVariavel(values: Record<string, string>, chave: string): string | null {
  const v = Object.hasOwn(values, chave) ? values[chave] : undefined;
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

/** O que a publicação precisa saber da conexão que envia. */
export interface ConexaoDoAviso {
  aceitaTexto: boolean;
  /** Os modelos que servem (`modelosQueOFluxoEnvia`) NESTA conexão. */
  modelos: ReadonlyArray<{
    name: string;
    language: string;
    variaveis: ReadonlyArray<{ chave: string }>;
  }>;
}

export type CodigoDoProblemaDoAviso =
  | "conexao_inexistente"
  | "aviso_exige_modelo"
  | "aviso_texto_vazio"
  | "modelo_inexistente"
  | "aviso_variavel_vazia";

/** Chaves do dicionário: quem mostra passa por `t()`, então a frase não leva nome nem número. */
export const MENSAGENS_DO_AVISO: Record<CodigoDoProblemaDoAviso, string> = {
  conexao_inexistente:
    'A conexão do aviso ao atendente não existe mais nesta conta ou não é de WhatsApp. Escolha outra em "Conexão que envia".',
  aviso_exige_modelo:
    "A conexão do aviso ao atendente só envia modelo aprovado. Escolha um modelo em vez de escrever o texto.",
  aviso_texto_vazio: "Escreva o texto do aviso ao atendente.",
  modelo_inexistente:
    "O modelo do aviso ao atendente não existe nesta conexão, não está aprovado ou tem variável que não é texto. Escolha outro modelo.",
  aviso_variavel_vazia: "Preencha todas as variáveis do modelo do aviso ao atendente.",
};

/** O que impede publicar esta ação; `null` = nada. `conexao` ausente = não é desta organização. */
export function problemaDoAviso(
  acao: AcaoDeAvisoNoWhatsapp,
  conexao: ConexaoDoAviso | undefined,
): CodigoDoProblemaDoAviso | null {
  if (!conexao) return "conexao_inexistente";
  const { content } = acao;
  if (content.m === "text") {
    if (!conexao.aceitaTexto) return "aviso_exige_modelo";
    return content.body.trim() === "" ? "aviso_texto_vazio" : null;
  }
  const modelo = conexao.modelos.find(
    (m) => m.name === content.name && m.language === content.language,
  );
  if (!modelo) return "modelo_inexistente";
  return modelo.variaveis.some((v) => textoDaVariavel(content.values, v.chave) === null)
    ? "aviso_variavel_vazia"
    : null;
}
