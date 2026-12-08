/**
 * O valor de um campo personalizado do contato, escrito para LEITURA (a seção
 * "Campos personalizados do contato" da ficha). Pura: a tela só desenha o que
 * volta daqui.
 *
 * As regras de formato são as do editor (`CustomFieldsEditor`): moeda pela moeda
 * do campo, opção pelo RÓTULO (`valorLegivel`, a mesma leitura das compras do
 * contato), data em dd/MM/yyyy. Valor vazio nunca vira texto: volta `vazio` e a
 * tela escolhe o travessão.
 */
import { moedaDoCampo, valorDoCampoDeMoeda } from "@/lib/leads/campo-de-moeda";
import { valorLegivel } from "@/lib/leads/compras-do-contato";
import type { CustomFieldDef } from "@/lib/schemas/settings";

export type ValorParaLeitura =
  | { tipo: "vazio" }
  | { tipo: "texto"; texto: string }
  | { tipo: "link"; texto: string; href: string };

export interface RotulosDeLeitura {
  sim: string;
  nao: string;
}

const VAZIO: ValorParaLeitura = { tipo: "vazio" };

/** `2026-03-05` e `2026-03-05T10:00:00Z` viram `05/03/2026`; o que não é data segue cru. */
function dataLegivel(texto: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(texto);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : texto;
}

/** Só http(s) vira link: `javascript:` e afins ficam como texto. */
function hrefSeguro(texto: string): string | null {
  try {
    const u = new URL(texto);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

export function valorDoCampoParaLeitura(
  campo: Pick<CustomFieldDef, "type" | "options"> & { moeda?: unknown },
  valor: unknown,
  moedaDaOrg: string,
  rotulos: RotulosDeLeitura,
): ValorParaLeitura {
  if (valor === null || valor === undefined) return VAZIO;

  if (campo.type === "boolean") {
    if (typeof valor !== "boolean") return VAZIO;
    return { tipo: "texto", texto: valor ? rotulos.sim : rotulos.nao };
  }

  if (campo.type === "currency") {
    const n = typeof valor === "number" ? valor : typeof valor === "string" && valor.trim() ? Number(valor) : NaN;
    if (!Number.isFinite(n)) return VAZIO;
    return { tipo: "texto", texto: valorDoCampoDeMoeda(n, moedaDoCampo(campo, moedaDaOrg)) };
  }

  const legivel = valorLegivel(valor, campo.options);
  if (legivel === null) return VAZIO;

  if (campo.type === "date") return { tipo: "texto", texto: dataLegivel(legivel) };
  if (campo.type === "url") {
    const href = hrefSeguro(legivel);
    return href ? { tipo: "link", texto: legivel, href } : { tipo: "texto", texto: legivel };
  }
  return { tipo: "texto", texto: legivel };
}
