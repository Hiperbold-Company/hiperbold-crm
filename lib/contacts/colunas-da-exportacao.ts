/**
 * As colunas que a pessoa escolhe para o CSV de contatos ("Escolher colunas para exportar").
 *
 * PURO, e usado pelos dois lados: a tela monta o painel daqui, e a rota
 * `POST /api/v1/contacts/export` valida a escolha pela MESMA lista (`colunasDaExportacaoSchema`).
 *
 * Os ids são os MESMOS da lista da tela (`colunas-da-lista.ts`) sempre que a coluna existe nas
 * duas — assim as colunas visíveis viram a pré-seleção sem tradução —, mais as que só fazem
 * sentido no arquivo (`cpf`, `funis_e_etapas`, `funis`, `etapas`). Diferenças deliberadas:
 *  - sem limite de 12 (o limite é da largura da tela, não do arquivo) e sem "Nome"/"ações" fixas;
 *  - `acoes` não existe aqui, e `ultima_mensagem` também não: é CONTEÚDO de conversa, e o arquivo
 *    de contatos nunca levou mensagem;
 *  - `cpf` só é oferecido a quem vê o CPF na ficha (gerente ou acima); a rota recusa o pedido
 *    vindo de papel abaixo. Campo personalizado com chave de documento (cpf, rg...) nunca vira
 *    coluna (`colunaValida`).
 */
import { z } from "zod";

import { colunaValida, PREFIXO_DE_CAMPO } from "@/lib/contacts/colunas-da-lista";
import { ehChaveDeUtm } from "@/lib/contacts/utm-dos-negocios";

/** Colunas do sistema, na ordem em que o painel as oferece. `cabecalho` é o título no CSV. */
export const COLUNAS_DA_EXPORTACAO = [
  { id: "nome", rotulo: "Nome", cabecalho: "Nome" },
  { id: "email", rotulo: "E-mail", cabecalho: "E-mail" },
  { id: "telefone", rotulo: "Telefone", cabecalho: "Telefone" },
  { id: "cpf", rotulo: "CPF / documento", cabecalho: "CPF" },
  { id: "tags", rotulo: "Tags", cabecalho: "Tags" },
  { id: "origem", rotulo: "Origem", cabecalho: "Origem" },
  { id: "entrou_no_crm", rotulo: "Entrou no CRM", cabecalho: "Entrou no CRM" },
  { id: "ultima_atividade", rotulo: "Última atividade", cabecalho: "Última atividade" },
  { id: "aniversario", rotulo: "Aniversário", cabecalho: "Aniversário" },
  { id: "status", rotulo: "Status", cabecalho: "Status" },
  { id: "funis_e_etapas", rotulo: "Funis e etapas", cabecalho: "Funis e etapas" },
  { id: "funis", rotulo: "Funis", cabecalho: "Funis" },
  { id: "etapas", rotulo: "Etapas", cabecalho: "Etapas" },
  { id: "utm_source", rotulo: "UTM origem (utm_source)", cabecalho: "utm_source" },
  { id: "utm_medium", rotulo: "UTM mídia (utm_medium)", cabecalho: "utm_medium" },
  { id: "utm_campaign", rotulo: "UTM campanha (utm_campaign)", cabecalho: "utm_campaign" },
  { id: "utm_content", rotulo: "UTM conteúdo (utm_content)", cabecalho: "utm_content" },
  { id: "utm_term", rotulo: "UTM termo (utm_term)", cabecalho: "utm_term" },
] as const;

export type ColunaDoSistemaNaExportacao = (typeof COLUNAS_DA_EXPORTACAO)[number]["id"];

const IDS_DO_SISTEMA = new Set<string>(COLUNAS_DA_EXPORTACAO.map((c) => c.id));

