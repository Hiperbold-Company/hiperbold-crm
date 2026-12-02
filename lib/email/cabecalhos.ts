/**
 * Cabeçalhos extras de um envio (`List-Unsubscribe`, `List-Unsubscribe-Post`…) — um
 * lugar só para os dois transportes (`resend.ts` e `smtp.ts`).
 *
 * Nome e valor podem carregar dado montado por código a partir de entrada de tela
 * (o link de descadastro leva um token; um `X-` pode levar um id). Um `\r\n` no
 * valor emendaria um cabeçalho novo (um `Bcc:` para terceiro), e um nome livre
 * deixaria sobrescrever `From`, `To` ou `Subject`. Por isso:
 *
 *   - o NOME precisa estar na lista fechada abaixo ou começar com `X-`, e ser só
 *     letra, dígito e hífen;
 *   - o VALOR não pode ter caractere de controle (CR, LF, NUL…) e tem teto de tamanho;
 *   - nome repetido (sem diferenciar maiúscula) é recusado.
 *
 * RECUSA em vez de limpar, como `fromAddress`: cabeçalho com caractere de quebra não
 * é um cabeçalho a consertar, é um a não usar. Falha fechada — o envio não sai.
 */
const PERMITIDOS = new Set(["list-unsubscribe", "list-unsubscribe-post", "list-id"]);
const NOME_VALIDO = /^[A-Za-z0-9-]{1,64}$/;
const LIMITE_DO_VALOR = 2000;

export type CabecalhosDoEnvio = Record<string, string>;

export type ResultadoDosCabecalhos =
  | { ok: true; headers: CabecalhosDoEnvio | undefined }
  | { ok: false; motivo: string };

export function validarCabecalhos(headers: CabecalhosDoEnvio | undefined): ResultadoDosCabecalhos {
  if (headers === undefined) return { ok: true, headers: undefined };
  const vistos = new Set<string>();
  for (const [nome, valor] of Object.entries(headers)) {
    const chave = nome.toLowerCase();
    if (!NOME_VALIDO.test(nome)) return { ok: false, motivo: "cabecalho_nome_invalido" };
    if (!PERMITIDOS.has(chave) && !chave.startsWith("x-")) {
      return { ok: false, motivo: "cabecalho_nao_permitido" };
    }
    if (vistos.has(chave)) return { ok: false, motivo: "cabecalho_repetido" };
    vistos.add(chave);
    if (typeof valor !== "string" || valor.length === 0 || valor.length > LIMITE_DO_VALOR) {
      return { ok: false, motivo: "cabecalho_valor_invalido" };
    }
    if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(valor)) return { ok: false, motivo: "cabecalho_valor_invalido" };
  }
  return { ok: true, headers: vistos.size > 0 ? { ...headers } : undefined };
}
