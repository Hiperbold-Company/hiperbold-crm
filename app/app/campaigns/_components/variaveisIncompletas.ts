/**
 * Quais variáveis do modelo ainda não têm origem — a regra que trava o
 * "Continuar" do assistente e o salvar do formulário.
 *
 * Fica num módulo puro (sem React) para o teste importar sem o componente.
 *
 * Com imagem na campanha, o cabeçalho de IMAGEM do modelo não é mais exigido:
 * a imagem da campanha ocupa esse lugar no envio (migration 1091,
 * `cabecalhoPelaImagemDaCampanha` em `lib/campanhas/modelo.ts`). A chave do
 * cabeçalho sai do MESMO contrato que o servidor usa (`ehCabecalhoDeImagem` +
 * `slotKey`), nunca do tipo da variável nem de um nome fixo — um cabeçalho de
 * vídeo também é "mídia" e continua exigido.
 */
import type { ModeloParaCampanha, VariavelDoModelo } from "@/hooks/campanhas/useCampanhas";
import { ehCabecalhoDeImagem, type FonteDaCampanha } from "@/lib/campanhas/modelo";
import { slotKey } from "@/lib/channels/meta/build-components";
import { deriveTemplateContract } from "@/lib/channels/meta/template-contract";

export interface OpcoesDasVariaveis {
  /** A campanha tem imagem (salva ou escolhida agora)? */
  comImagemDaCampanha?: boolean;
}

/** As chaves (`slotKey`) dos cabeçalhos de imagem do modelo. */
export function chavesDoCabecalhoDeImagem(modelo: ModeloParaCampanha): Set<string> {
  const contrato = deriveTemplateContract({
    name: modelo.name,
    language: modelo.language,
    ...(modelo.parameter_format ? { parameter_format: modelo.parameter_format } : {}),
    components: (modelo.components ?? []) as Parameters<typeof deriveTemplateContract>[0]["components"],
  });
  return new Set(contrato.slots.filter(ehCabecalhoDeImagem).map((s) => slotKey(s.address, s.key)));
}

/** Variáveis sem origem completa — a tela mostra e o salvar fica travado. */
export function variaveisIncompletas(
  modelo: ModeloParaCampanha,
  variaveis: Record<string, FonteDaCampanha>,
  opcoes?: OpcoesDasVariaveis,
): VariavelDoModelo[] {
  const pelaImagem = opcoes?.comImagemDaCampanha === true ? chavesDoCabecalhoDeImagem(modelo) : new Set<string>();
  return modelo.variaveis.filter((v) => {
    if (pelaImagem.has(v.chave)) return false;
    const f = variaveis[v.chave];
    if (!f || !v.origens.includes(f.kind)) return true;
    if (f.kind === "fixed") return f.value.trim() === "";
    if (f.kind === "lead_custom") return f.key.trim() === "";
    return false;
  });
}
