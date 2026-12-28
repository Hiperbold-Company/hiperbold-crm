"use client";
/**
 * Aviso no campo de público quando um nome digitado não existe como etiqueta da
 * empresa, ou existe sem nenhum contato. Só informa: não trava o salvar nem a
 * contagem.
 *
 * O público (`lib/campanhas/consulta-de-audiencia.ts`) olha só `contacts.tags`,
 * no nome como digitado ou em minúsculas. A busca (`?busca=`) vai além: traz
 * também nome que só existe em negócio, conversa, automação ou no cadastro de
 * etiquetas. Por isso quem decide é `uso_em_contatos`, e não a presença do nome.
 *
 * O que esse número prova: ZERO prova que ninguém tem a etiqueta, porque ele
 * conta todos os contatos da empresa (todo membro os enxerga pela RLS), sem
 * diferenciar maiúscula. MAIOR QUE ZERO não prova que o público alcança alguém:
 * entram na conta grupos, fichas já mescladas e etiqueta antiga em maiúscula. Aí
 * não há aviso, e quem responde é a contagem da prévia.
 *
 * Sem resposta (carregando ou erro) não há aviso.
 */
import { useEffect, useState } from "react";

import { useActiveOrg, usePapelNaOrganizacao } from "@/hooks/auth/AuthProvider";
import { useUsoDasEtiquetas, type UsoDasEtiquetas } from "@/hooks/contacts/useUsoDasEtiquetas";
import { useT } from "@/hooks/i18n/useT";
import { normalizarTag } from "@/lib/contacts/tag-normalizada";

/** Espera a pessoa parar de digitar: cada nome é uma consulta. */
const ESPERA_MS = 400;
/** O teto de uma página da busca: com ela cheia, ausência não prova nada. */
const TETO_DA_BUSCA = 200;
/** Cada nome é uma consulta que varre os contatos: o campo confere só os primeiros. */
export const TETO_DE_NOMES = 10;

export type SituacaoDaEtiqueta = "com_contato" | "sem_contato" | "desconhecida" | "incerta";

export function situacaoDaEtiqueta(nome: string, { tags, usoEmContatos }: UsoDasEtiquetas): SituacaoDaEtiqueta {
  const chave = normalizarTag(nome);
  if (!tags.includes(chave)) return tags.length >= TETO_DA_BUSCA ? "incerta" : "desconhecida";
  if (!usoEmContatos || !Object.hasOwn(usoEmContatos, chave)) return "incerta";
  return usoEmContatos[chave]! > 0 ? "com_contato" : "sem_contato";
}

/** Os nomes como o formulário os manda ao servidor (vírgula e pontas aparadas), sem repetir. */
function nomes(texto: string): string[] {
  return [...new Set(texto.split(",").map((n) => n.trim()).filter(Boolean))];
}

/** `exclusao`: o campo tira quem tem a etiqueta ("Sem nenhuma destas tags"). */
export function AvisoDeEtiquetas({ texto, exclusao = false }: { texto: string; exclusao?: boolean }) {
  // `useActiveOrg` lança fora do provedor de sessão; este não. Sem sessão, sem aviso.
  const papel = usePapelNaOrganizacao();
  return papel ? <AvisosDaEmpresa texto={texto} exclusao={exclusao} /> : null;
}

function AvisosDaEmpresa({ texto, exclusao }: { texto: string; exclusao: boolean }) {
  const t = useT();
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
  const digitados = nomes(parado);
  return (
    <>
      {digitados
        .slice(0, TETO_DE_NOMES)
        .filter((nome) => atuais.has(nome))
        .map((nome) => (
          <AvisoDeUmaEtiqueta key={nome} orgId={orgId} nome={nome} exclusao={exclusao} />
        ))}
      {digitados.length > TETO_DE_NOMES && atuais.size > TETO_DE_NOMES && (
        <p role="status" className="text-base text-text-muted">
          {t("Só as {n} primeiras etiquetas deste campo foram conferidas. As demais não foram conferidas.").replace(
            "{n}",
            String(TETO_DE_NOMES),
          )}
        </p>
      )}
    </>
  );
}

function AvisoDeUmaEtiqueta({ orgId, nome, exclusao }: { orgId: string; nome: string; exclusao: boolean }) {
  const t = useT();
  const busca = useUsoDasEtiquetas(orgId, normalizarTag(nome));
  if (!busca.isSuccess) return null;
  const situacao = situacaoDaEtiqueta(nome, busca.data);
  if (situacao !== "desconhecida" && situacao !== "sem_contato") return null;
  const frase =
    situacao === "desconhecida"
      ? t("A etiqueta “{nome}” não existe nesta empresa. Confira como está escrita.")
      : exclusao
        ? t("A etiqueta “{nome}” existe, mas nenhum contato a tem. Por isso, ela não vai excluir ninguém.")
        : t("A etiqueta “{nome}” existe, mas nenhum contato a tem.");
  return (
    <p role="status" className="text-base break-words text-warning-fg">
      {frase.replace("{nome}", () => nome)}
    </p>
  );
}
