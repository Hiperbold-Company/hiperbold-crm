/**
 * Nomes que a tela mostra para as vozes e os modelos da ligação (OpenAI
 * Realtime), no lugar dos códigos do provedor.
 *
 * Só apresentação: o valor GRAVADO em `ai_agents.config` continua sendo o
 * código (`marin`, `gpt-realtime`), que é o que o worker de voz manda à OpenAI.
 * São nomes próprios de produto, iguais em todo idioma, por isso não passam
 * por `t()`. Código que este mapa não conhece aparece como veio — nunca some.
 */
import type { AgentVoice, AgentVoiceModel } from "@/lib/ai/guardrails-schema";

const ROTULO_DA_VOZ: Readonly<Record<AgentVoice, string>> = {
  marin: "Marin",
  cedar: "Cedar",
  alloy: "Alloy",
  ash: "Ash",
  ballad: "Ballad",
  coral: "Coral",
  echo: "Echo",
  sage: "Sage",
  shimmer: "Shimmer",
  verse: "Verse",
};

const ROTULO_DO_MODELO: Readonly<Record<AgentVoiceModel, string>> = {
  "gpt-realtime": "GPT Realtime",
  "gpt-realtime-mini": "GPT Realtime Mini",
  "gpt-realtime-2.1": "GPT Realtime 2.1",
  "gpt-realtime-2.1-mini": "GPT Realtime 2.1 Mini",
  "gpt-4o-realtime-preview": "GPT-4o Realtime Preview",
  "gpt-4o-mini-realtime-preview": "GPT-4o mini Realtime Preview",
};

export function rotuloDaVoz(codigo: string): string {
  return Object.hasOwn(ROTULO_DA_VOZ, codigo) ? ROTULO_DA_VOZ[codigo as AgentVoice] : codigo;
}

export function rotuloDoModeloDeVoz(codigo: string): string {
  return Object.hasOwn(ROTULO_DO_MODELO, codigo)
    ? ROTULO_DO_MODELO[codigo as AgentVoiceModel]
    : codigo;
}
