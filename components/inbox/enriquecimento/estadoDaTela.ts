import type { MotivoSemBusca, StatusDoEnriquecimento } from "@/lib/enriquecimento/regras";

/**
 * Qual tela o bloco "Sobre a empresa" mostra. Regra pura, sem React, para o
 * componente só desenhar o estado que esta função devolve.
 */
export type ErroDaBusca = {
  codigo: "limite_org" | "limite_hora" | "limite_contato" | "sem_dados" | "em_andamento" | "falhou";
  proxima_busca_em?: string | null;
  motivo?: MotivoSemBusca;
};

/** O que a tela sabe do dado: a forma da Prospecção, com o que a busca nova acrescenta. */
export type DadoDaEmpresa = {
  fonte?: "site" | "busca";
  coletado_em?: string;
  collected_at?: string;
  parcial?: boolean;
};

export type EntradaDoEstado = {
  anonimizado: boolean;
  carregando: boolean;
  erroAoCarregar: boolean;
  enrichment: DadoDaEmpresa | null;
  status: StatusDoEnriquecimento | null;
  buscando: boolean;
  erroDaBusca: ErroDaBusca | null;
};

export type EstadoDaTela =
  | { tipo: "oculto" }
  | { tipo: "erro_ao_carregar" }
  | { tipo: "carregando" }
  | { tipo: "buscando" }
  | { tipo: "vazio" }
  | { tipo: "sem_como_buscar"; motivo: MotivoSemBusca | null }
  | { tipo: "limite_org" }
  /** Teto por hora (pessoa ou empresa): passa sozinho; o botão segue ativo. */
  | { tipo: "limite_hora" }
  | { tipo: "limite_contato"; proxima_busca_em: string | null }
  /** Uma busca paga rodou e não achou nada (registro fonte='nenhum'): espera a data. */
  | { tipo: "nao_encontrado"; proxima_busca_em: string }
  | { tipo: "erro_da_busca" }
  | {
      tipo: "resultado";
      fonte: "site" | "busca";
      coletado_em: string | null;
      atualizando: boolean;
      erroAoAtualizar: ErroDaBusca | null;
      parcial: boolean;
      podeAtualizar: boolean;
      proxima_busca_em: string | null;
    };

export function estadoDaTela(e: EntradaDoEstado): EstadoDaTela {
  if (e.anonimizado) return { tipo: "oculto" };
  if (e.erroAoCarregar) return { tipo: "erro_ao_carregar" };
  const { enrichment: dado, status, erroDaBusca: erro } = e;
  if (dado) {
    return {
      tipo: "resultado",
      fonte: dado.fonte ?? "busca",
      coletado_em: dado.coletado_em ?? dado.collected_at ?? null,
      atualizando: e.buscando,
      erroAoAtualizar: erro,
      parcial: Boolean(dado.parcial || status?.parcial),
      podeAtualizar: Boolean(status?.pode_atualizar && !status.limite_org_atingido),
      proxima_busca_em: status?.proxima_busca_em ?? null,
    };
  }
  if (e.carregando) return { tipo: "carregando" };
  if (e.buscando || erro?.codigo === "em_andamento") return { tipo: "buscando" };
  if (erro?.codigo === "limite_org" || status?.limite_org_atingido) return { tipo: "limite_org" };
  if (erro?.codigo === "limite_hora") return { tipo: "limite_hora" };
  if (erro?.codigo === "limite_contato") {
    return { tipo: "limite_contato", proxima_busca_em: erro.proxima_busca_em ?? status?.proxima_busca_em ?? null };
  }
  if (erro?.codigo === "sem_dados") return { tipo: "sem_como_buscar", motivo: erro.motivo ?? null };
  if (erro?.codigo === "falhou") return { tipo: "erro_da_busca" };
  if (status && !status.pode_buscar && status.motivo_sem_busca) {
    return { tipo: "sem_como_buscar", motivo: status.motivo_sem_busca };
  }
  if (status && !status.pode_buscar && status.proxima_busca_em) {
    return { tipo: "nao_encontrado", proxima_busca_em: status.proxima_busca_em };
  }
  return { tipo: "vazio" };
}
