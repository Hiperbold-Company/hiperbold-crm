"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useColunasDeContatos } from "@/hooks/contacts/useColunasDeContatos";
import { useT } from "@/hooks/i18n/useT";
import {
  COLUNAS_DO_SISTEMA,
  MAXIMO_DE_COLUNAS,
  PREFIXO_DE_CAMPO,
  colunaValida,
  ehColunaFixa,
  normalizarColunas,
} from "@/lib/contacts/colunas-da-lista";
import { COLUNAS_DA_EXPORTACAO, colunaExportavel } from "@/lib/contacts/colunas-da-exportacao";
import { ArrowDown, ArrowUp } from "@/lib/ui/icons";

/** Rótulo de uma coluna: as do sistema pelo catálogo; campo personalizado pelo rótulo do campo. */
export function rotuloDaColuna(
  id: string,
  camposDoContato: Array<{ key: string; label: string }>,
  t: (texto: string) => string,
): string {
  const doSistema =
    COLUNAS_DO_SISTEMA.find((c) => c.id === id) ?? COLUNAS_DA_EXPORTACAO.find((c) => c.id === id);
  if (doSistema) return t(doSistema.rotulo);
  const chave = id.slice(PREFIXO_DE_CAMPO.length);
  return camposDoContato.find((c) => c.key === chave)?.label ?? chave;
}

/** O modo "exportar": o mesmo painel escolhe as colunas do CSV, sem limite e sem colunas fixas. */
export interface ModoExportar {
  /** A pré-seleção (última escolha ou as colunas da tela), já limpa. */
  colunasIniciais: string[];
  /** A pessoa vê o CPF na ficha (gerente ou acima)? Sem isso, a coluna nem é oferecida. */
  comCpf: boolean;
  exportando: boolean;
  onExportar: (colunas: string[]) => void;
}

/**
 * "Personalizar colunas": quais colunas a lista de Contatos mostra e em que ordem (setas), até
 * `MAXIMO_DE_COLUNAS`. Nome e ações ficam sempre. Salva no servidor, por usuário.
 *
 * Com `exportar`, o MESMO painel vira "Escolher colunas para exportar": oferece todas as colunas que
 * o arquivo sabe montar (`colunas-da-exportacao.ts`) e todos os campos do contato, sem o limite de
 * 12 (que é da largura da tela) e sem colunas fixas; confirmar exporta em vez de salvar.
 */
