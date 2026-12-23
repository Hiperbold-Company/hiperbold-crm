/**
 * O "Li e aceito" antes de conectar um WhatsApp por QR Code. Vale para a INSTALAÇÃO inteira e
 * nasce desligado: sem ninguém ligar, a conexão segue como sempre foi. As duas chaves moram em
 * `platform_config`, como as dos módulos, e se editam em /admin/sistema.
 *
 * O aceite é cobrado onde a conexão NOVA nasce (a rota que cria), nunca na reconexão.
 */
export const CHAVE_EXIGIR_ACEITE = "EXIGIR_ACEITE_DO_RISCO_NO_QR";
export const CHAVE_TEXTO_DO_ACEITE = "TEXTO_ACEITE_DO_RISCO_NO_QR";
export const TAMANHO_MAXIMO_DO_AVISO = 2000;

export const TEXTO_PADRAO_DO_ACEITE =
  "A conexão por QR Code não é a conexão oficial do WhatsApp. O WhatsApp pode restringir ou banir o número, principalmente se ele for novo ou mandar muitas mensagens para quem não o conhece. Para reduzir o risco, use as proteções de envio em Conexões.";

export interface ConfiguracaoDoAceite {
  readonly exigir: boolean;
  /** O texto em vigor. Igual ao padrão, a tela o traduz; escrito por alguém, sai como foi escrito. */
  readonly texto: string;
}

/** Quem aceitou e quando, devolvido por quem criou a conexão e mostrado embaixo do QR. */
export interface AceiteRegistrado {
  readonly nome: string;
  readonly em: string;
}

/** A conexão exige o aceite e o pedido veio sem ele: a tela relê a configuração e mostra o aviso. */
export const ACEITE_OBRIGATORIO = "aceite_do_risco_obrigatorio";
/** O registro não gravou: nenhuma conexão foi criada. */
export const ACEITE_NAO_REGISTRADO = "aceite_do_risco_nao_registrado";
