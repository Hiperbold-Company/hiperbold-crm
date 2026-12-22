"use client";
/**
 * O que o servidor diz sobre os campos da campanha: o número aceita texto livre
 * ou modelo aprovado, o modelo escolhido está completo, pode haver imagem, e
 * quais números valem para o tipo.
 *
 * Um só cálculo para o formulário de página e para o assistente em passos: os
 * dois leem o MESMO estado (`CamposDaCampanha`) e não podem discordar sobre o
 * que o número aceita.
 */
import { useModelosDaCampanha } from "@/hooks/campanhas/useCampanhas";
import { useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { useDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";

import type { CamposDaCampanha } from "./camposDaCampanha";
import { modeloTemCabecalhoDeImagem, variaveisIncompletas } from "./ModeloDaCampanha";
import { tipoDoProvider, type TipoDeCampanha } from "./TipoDaCampanha";

export function useCenarioDaCampanha(campos: CamposDaCampanha) {
  // O menu busca a mesma lista antes de esta tela hidratar; com ela no cache, o
  // primeiro render do cliente traria opções que o HTML do servidor não tem.
  const depoisDeMontar = useDepoisDeMontar();
  const sessoes = useChannelSessions();
  const canais = { ...sessoes, data: depoisDeMontar ? sessoes.data : undefined };
  const { canal, modelo } = campos;
  const doCanal = useModelosDaCampanha(canal);

  // ═══ O que o número aceita: texto livre (QR) ou modelo aprovado (oficial) ═══
  const ehOficial = doCanal.data?.modo === "template";
  const todosOsCanais = canais.data ?? [];
  const providerDoCanal = todosOsCanais.find((c) => c.id === canal)?.provider ?? null;
  const modeloEscolhido =
    modelo && doCanal.data
      ? (doCanal.data.modelos.find((m) => m.name === modelo.name && m.language === modelo.language) ?? null)
      : null;
  const modeloPronto =
    modelo !== null && modeloEscolhido !== null && variaveisIncompletas(modeloEscolhido, modelo.variables, {
      comImagemDaCampanha: campos.imagem !== null || campos.arquivoDaImagem !== null,
    }).length === 0;
  // No oficial a imagem é o cabeçalho do modelo: só com modelo de cabeçalho de imagem.
  const modeloComImagem = modeloEscolhido !== null && modeloTemCabecalhoDeImagem(modeloEscolhido);
  const podeTerImagem = !ehOficial || modeloComImagem;

  // ═══ Por onde enviar: o tipo filtra a lista de números ═══
  const contagem = {
    oficial: todosOsCanais.filter((c) => tipoDoProvider(c.provider) === "oficial").length,
    naoOficial: todosOsCanais.filter((c) => tipoDoProvider(c.provider) === "nao_oficial").length,
  };
  const comTipos = contagem.oficial + contagem.naoOficial > 0;
  const tipoDoCanal: TipoDeCampanha | null = canal
    ? doCanal.data
      ? ehOficial
        ? "oficial"
        : "nao_oficial"
      : tipoDoProvider(providerDoCanal)
    : null;
  const tipo: TipoDeCampanha =
    campos.tipoEscolhido ??
    tipoDoCanal ??
    (contagem.naoOficial === 0 && contagem.oficial > 0 ? "oficial" : "nao_oficial");
  const canaisDoTipo = comTipos
    ? todosOsCanais.filter((c) => tipoDoProvider(c.provider) === tipo || c.id === canal)
    : todosOsCanais;

  return {
    canais,
    todosOsCanais,
    ehOficial,
    providerDoCanal,
    modeloEscolhido,
    modeloPronto,
    podeTerImagem,
    contagem,
    comTipos,
    tipoDoCanal,
    tipo,
    canaisDoTipo,
  };
}

export type CenarioDaCampanha = ReturnType<typeof useCenarioDaCampanha>;
