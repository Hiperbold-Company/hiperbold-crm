"use client";
/**
 * Passo 2, Público: o modo (etiquetas, etapa do funil ou uma lista escolhida à
 * mão), o máximo de contatos, a base legal, a contagem e, recolhido, "Depois
 * que responderem".
 */
import { useState } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useContactList } from "@/hooks/contacts/useContactList";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDaCampanha } from "@/lib/redesign/campanha";

import {
  CampoBaseLegal,
  CampoLimite,
  CamposDeEtapaDoPublico,
  CamposDeEtiquetas,
  CamposDeQuemResponde,
  type PropsDosCampos,
} from "../SecoesDaCampanha";
import {
  comEscolhidos,
  escolhidosDaLista,
  limparModo,
  MAXIMO_DE_ESCOLHIDOS,
  temAlgoNoModo,
  type ModoDoPublico,
} from "./publicoDoAssistente";
import { Segmentado } from "./Segmentado";

export function PassoPublico({
  campos,
  setCampos,
  modo,
  setModo,
  pessoas,
  contando,
  erroDoPublico,
  erroLia,
}: PropsDosCampos & {
  modo: ModoDoPublico;
  setModo: (m: ModoDoPublico) => void;
  pessoas: number | null;
  contando: boolean;
  erroDoPublico: string | null;
  erroLia: string | null;
}) {
  const t = useT();
  const rd = useMarcaDaCampanha();
  const [limpou, setLimpou] = useState<ModoDoPublico | null>(null);

  function trocarModo(novo: ModoDoPublico) {
    if (novo === modo) return;
    const tinha = temAlgoNoModo(campos, modo);
    setCampos((atual) => limparModo(atual, modo));
    setLimpou(tinha ? modo : null);
    setModo(novo);
  }

  const zero = pessoas === 0;

  return (
    <>
      <Segmentado
        rotulo={t("Como escolher quem recebe")}
        marca={rd("publico-modo")}
        valor={modo}
        onChange={trocarModo}
        opcoes={[
          { valor: "etiquetas", rotulo: t("Por etiquetas") },
          { valor: "etapa", rotulo: t("Por etapa do funil") },
          { valor: "lista", rotulo: t("Uma lista que eu escolho") },
        ]}
      />
      {limpou && (
        <p role="status" className="text-sm text-muted-foreground">
          {limpou === "etiquetas"
            ? t("Os critérios por etiquetas foram limpos.")
            : limpou === "etapa"
              ? t("Os critérios por etapa do funil foram limpos.")
              : t("Os contatos escolhidos foram limpos.")}
        </p>
      )}

      {modo === "etiquetas" && (
        <div className="grid gap-4 sm:grid-cols-2">
          <CamposDeEtiquetas campos={campos} setCampos={setCampos} />
        </div>
      )}
      {modo === "etapa" && (
        <div className="grid gap-4 sm:grid-cols-2">
          <CamposDeEtapaDoPublico campos={campos} setCampos={setCampos} />
        </div>
      )}
      {modo === "lista" && <ListaEscolhida campos={campos} setCampos={setCampos} />}

      <CampoLimite campos={campos} setCampos={setCampos} />
      <CampoBaseLegal campos={campos} setCampos={setCampos} erroLia={erroLia} />

      <div
        data-rd-campanha={rd("publico-contagem")}
        data-tom={zero || erroDoPublico ? "aviso" : undefined}
        className="rounded-lg bg-accent-500/10 px-3.5 py-3 text-sm font-semibold"
      >
        {erroDoPublico ? (
          <p id="publico-erro" tabIndex={-1} data-erro-do-passo="" className="text-warning-fg">
            {erroDoPublico}
          </p>
        ) : contando ? (
          <p>{t("Contando…")}</p>
        ) : pessoas === null ? (
          <p className="text-muted-foreground">{t("Escolha um critério para ver quantas pessoas recebem.")}</p>
        ) : zero ? (
          <p className="text-warning-fg">{t("Ninguém entra com esses critérios.")}</p>
        ) : pessoas === 1 ? (
          <p>{t("Cerca de 1 pessoa vai receber.")}</p>
        ) : (
          <p>{t("Cerca de {n} pessoas vão receber.").replace("{n}", pessoas.toLocaleString())}</p>
        )}
      </div>

      <details className="rounded-lg border border-border p-3">
        <summary className="cursor-pointer text-sm font-medium">
          {t("Depois que responderem")}
          {!campos.funil && !campos.agente && (
            <span className="ml-2 font-normal text-muted-foreground">
              {t("Padrão: funil do número, agente publicado")}
            </span>
          )}
        </summary>
        <div className="mt-3 space-y-4">
          <CamposDeQuemResponde campos={campos} setCampos={setCampos} />
        </div>
      </details>
    </>
  );
}

