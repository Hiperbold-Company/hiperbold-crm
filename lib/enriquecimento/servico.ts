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
  /** País da organização, só para situar a pesquisa por nome (nunca a cidade da pessoa). */
  local: string;
}

/**
 * O que já foi GASTO nesta busca (provedor ou modelo). A rota cria e lê: a vaga do dia só
 * volta quando nada pago rodou, e a marca sobrevive a exceção no meio da busca.
 */
export interface GastoDaBusca {
  provedor: boolean;
  modelo: boolean;
}

export function gastoVazio(): GastoDaBusca {
  return { provedor: false, modelo: false };
}

export interface DependenciasDoEnriquecimento {
  lerSite: (endereco: string, prazo: number, sinal?: AbortSignal) => Promise<LeituraDoSite | null>;
  buscador: BuscadorDeEmpresa;
  resumir: Resumidor;
  /** Epoch ms em que a rota precisa responder. */
  prazo: number;
  gasto?: GastoDaBusca;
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

/** O que entra no lugar do campo que não passou no schema: vazio do tipo dele. */
function vazioDoCampo(chave: string): unknown {
  if (chave === "emails" || chave === "socials") return [];
  if (chave === "parcial") return false;
  if (chave === "site") return undefined;
  return null;
}

/**
 * Valida o que se vai gravar SEM lançar: dado de terceiro (site, provedor) fora do formato
 * (link longo, telefone enorme, auditoria do site fora da faixa) DEGRADA o campo ruim — item da
 * lista sai, campo vira vazio — em vez de derrubar a busca que já foi paga.
 */
export function dadosValidos(candidato: Record<string, unknown>, nomeDeReserva: string): DadosDoEnriquecimento {
  const atual: Record<string, unknown> = { ...candidato };
  for (let rodada = 0; rodada < 5; rodada++) {
    const r = dadosDoEnriquecimentoSchema.safeParse(atual);
    if (r.success) return r.data;
    for (const issue of r.error.issues) {
      const [chave, indice] = issue.path;
      if (typeof chave !== "string") continue;
      const valor = atual[chave];
      if (Array.isArray(valor) && typeof indice === "number") {
        atual[chave] = valor.map((v, i) => (i === indice ? undefined : v));
      } else if (chave === "name") {
        atual.name = typeof valor === "string" ? valor.slice(0, 200) : "";
      } else {
        atual[chave] = vazioDoCampo(chave);
      }
    }
    for (const k of ["emails", "socials"]) {
      if (Array.isArray(atual[k])) atual[k] = (atual[k] as unknown[]).filter((v) => v !== undefined);
    }
    if (atual.site === undefined) delete atual.site;
  }
  // Não convergiu: só o nome e o vazio de tudo — nunca um throw depois do gasto.
  return dadosDoEnriquecimentoSchema.parse({
    name: nomeDeReserva.slice(0, 200),
    category: null, address: null, website: null, maps_url: null, rating: null, reviews: null,
    emails: [], socials: [], descricao: null, setor: null, cidade: null, telefone: null,
    parcial: candidato.parcial === true,
  });
}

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

  const gasto = deps.gasto ?? gastoVazio();
  // A resposta precisa caber no prazo com o resumo: a rede para antes dele. O sinal ABORTA o que
  // estiver em andamento (site, provedor) quando o prazo da rede vence — não só deixa de começar.
  const prazoDaRede = deps.prazo - MARGEM_PARA_O_RESUMO_MS;
  const abortador = new AbortController();
  const relogio = setTimeout(() => abortador.abort(new Error("prazo_da_rede")), Math.max(0, prazoDaRede - Date.now()));
  const sinal = abortador.signal;

  let leitura: LeituraDoSite | null = null;
  let achada: EmpresaAchada | null = null;
  try {
    if (caminhos.site) leitura = await deps.lerSite(caminhos.site, prazoDaRede, sinal);

    if (caminhos.busca && Date.now() < prazoDaRede && !sinal.aborted) {
      achada = await deps.buscador.buscar(caminhos.busca, entrada.local, prazoDaRede, {
        sinal,
        aoGastar: () => {
          gasto.provedor = true;
        },
      });
      const siteAchado = achada ? safePublicLink(achada.prospect.website) : undefined;
      if (!leitura && siteAchado && Date.now() < prazoDaRede && !sinal.aborted) {
        leitura = await deps.lerSite(siteAchado, prazoDaRede, sinal);
      }
    }
  } finally {
    clearTimeout(relogio);
  }

  if (!leitura && !achada) return { ok: false, motivo: "nada_encontrado" };

  let custo = 0;
  let resumo: Awaited<ReturnType<Resumidor>> = null;
  if (leitura?.resumoBruto) {
    resumo = await deps.resumir(leitura.resumoBruto, {
      aoGastar: () => {
        gasto.modelo = true;
      },
      sinal: AbortSignal.timeout(Math.max(1_000, deps.prazo - Date.now())),
    });
    custo = resumo?.tokens ?? 0;
  }

  const p = achada?.prospect;
  const redes = [...new Set([...(p?.socials ?? []), ...(leitura?.redes ?? [])])].slice(0, 15);
  const dados = dadosValidos({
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
  }, entrada.empresa ?? caminhos.site ?? "");
  return {
    ok: true,
    fonte: achada ? "busca" : "site",
    dados,
    provedor: achada?.provedor ?? null,
    custo_tokens: custo,
  };
}