export function PersonalizarColunasDialog({
  open,
  onOpenChange,
  camposDoContato,
  exportar,
}: {
  open: boolean;
  onOpenChange: (aberto: boolean) => void;
  /** Campos personalizados do contato (os mesmos que o filtro "Campo" oferece). */
  camposDoContato: Array<{ key: string; label: string }>;
  exportar?: ModoExportar;
}) {
  const t = useT();
  const { colunas, salvar, restaurar } = useColunasDeContatos();
  const modoExportar = exportar !== undefined;
  // Cada abertura parte do que está salvo: a tela só monta o painel aberto.
  const [rascunho, setRascunho] = useState<string[]>(exportar ? exportar.colunasIniciais : colunas);

  const comCpf = exportar?.comCpf ?? false;
  const disponiveis = useMemo(
    () =>
      modoExportar
        ? [
            ...COLUNAS_DA_EXPORTACAO.filter((c) => c.id !== "cpf" || comCpf).map((c) => c.id as string),
            ...camposDoContato.map((c) => `${PREFIXO_DE_CAMPO}${c.key}`).filter(colunaExportavel),
          ]
        : [
            ...COLUNAS_DO_SISTEMA.filter((c) => !ehColunaFixa(c.id)).map((c) => c.id as string),
            ...camposDoContato.map((c) => `${PREFIXO_DE_CAMPO}${c.key}`).filter(colunaValida),
          ],
    [camposDoContato, modoExportar, comCpf],
  );
  const cheio = !modoExportar && rascunho.length >= MAXIMO_DE_COLUNAS;
  const rotulo = (id: string) => rotuloDaColuna(id, camposDoContato, t);
  const fixa = (id: string) => !modoExportar && ehColunaFixa(id);

  function alternar(id: string) {
    setRascunho((atual) => {
      if (atual.includes(id)) return atual.filter((c) => c !== id);
      if (modoExportar) return [...atual, id];
      return normalizarColunas([...atual.filter((c) => c !== "acoes"), id]);
    });
  }

  function marcarTodas() {
    setRascunho((atual) => [...atual, ...disponiveis.filter((id) => !atual.includes(id))]);
  }

  function mover(id: string, passo: -1 | 1) {
    setRascunho((atual) => {
      const i = atual.indexOf(id);
      const j = i + passo;
      // Na tela, Nome (primeira) e ações (última) não saem do lugar; no arquivo, nada é fixo.
      const [primeira, ultima] = modoExportar ? [0, atual.length] : [1, atual.length - 1];
      if (i < 0 || j < primeira || j >= ultima) return atual;
      const proxima = [...atual];
      [proxima[i], proxima[j]] = [proxima[j]!, proxima[i]!];
      return proxima;
    });
  }

  async function aplicar() {
    try {
      await salvar.mutateAsync(normalizarColunas(rascunho));
      toast.success(t("Colunas salvas."));
      onOpenChange(false);
    } catch {
      toast.error(t("Não foi possível salvar as colunas."));
    }
  }

  async function voltarAoPadrao() {
    try {
      await restaurar.mutateAsync();
      toast.success(t("Colunas restauradas ao padrão."));
      onOpenChange(false);
    } catch {
      toast.error(t("Não foi possível salvar as colunas."));
    }
  }

  const ocupado = modoExportar ? exportar.exportando : salvar.isPending || restaurar.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" data-painel-de-colunas={modoExportar ? "exportar" : "tela"}>
        <DialogHeader>
          <DialogTitle>{modoExportar ? t("Escolher colunas para exportar") : t("Personalizar colunas")}</DialogTitle>
          <DialogDescription>
            {modoExportar ? (
              <>
                {t("Escolha as colunas do arquivo e a ordem. O arquivo leva os contatos selecionados.")}{" "}
                {rascunho.length} {rascunho.length === 1 ? t("coluna") : t("colunas")}
              </>
            ) : (
              <>
                {t("Escolha as colunas da lista e a ordem. Nome e ações ficam sempre.")}{" "}
                {rascunho.length}/{MAXIMO_DE_COLUNAS}
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <section aria-labelledby="colunas-mostradas">
            <h3 id="colunas-mostradas" className="mb-1 text-xs font-medium">
              {modoExportar ? t("No arquivo, nesta ordem") : t("Na lista, nesta ordem")}
            </h3>
            <ol className="max-h-80 space-y-1 overflow-y-auto" data-colunas-escolhidas>
              {rascunho.map((id, i) => {
                const ehFixa = fixa(id);
                const primeiraMovel = modoExportar ? i === 0 : i <= 1;
                const ultimaMovel = modoExportar ? i === rascunho.length - 1 : i === rascunho.length - 2;
                return (
                  <li
                    key={id}
                    data-coluna={id}
                    className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-sm"
                  >
                    <span className="flex-1 truncate">{rotulo(id)}</span>
                    {ehFixa ? (
                      <span className="text-xs text-muted-foreground">{t("fixa")}</span>
                    ) : (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label={`${t("Subir")} ${rotulo(id)}`}
                          disabled={primeiraMovel}
                          onClick={() => mover(id, -1)}
                        >
                          <ArrowUp size={14} aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label={`${t("Descer")} ${rotulo(id)}`}
                          disabled={ultimaMovel}
                          onClick={() => mover(id, 1)}
                        >
                          <ArrowDown size={14} aria-hidden />
                        </Button>
                      </>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
          <section aria-labelledby="colunas-disponiveis">
            <div className="mb-1 flex items-center justify-between gap-2">
              <h3 id="colunas-disponiveis" className="text-xs font-medium">
                {t("Colunas disponíveis")}
              </h3>
              {modoExportar && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  data-acao="marcar-todas-as-colunas"
                  onClick={marcarTodas}
                >
                  {t("Marcar todas")}
                </Button>
              )}
            </div>
            <div className="max-h-80 space-y-0.5 overflow-y-auto rounded-md border border-input p-1">
              {disponiveis.map((id) => {
                const marcada = rascunho.includes(id);
                return (
                  <label
                    key={id}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-muted"
                  >
                    <Checkbox
                      checked={marcada}
                      disabled={!marcada && cheio}
                      onChange={() => alternar(id)}
                    />
                    <span className="truncate">{rotulo(id)}</span>
                    {id.startsWith(PREFIXO_DE_CAMPO) && (
                      <span className="ml-auto text-xs text-muted-foreground">{t("campo")}</span>
                    )}
                  </label>
                );
              })}
            </div>
            {cheio && (
              <p className="mt-1 text-xs text-muted-foreground">
                {t("Limite de colunas atingido. Desmarque uma para escolher outra.")}
              </p>
            )}
          </section>
        </div>
        {modoExportar ? (
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={ocupado} onClick={() => onOpenChange(false)}>
              {t("Cancelar")}
            </Button>
            <Button
              disabled={ocupado || rascunho.length === 0}
              data-acao="exportar-csv-com-colunas"
              onClick={() => exportar.onExportar(rascunho)}
            >
              {exportar.exportando ? t("Gerando…") : t("Exportar CSV")}
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter className="gap-2 sm:justify-between">
            <Button variant="ghost" disabled={ocupado} onClick={() => void voltarAoPadrao()}>
              {t("Restaurar padrão")}
            </Button>
            <div className="flex gap-2">
              <Button variant="outline" disabled={ocupado} onClick={() => onOpenChange(false)}>
                {t("Cancelar")}
              </Button>
              <Button disabled={ocupado} onClick={() => void aplicar()}>
                {salvar.isPending ? t("Salvando…") : t("Salvar")}
              </Button>
            </div>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