/** "Uma lista que eu escolho": busca de contatos da organização, marcar e desmarcar. */
function ListaEscolhida({ campos, setCampos }: PropsDosCampos) {
  const t = useT();
  const rd = useMarcaDaCampanha();
  const [busca, setBusca] = useState("");
  // Os nomes dos escolhidos nesta sessão; os de uma carga antiga aparecem sem nome.
  const [nomes, setNomes] = useState<Record<string, string>>({});
  const contatos = useContactList({ search: busca.trim() || undefined, limit: 20 });
  const resultados = contatos.data?.pages.flatMap((p) => p.data) ?? [];
  const escolhidos = escolhidosDaLista(campos);
  const marcados = new Set(escolhidos);
  const cheio = escolhidos.length >= MAXIMO_DE_ESCOLHIDOS;

  function alternar(id: string, nome: string, marcar: boolean) {
    setNomes((atual) => ({ ...atual, [id]: nome }));
    setCampos((atual) => {
      const ids = escolhidosDaLista(atual);
      if (marcar) return ids.includes(id) || ids.length >= MAXIMO_DE_ESCOLHIDOS ? atual : comEscolhidos(atual, [...ids, id]);
      return comEscolhidos(
        atual,
        ids.filter((x) => x !== id),
      );
    });
  }

  return (
    <div className="space-y-3" data-rd-campanha={rd("publico-lista")}>
      <div className="space-y-2">
        <Label htmlFor="busca-contato">{t("Buscar contato")}</Label>
        <Input
          id="busca-contato"
          type="search"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder={t("Nome ou telefone")}
        />
      </div>
      {contatos.isError ? (
        <p role="alert" className="text-sm text-error-fg">
          {t("Não foi possível carregar os contatos.")}
        </p>
      ) : contatos.isLoading ? (
        <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
      ) : resultados.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("Nenhum contato encontrado.")}</p>
      ) : (
        <ul className="max-h-64 space-y-1 overflow-y-auto" aria-label={t("Contatos encontrados")}>
          {resultados.map((c) => {
            const nome = c.display_name ?? c.name ?? c.phone_number ?? t("Contato sem nome");
            const marcado = marcados.has(c.id);
            return (
              <li key={c.id}>
                <label className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-surface-elevated">
                  <Checkbox
                    checked={marcado}
                    disabled={!marcado && cheio}
                    onChange={(e) => alternar(c.id, nome, e.target.checked)}
                  />
                  <span className="min-w-0 truncate">{nome}</span>
                  {c.phone_number && c.phone_number !== nome && (
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">{c.phone_number}</span>
                  )}
                </label>
              </li>
            );
          })}
        </ul>
      )}

      <div className="space-y-1">
        <p className="text-sm font-medium" data-testid="contagem-dos-escolhidos">
          {escolhidos.length === 1
            ? t("1 contato escolhido")
            : t("{n} contatos escolhidos").replace("{n}", String(escolhidos.length))}
        </p>
        {cheio && (
          <p className="text-sm text-warning-fg">{t("A lista chegou ao máximo de 5.000 contatos.")}</p>
        )}
        {escolhidos.length > 0 && (
          <ul className="max-h-40 space-y-1 overflow-y-auto text-sm" aria-label={t("Contatos escolhidos")}>
            {escolhidos.map((id) => (
              <li key={id} className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate">{nomes[id] ?? t("Contato escolhido")}</span>
                <button
                  type="button"
                  className="shrink-0 text-xs text-muted-foreground underline"
                  onClick={() => alternar(id, nomes[id] ?? "", false)}
                >
                  {t("Tirar")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
