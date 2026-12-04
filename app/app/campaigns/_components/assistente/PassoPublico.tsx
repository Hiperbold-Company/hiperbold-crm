"use client";
/**
 * Passo 2, Público: o modo (etiquetas, etapa do funil ou uma lista escolhida à
 * mão), o máximo de contatos, a base legal, a contagem e, recolhido, "Depois
 * que responderem".
 *
 * Trocar de modo com critérios preenchidos pede confirmação: a troca limpa o
 * que estava no modo de antes (e, ao entrar na lista, todo recorte).
 */
import { useQueries } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useContactList } from "@/hooks/contacts/useContactList";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { apiClient } from "@/lib/api/client";
import { useMarcaDaCampanha } from "@/lib/redesign/campanha";
import type { Contact } from "@/lib/types/contacts";

import { filtroDosCampos } from "../camposDaCampanha";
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
  entrarNaLista,
  escolhidosDaLista,
  limparModo,
  MAXIMO_DE_ESCOLHIDOS,
  temAlgoNoModo,
  temRecorteNoFiltro,
  type ModoDoPublico,
} from "./publicoDoAssistente";
import { Segmentado } from "./Segmentado";

/** A contagem do público, como o assistente a conhece. */
export interface ContagemDoPublico {
  pessoas: number | null;
  contando: boolean;
  falhou: boolean;
  recontar: () => void;
}

/** Espera da busca de contatos depois da última tecla. */
export const ESPERA_DA_BUSCA_MS = 300;

/** Quantos escolhidos de uma carga antiga buscam o nome de uma vez. */
const NOMES_BUSCADOS = 50;

