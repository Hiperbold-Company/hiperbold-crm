"use client";
/**
 * Aviso no campo de público quando um nome digitado não existe como etiqueta da
 * empresa. Só informa: não trava o salvar nem a contagem.
 *
 * A comparação é a do servidor (`lib/campanhas/consulta-de-audiencia.ts`): o
 * nome como digitado ou em minúsculas. "VIP" acha "vip"; "sao paulo" não acha
 * "são paulo".
 *
 * A conferência usa a busca (`?busca=`), que enxerga o vocabulário inteiro; a
 * leitura sem busca só vê os contatos recentes e acusaria etiqueta antiga.
 * Sem resposta (carregando ou erro) não há aviso.
 */
import { useEffect, useState } from "react";

import { useActiveOrg, usePapelNaOrganizacao } from "@/hooks/auth/AuthProvider";
import { useContactTagVocabulary } from "@/hooks/contacts/useContactTagVocabulary";
import { useT } from "@/hooks/i18n/useT";
import { normalizarTag } from "@/lib/contacts/tag-normalizada";

/** Espera a pessoa parar de digitar: cada nome é uma consulta. */
const ESPERA_MS = 400;
/** O teto de uma página da busca: com ela cheia, ausência não prova nada. */
const TETO_DA_BUSCA = 200;

export type SituacaoDaEtiqueta = "existe" | "desconhecida" | "incerta";

export function situacaoDaEtiqueta(nome: string, vocabulario: readonly string[]): SituacaoDaEtiqueta {
  if (vocabulario.includes(nome) || vocabulario.includes(normalizarTag(nome))) return "existe";
  return vocabulario.length >= TETO_DA_BUSCA ? "incerta" : "desconhecida";
}

/** Os nomes como o formulário os manda ao servidor (vírgula e pontas aparadas), sem repetir. */
function nomes(texto: string): string[] {
  return [...new Set(texto.split(",").map((n) => n.trim()).filter(Boolean))];
}

export function AvisoDeEtiquetas({ texto }: { texto: string }) {
  // `useActiveOrg` lança fora do provedor de sessão; este não. Sem sessão, sem aviso.
  const papel = usePapelNaOrganizacao();
  return papel ? <AvisosDaEmpresa texto={texto} /> : null;
}

function AvisosDaEmpresa({ texto }: { texto: string }) {
  const orgId = useActiveOrg()?.orgId ?? null;
  // Começa com o texto carregado (edição): a espera é só para o que se digita.
  const [parado, setParado] = useState(texto);
  useEffect(() => {
    const espera = setTimeout(() => setParado(texto), ESPERA_MS);
    return () => clearTimeout(espera);
  }, [texto]);

  if (!orgId) return null;
  // Nome apagado ou alterado sai na hora; o novo só entra depois da espera.
  const atuais = new Set(nomes(texto));
  return nomes(parado)
    .filter((nome) => atuais.has(nome))
    .map((nome) => <AvisoDeUmaEtiqueta key={nome} orgId={orgId} nome={nome} />);
}

function AvisoDeUmaEtiqueta({ orgId, nome }: { orgId: string; nome: string }) {
  const t = useT();
  const busca = useContactTagVocabulary(orgId, normalizarTag(nome));
  if (!busca.isSuccess) return null;
  if (situacaoDaEtiqueta(nome, busca.data) !== "desconhecida") return null;
  const frase = t("A etiqueta “{nome}” não existe nesta empresa. Confira como está escrita.");
  return (
    <p role="status" className="text-base break-words text-warning-fg">
      {frase.replace("{nome}", () => nome)}
    </p>
  );
}
