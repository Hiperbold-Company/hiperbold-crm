/**
 * FAIXA DE CUSTO DOS MODELOS DA CHAVE DA INSTALAÇÃO (decisão do dono, 09/12/2026).
 *
 * Fonte única do SELO que a tela mostra ao lado do nome do modelo ("Custo médio") e da lista de
 * modelos que a chave da instalação libera por padrão (`MODELOS_DA_INSTALACAO` vazio).
 *
 * Régua do dono, em USD por milhão de tokens (entrada/saída): baixo ~0,10/0,50; médio ~1/5;
 * alto ~2/10; muito alto ~3/20. A faixa é a que o dono escolheu para cada modelo, não um cálculo
 * sobre o preço (o Kimi K3.1 Pro, por exemplo, tem entrada barata e saída cara).
 *
 * Modelo fora do mapa fica sem selo. Um modelo de conversa fora do mapa só chega à chave da
 * instalação se o administrador da instalação o escrever em `MODELOS_DA_INSTALACAO`, e a tela de
 * configuração avisa na hora de salvar que ele não tem faixa (`idsSemFaixaDeCusto`).
 */

export type FaixaDeCusto = "baixo" | "medio" | "alto" | "muito_alto";

export interface DadosDaFaixa {
  /** Rótulo em pt-BR (chave de tradução). */
  rotulo: string;
  /** Tom do selo (tokens de cor do tema: success, info, warning, destructive). */
  tom: "success" | "info" | "warning" | "destructive";
}

export const FAIXAS: Record<FaixaDeCusto, DadosDaFaixa> = {
  baixo: { rotulo: "Custo baixo", tom: "success" },
  medio: { rotulo: "Custo médio", tom: "info" },
  alto: { rotulo: "Custo alto", tom: "warning" },
  muito_alto: { rotulo: "Custo muito alto", tom: "destructive" },
};

export interface ModeloComFaixa {
  /** Id como a OpenRouter o escreve (`fabricante/modelo`). */
  id: string;
  /** Nome para a tela. */
  nome: string;
  faixa: FaixaDeCusto;
}

/**
 * Os 14 modelos liberados por padrão, na ordem em que o seletor os oferece (o primeiro é o padrão
 * de todo agente novo). Ids conferidos em https://openrouter.ai/api/v1/models em 09/12/2026.
 */
export const MODELOS_COM_FAIXA: readonly ModeloComFaixa[] = [
  { id: "openai/gpt-6-luna", nome: "GPT 6 Luna", faixa: "baixo" },
  { id: "google/gemini-2.5-flash-lite", nome: "Gemini 2.5 Flash Lite", faixa: "baixo" },
  { id: "anthropic/claude-haiku-5.5", nome: "Claude 5.5 Haiku", faixa: "baixo" },
  { id: "z-ai/glm-5.3-flash", nome: "GLM-5.3 Flash", faixa: "baixo" },
  { id: "openai/gpt-6.1-terra", nome: "GPT 6.1 Terra", faixa: "medio" },
  { id: "google/gemini-3.8-flash", nome: "Gemini 3.8 Flash", faixa: "medio" },
  { id: "z-ai/glm-5.4", nome: "GLM 5.4", faixa: "medio" },
  { id: "qwen/qwen4-max", nome: "Qwen4 Max", faixa: "medio" },
  { id: "openai/gpt-6.2-sol", nome: "GPT 6.2 Sol", faixa: "alto" },
  { id: "anthropic/claude-sonnet-5.5", nome: "Claude 5.5 Sonnet", faixa: "alto" },
  { id: "google/gemini-4-hydrogen", nome: "Gemini 4 Hydrogen", faixa: "alto" },
  { id: "moonshotai/kimi-k3.1-pro", nome: "Kimi K3.1 Pro", faixa: "alto" },
  { id: "google/gemini-4-neon", nome: "Gemini 4 Neon", faixa: "muito_alto" },
  { id: "anthropic/claude-opus-5.5", nome: "Claude 5.5 Opus", faixa: "muito_alto" },
];

/** A lista padrão da chave da instalação: os 14, Luna primeiro. */
export const IDS_COM_FAIXA: readonly string[] = MODELOS_COM_FAIXA.map((m) => m.id);

/** O modelo que ganha o selo "Recomendado". */
export const MODELO_RECOMENDADO = "openai/gpt-6-luna";

/**
 * A entrada do mapa para um id, sem caixa. Aceita o id com fabricante (`openai/gpt-6-luna`) e o
 * nome puro (`gpt-6-luna`), que é como provedores diretos e alguns registros o escrevem. Id com
 * outro fabricante (`openai/claude-opus-5.5`) não casa.
 */
export function modeloComFaixa(modelId: string | null | undefined): ModeloComFaixa | null {
  const id = (modelId ?? "").trim().toLowerCase();
  if (id === "") return null;
  return (
    MODELOS_COM_FAIXA.find((m) => m.id === id) ??
    (id.includes("/") ? null : MODELOS_COM_FAIXA.find((m) => m.id.endsWith(`/${id}`))) ??
    null
  );
}

export function faixaDoModelo(modelId: string | null | undefined): FaixaDeCusto | null {
  return modeloComFaixa(modelId)?.faixa ?? null;
}

/** É o modelo recomendado (Luna)? Mesma regra de id de `modeloComFaixa`. */
export function ehModeloRecomendado(modelId: string | null | undefined): boolean {
  return modeloComFaixa(modelId)?.id === MODELO_RECOMENDADO;
}

/** Entradas de `MODELOS_DA_INSTALACAO` sem faixa de custo (o `*` não conta). */
export function idsSemFaixaDeCusto(lista: readonly string[]): string[] {
  return lista.filter((id) => id !== "*" && modeloComFaixa(id) === null);
}