export function PassoPublico({
  campos,
  setCampos,
  modo,
  setModo,
  contagem,
  erroDoPublico,
  erroLia,
  travado = false,
}: PropsDosCampos & {
  modo: ModoDoPublico;
  setModo: (m: ModoDoPublico) => void;
  contagem: ContagemDoPublico;
  erroDoPublico: string | null;
  erroLia: string | null;
  /** Campanha já preparada (ou gravando): nada aqui muda. */
  travado?: boolean;
}) {
  const t = useT();
  const tag = useTagDeIdioma();
  const rd = useMarcaDaCampanha();
  const [limpou, setLimpou] = useState<ModoDoPublico | null>(null);
  const [trocaPara, setTrocaPara] = useState<ModoDoPublico | null>(null);
  const { pessoas, contando, falhou, recontar } = contagem;

  /** O que a troca de `modo` para `novo` limparia; `null` = nada. */
  function oQueLimpa(novo: ModoDoPublico): string | null {
    if (novo === "lista" && temRecorteNoFiltro(filtroDosCampos(campos))) {
      return modo === "etapa"
        ? t("os critérios por etapa do funil")
        : modo === "etiquetas" && temAlgoNoModo(campos, "etiquetas")
          ? t("os critérios por etiquetas")
          : t("os critérios de público desta campanha");
    }
    if (!temAlgoNoModo(campos, modo)) return null;
    return modo === "etiquetas"
      ? t("os critérios por etiquetas")
      : modo === "etapa"
        ? t("os critérios por etapa do funil")
        : t("os contatos escolhidos");
  }

  function pedirTroca(novo: ModoDoPublico) {
    if (novo === modo || travado) return;
    if (oQueLimpa(novo)) setTrocaPara(novo);
    else trocar(novo);
  }

  function trocar(novo: ModoDoPublico) {
    const tinha = oQueLimpa(novo) !== null;
    setCampos((atual) => (novo === "lista" ? entrarNaLista(atual) : limparModo(atual, modo)));
    setLimpou(tinha ? modo : null);
    setModo(novo);
    setTrocaPara(null);
  }

  const zero = pessoas === 0;
  const escolhidosAMao = modo !== "lista" ? escolhidosDaLista(campos).length : 0;

  return (
    <>
      <Segmentado
        rotulo={t("Como escolher quem recebe")}
        marca={rd("publico-modo")}
        valor={modo}
        onChange={pedirTroca}
        disabled={travado}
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

      {escolhidosAMao > 0 && (
        <div role="note" className="space-y-2 rounded-lg border border-border px-3.5 py-3 text-sm">
          <p>
            {escolhidosAMao === 1
              ? t("Também há 1 contato escolhido à mão.")
              : t("Também há {n} contatos escolhidos à mão.").replace("{n}", escolhidosAMao.toLocaleString(tag))}
          </p>
          <p className="text-muted-foreground">
            {t("Eles recebem junto com quem entra pelos critérios. Para tirá-los sem apagar os critérios:")}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={travado}
            onClick={() => setCampos((atual) => comEscolhidos(atual, []))}
          >
            {t("Tirar os escolhidos à mão")}
          </Button>
        </div>
      )}

      {/* A lista é só os escolhidos (até 5.000): o máximo não se aplica a ela. */}
      {modo !== "lista" && <CampoLimite campos={campos} setCampos={setCampos} />}
      <CampoBaseLegal campos={campos} setCampos={setCampos} erroLia={erroLia} />

      <div
        data-rd-campanha={rd("publico-contagem")}
        data-tom={zero || erroDoPublico || falhou ? "aviso" : undefined}
        className="rounded-lg bg-accent-500/10 px-3.5 py-3 text-sm font-semibold"
      >
        {erroDoPublico ? (
          <p id="publico-erro" tabIndex={-1} data-erro-do-passo="" className="text-warning-fg">
            {erroDoPublico}
          </p>
        ) : falhou ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-warning-fg">{t("Não foi possível contar agora.")}</p>
            <Button size="sm" variant="outline" onClick={recontar}>
              {t("Tentar de novo")}
            </Button>
          </div>
        ) : contando ? (
          <p>{t("Contando…")}</p>
        ) : pessoas === null ? (
          <p className="text-muted-foreground">{t("Escolha um critério para ver quantas pessoas recebem.")}</p>
        ) : zero ? (
          <p className="text-warning-fg">{t("Ninguém entra com esses critérios.")}</p>
        ) : pessoas === 1 ? (
          <p>{t("Cerca de 1 pessoa vai receber.")}</p>
        ) : (
          <p>{t("Cerca de {n} pessoas vão receber.").replace("{n}", pessoas.toLocaleString(tag))}</p>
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

      <AlertDialog open={trocaPara !== null} onOpenChange={(aberto) => !aberto && setTrocaPara(null)}>
        <AlertDialogContent className="w-[calc(100%-1rem)]">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Trocar o jeito de escolher?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Trocar limpa {o_que}. Continuar?").replace("{o_que}", trocaPara ? (oQueLimpa(trocaPara) ?? "") : "")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel className="min-h-11 sm:min-h-0">{t("Cancelar")}</AlertDialogCancel>
            <AlertDialogAction className="min-h-11 sm:min-h-0" onClick={() => trocaPara && trocar(trocaPara)}>
              {t("Trocar")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** O texto da busca, só depois de `ESPERA_DA_BUSCA_MS` sem digitar. */
function useBuscaComEspera(busca: string): string {
  const [valor, setValor] = useState(busca);
  useEffect(() => {
    const espera = setTimeout(() => setValor(busca), ESPERA_DA_BUSCA_MS);
    return () => clearTimeout(espera);
  }, [busca]);
  return valor;
}

/** O nome de um contato como a lista o mostra. */
function nomeDoContato(c: Pick<Contact, "display_name" | "name" | "phone_number">, semNome: string): string {
  return c.display_name ?? c.name ?? c.phone_number ?? semNome;
}

/** "Uma lista que eu escolho": busca de contatos da organização, marcar e desmarcar. */
function ListaEscolhida({ campos, setCampos }: PropsDosCampos) {
  const t = useT();
  const tag = useTagDeIdioma();
  const rd = useMarcaDaCampanha();
  const [busca, setBusca] = useState("");
  const buscaFeita = useBuscaComEspera(busca.trim());
  // Os nomes dos escolhidos nesta sessão (marcados na busca).
  const [nomes, setNomes] = useState<Record<string, string>>({});
  const contatos = useContactList({ search: buscaFeita || undefined, limit: 20 });
  const resultados = contatos.data?.pages.flatMap((p) => p.data) ?? [];
  const escolhidos = escolhidosDaLista(campos);
  const marcados = new Set(escolhidos);
  const cheio = escolhidos.length >= MAXIMO_DE_ESCOLHIDOS;

  // Os escolhidos de uma carga antiga (rascunho reaberto) não têm nome na
  // memória: busca pelo id (a rota de lista não filtra por ids), só os
  // primeiros, e sem aviso de erro — sem nome, fica "Contato escolhido".
  const semNome = escolhidos.filter((id) => !nomes[id]).slice(0, NOMES_BUSCADOS);
  const buscados = useQueries({
    queries: semNome.map((id) => ({
      queryKey: ["campanha-contato-escolhido", id],
      staleTime: 5 * 60_000,
      retry: false,
      queryFn: async () =>
        (await apiClient.get<{ data: Contact }>(`/api/v1/contacts/${encodeURIComponent(id)}`)).data,
    })),
  });
  const nomeBuscado: Record<string, string> = {};
  semNome.forEach((id, i) => {
    const c = buscados[i]?.data;
    if (c) nomeBuscado[id] = nomeDoContato(c, t("Contato sem nome"));
  });

  function alternar(id: string, nome: string, marcar: boolean) {
    if (nome) setNomes((atual) => ({ ...atual, [id]: nome }));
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
        <>
          <ul className="max-h-64 space-y-1 overflow-y-auto" aria-label={t("Contatos encontrados")}>
            {resultados.map((c) => {
              const nome = nomeDoContato(c, t("Contato sem nome"));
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
          {contatos.hasNextPage && (
            <Button
              size="sm"
              variant="outline"
              disabled={contatos.isFetchingNextPage}
              onClick={() => void contatos.fetchNextPage()}
            >
              {contatos.isFetchingNextPage ? t("Carregando…") : t("Carregar mais")}
            </Button>
          )}
        </>
      )}

      <div className="space-y-1">
        <p className="text-sm font-medium" data-testid="contagem-dos-escolhidos">
          {escolhidos.length === 1
            ? t("1 contato escolhido")
            : t("{n} contatos escolhidos").replace("{n}", escolhidos.length.toLocaleString(tag))}
        </p>
        {cheio && (
          <p className="text-sm text-warning-fg">{t("A lista chegou ao máximo de 5.000 contatos.")}</p>
        )}
        {escolhidos.length > 0 && (
          <ul className="max-h-40 space-y-1 overflow-y-auto text-sm" aria-label={t("Contatos escolhidos")}>
            {escolhidos.map((id) => {
              const nome = nomes[id] ?? nomeBuscado[id];
              return (
                <li key={id} className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate">{nome ?? t("Contato escolhido")}</span>
                  <button
                    type="button"
                    className="shrink-0 text-xs text-muted-foreground underline"
                    aria-label={t("Tirar {nome}").replace("{nome}", nome ?? t("Contato escolhido"))}
                    onClick={() => alternar(id, "", false)}
                  >
                    {t("Tirar")}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
