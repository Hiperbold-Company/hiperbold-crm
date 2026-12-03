/**
 * Agregador do catalogo de tools.
 *
 * Cada dominio declara suas capacidades no proprio arquivo desta pasta. O
 * agregador so junta. Isso existe por uma razao pratica: com varios times
 * entregando capacidades em paralelo, um unico array gigante garante conflito
 * de merge em todo hunk — e conflito resolvido no automatico e onde uma
 * capacidade some em silencio.
 *
 * PARA ADICIONAR UM DOMINIO NOVO: crie `<dominio>.ts` nesta pasta usando
 * `declararTools([...])` e acrescente UMA linha no import e UMA no spread
 * abaixo. Nao edite os arquivos dos outros dominios.
 *
 * Client-safe: zero import de zod, supabase ou next/headers.
 */
import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import { TOOLS_ADMINISTRACAO } from "./administracao";
import { TOOLS_ADMINISTRACAO_FASE3 } from "./administracao-fase3";
import type { CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";
import { TOOLS_AGENDAMENTO } from "./agendamento";
import { TOOLS_ATENDIMENTO } from "./atendimento";
import { TOOLS_COMERCIO } from "./comercio";
import { TOOLS_DADOS_EXTERNOS } from "./dados-externos";
import { TOOLS_EVOLUCAO } from "./evolucao";
import { TOOLS_ESCALACAO } from "./escalacao";
import { TOOLS_FUNIL } from "./funil";
import { TOOLS_GOVERNANCA } from "./governanca";
import { TOOLS_HONORARIOS } from "./honorarios";
import { TOOLS_OPERACAO } from "./operacao";
import { TOOLS_RECEITAS_EXTERNAS } from "./receitas-externas";
import { TOOLS_RETENCAO } from "./retencao";
import { TOOLS_TAREFAS } from "./tarefas";
import type { McpToolCatalogEntry } from "./tipos";

export type { McpToolCatalogEntry } from "./tipos";
export { declararTools } from "./tipos";

export const TOOL_CATALOG: ReadonlyArray<McpToolCatalogEntry> = [
  ...TOOLS_ADMINISTRACAO,
  ...TOOLS_ADMINISTRACAO_FASE3,
  ...TOOLS_AGENDAMENTO,
  ...TOOLS_ATENDIMENTO,
  ...TOOLS_ESCALACAO,
  ...TOOLS_FUNIL,
  ...TOOLS_GOVERNANCA,
  ...TOOLS_EVOLUCAO,
  ...TOOLS_COMERCIO,
  ...TOOLS_DADOS_EXTERNOS,
  ...TOOLS_RECEITAS_EXTERNAS,
  ...TOOLS_HONORARIOS,
  ...TOOLS_OPERACAO,
  ...TOOLS_RETENCAO,
  ...TOOLS_TAREFAS,
];

/**
 * Guarda de agregacao: dois dominios declarando o mesmo `name` e um acidente
 * provavel quando times trabalham em paralelo, e o sintoma seria uma tool
 * silenciosamente sombreando a outra. O gate de CI vive em
 * `tests/unit/catalogo-tools-leigo-friendly.test.ts`; isto aqui e so o
 * feedback rapido em dev.
 */
if (process.env.NODE_ENV !== "production") {
  const vistos = new Set<string>();
  for (const t of TOOL_CATALOG) {
    if (vistos.has(t.name)) {
      throw new Error(
        `mcp/catalogo: tool "${t.name}" declarada em mais de um dominio de lib/mcp/tools/catalogo/`,
      );
    }
    vistos.add(t.name);
  }
}

export const VALID_TOOL_IDS: ReadonlyArray<string> = TOOL_CATALOG.map((t) => t.name);

/**
 * Tools de ADMINISTRAÇÃO (fases 1 a 3 da API): espelham rotas que recusam chave de
 * agente de IA (`lib/api/auth-dual-admin.ts`), e o MCP recusa igual. As escritas de
 * operação (`./operacao`: criar etapa, ligar regra) NÃO entram aqui: são a
 * capacidade W4 de um cliente MCP `actor:ai_agent` com papel de gerente, provada em
 * `tests/e2e/agente-organiza-operacao.spec.ts`; quem as barra é o papel.
 */
const NOMES_DE_ADMINISTRACAO: ReadonlySet<string> = new Set(
  [...TOOLS_ADMINISTRACAO, ...TOOLS_ADMINISTRACAO_FASE3].map((t) => t.name),
);

export function eToolDeAdministracao(name: string): boolean {
  return NOMES_DE_ADMINISTRACAO.has(name);
}

/**
 * A capacidade só existe no turno de atendimento do agente (`apenasNoTurno`)?
 * Então a porta MCP externa (`createMcpServer`) não a registra: a chave de API
 * não a vê nem a chama. Ver `apenasNoTurno` em `./tipos.ts`.
 */
export function eSoDoTurnoDoAgente(name: string): boolean {
  return TOOL_CATALOG.find((t) => t.name === name)?.apenasNoTurno === true;
}

export function catalogEntry(name: string): McpToolCatalogEntry | undefined {
  return TOOL_CATALOG.find((t) => t.name === name);
}

/**
 * A capacidade e de um modulo opcional DESLIGADO nesta instalacao? Entao, aqui,
 * ela nao existe. `ligados` vem de `modulosLigados()`. Os tres lugares que
 * oferecem capacidade passam por aqui: o turno do agente (`pickToolsFromMcp`),
 * o MCP externo (`createMcpServer`) e o catalogo servido a tela.
 */
export function deModuloDesligado(name: string, ligados: readonly ModuloOpcional[]): boolean {
  const modulo = catalogEntry(name)?.modulo;
  return modulo !== undefined && !ligados.includes(modulo);
}

/**
 * A capacidade e de algo que a ORGANIZACAO desligou? Entao, para ela, a
 * ferramenta nao existe. `ligadas` vem de `capacidadesDaOrganizacao()`. Os
 * mesmos tres lugares de `deModuloDesligado` passam por aqui.
 */
export function deCapacidadeDesligada(
  name: string,
  ligadas: readonly CapacidadeDaOrganizacao[],
): boolean {
  const capacidade = catalogEntry(name)?.capacidade;
  return capacidade !== undefined && !ligadas.includes(capacidade);
}