/** Quando a pessoa nunca escolheu e a tela não tem coluna aproveitável: o arquivo de sempre. */
export const COLUNAS_PADRAO_DA_EXPORTACAO: readonly string[] = [
  "nome",
  "email",
  "telefone",
  "tags",
  "origem",
  "entrou_no_crm",
  "ultima_atividade",
  "funis_e_etapas",
];

/** Teto de colunas por pedido: as do sistema mais muitos campos, sem deixar o corpo crescer sem fim. */
export const TETO_DE_COLUNAS_DA_EXPORTACAO = 200;

/** É uma coluna que o arquivo sabe montar? (`cpf` aqui é só o formato; o papel decide a rota.) */
export function colunaExportavel(id: string): boolean {
  if (IDS_DO_SISTEMA.has(id)) return true;
  return id.startsWith(PREFIXO_DE_CAMPO) && colunaValida(id);
}

export function ehColunaDeCampo(id: string): boolean {
  return id.startsWith(PREFIXO_DE_CAMPO);
}

/** Alguma coluna pede os UTMs dos negócios? */
export function exportacaoPedeUtm(colunas: readonly string[]): boolean {
  return colunas.some(ehChaveDeUtm);
}

export const colunasDaExportacaoSchema = z
  .array(z.string().max(80))
  .min(1)
  .max(TETO_DE_COLUNAS_DA_EXPORTACAO)
  .superRefine((colunas, ctx) => {
    const vistas = new Set<string>();
    colunas.forEach((id, i) => {
      if (!colunaExportavel(id)) {
        ctx.addIssue({ code: "custom", message: `Coluna desconhecida: ${id}`, path: [i] });
      } else if (vistas.has(id)) {
        ctx.addIssue({ code: "custom", message: `Coluna repetida: ${id}`, path: [i] });
      }
      vistas.add(id);
    });
  });

/**
 * A pré-seleção do painel: a última escolha de exportação (se ainda vale) ou, sem ela, as colunas
 * que a tela mostra agora, na mesma ordem — o que a tela tem e o arquivo não sabe montar fica de
 * fora. `cpf` só entra se a pessoa pode vê-lo; campo que deixou de existir some.
 */
export function preSelecaoDaExportacao({
  salvas,
  daTela,
  comCpf,
  camposDisponiveis,
}: {
  salvas: readonly string[] | null;
  daTela: readonly string[];
  comCpf: boolean;
  camposDisponiveis: ReadonlySet<string>;
}): string[] {
  const vale = (id: string) =>
    colunaExportavel(id) &&
    (id !== "cpf" || comCpf) &&
    (!ehColunaDeCampo(id) || camposDisponiveis.has(id.slice(PREFIXO_DE_CAMPO.length)));
  const limpa = (lista: readonly string[]) => [...new Set(lista)].filter(vale);
  const dasSalvas = salvas ? limpa(salvas) : [];
  if (dasSalvas.length > 0) return dasSalvas;
  const daTelaLimpa = limpa(daTela);
  return daTelaLimpa.length > 0 ? daTelaLimpa : limpa(COLUNAS_PADRAO_DA_EXPORTACAO);
}

/** Onde a última escolha mora no navegador — uma por usuário. */
export function chaveDaEscolhaSalva(userId: string): string {
  return `contatos:exportar:colunas:${userId}`;
}

export function lerEscolhaSalva(userId: string): string[] | null {
  try {
    const bruto = window.localStorage.getItem(chaveDaEscolhaSalva(userId));
    if (!bruto) return null;
    const lido: unknown = JSON.parse(bruto);
    return Array.isArray(lido) ? lido.filter((v): v is string => typeof v === "string") : null;
  } catch {
    // `localStorage` bloqueado ou valor ilegível: vale a pré-seleção pela tela.
    return null;
  }
}

export function salvarEscolha(userId: string, colunas: readonly string[]): void {
  try {
    window.localStorage.setItem(chaveDaEscolhaSalva(userId), JSON.stringify(colunas));
  } catch {
    // gravar é o ideal, não o requisito.
  }
}
