/**
 * O ENRIQUECIMENTO DE UM CONTATO — escolhe o caminho e monta o que se guarda.
 *
 *   (a) e-mail corporativo → lê o site do domínio e resume;
 *   (b) campo Empresa + chave do provedor → pesquisa no provedor da Prospecção,
 *       pega o melhor resultado e lê o site achado (se (a) não leu um);
 *   (c) nenhum dos dois → `sem_dados`, com o motivo para a tela.
 *
 * Sem banco: rede, provedor e modelo chegam por dependência (a rota injeta os
 * reais; os testes, dublês na fronteira). Nada aqui grava.
 */
import { safePublicLink } from "@/lib/prospecting/schema";

import type { BuscadorDeEmpresa, EmpresaAchada } from "./busca";
import type { LeituraDoSite } from "./leitura-do-site";
import {
  dadosDoEnriquecimentoSchema,
  escolherCaminhos,
  textoDeTerceiro,
  type DadosDoEnriquecimento,
  type FonteDoEnriquecimento,
  type MotivoSemBusca,
} from "./regras";
import type { Resumidor } from "./resumo";

export interface EntradaDoEnriquecimento {
  dominio: string | null;
  empresa: string | null;
  /** Cidade/UF do contato, só para situar a pesquisa por nome. */
  local: string;
}

export interface DependenciasDoEnriquecimento {
  lerSite: (endereco: string, prazo: number) => Promise<LeituraDoSite | null>;
  buscador: BuscadorDeEmpresa;
  resumir: Resumidor;
  /** Epoch ms em que a rota precisa responder. */
  prazo: number;
}

export type ResultadoDoEnriquecimento =
  | {
      ok: true;
      fonte: FonteDoEnriquecimento;
      dados: DadosDoEnriquecimento;
      provedor: string | null;
      custo_tokens: number;
    }
  | { ok: false; motivo: MotivoSemBusca | "nada_encontrado" };

const MARGEM_PARA_O_RESUMO_MS = 8_000;

export async function enriquecerContato(
  entrada: EntradaDoEnriquecimento,
  deps: DependenciasDoEnriquecimento,
): Promise<ResultadoDoEnriquecimento> {
  const caminhos = escolherCaminhos({
    dominio: entrada.dominio,
    empresa: entrada.empresa,
    temChaveDoProvedor: deps.buscador.temChave,
  });
  if (caminhos.motivo) return { ok: false, motivo: caminhos.motivo };

  // A resposta precisa caber no prazo com o resumo: a rede para antes dele.
  const prazoDaRede = deps.prazo - MARGEM_PARA_O_RESUMO_MS;

  let leitura: LeituraDoSite | null = null;
  if (caminhos.site) leitura = await deps.lerSite(caminhos.site, prazoDaRede);

  let achada: EmpresaAchada | null = null;
  if (caminhos.busca && Date.now() < prazoDaRede) {
    achada = await deps.buscador.buscar(caminhos.busca, entrada.local, prazoDaRede);
    const siteAchado = achada ? safePublicLink(achada.prospect.website) : undefined;
    if (!leitura && siteAchado && Date.now() < prazoDaRede) leitura = await deps.lerSite(siteAchado, prazoDaRede);
  }

  if (!leitura && !achada) return { ok: false, motivo: "nada_encontrado" };

  let custo = 0;
  let resumo: Awaited<ReturnType<Resumidor>> = null;
  if (leitura?.resumoBruto) {
    resumo = await deps.resumir(leitura.resumoBruto);
    custo = resumo?.tokens ?? 0;
  }

  const p = achada?.prospect;
  const redes = [...new Set([...(p?.socials ?? []), ...(leitura?.redes ?? [])])].slice(0, 15);
  const dados = dadosDoEnriquecimentoSchema.parse({
    name: textoDeTerceiro(p?.name, 200) ?? leitura?.nome ?? caminhos.site ?? entrada.empresa ?? "",
    category: textoDeTerceiro(p?.category, 500) ?? resumo?.setor ?? null,
    address: textoDeTerceiro(p?.address, 500),
    website: safePublicLink(leitura?.url ?? p?.website ?? null) ?? null,
    maps_url: safePublicLink(p?.maps_url ?? null) ?? null,
    rating: typeof p?.rating === "number" && p.rating >= 0 && p.rating <= 5 ? p.rating : null,
    reviews: typeof p?.reviews === "number" && Number.isInteger(p.reviews) && p.reviews >= 0 ? p.reviews : null,
    emails: [],
    socials: redes,
    ...(leitura ? { site: leitura.site } : {}),
    descricao: resumo?.descricao ?? null,
    setor: resumo?.setor ?? null,
    cidade: resumo?.cidade ?? null,
    telefone: leitura?.telefone ?? p?.phone ?? null,
    parcial: !deps.buscador.temChave,
  });
  return {
    ok: true,
    fonte: achada ? "busca" : "site",
    dados,
    provedor: achada?.provedor ?? null,
    custo_tokens: custo,
  };
}
