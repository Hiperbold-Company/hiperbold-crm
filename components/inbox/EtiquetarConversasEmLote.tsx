"use client";
import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { ChipDeEtiqueta } from "@/components/tags/ChipDeEtiqueta";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import type { RelatorioDoLote } from "@/hooks/contacts/useBulkContacts";
import { useContactTagVocabulary } from "@/hooks/contacts/useContactTagVocabulary";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { etiquetaParaGravar, sugestoesDeEtiqueta } from "@/lib/contacts/etiquetas";
import { rotuloPorQuantidade } from "@/lib/metrics/meta-do-mes";
import { useMarcaDosDialogos } from "@/lib/redesign/dialogos";
import { CircleNotch, Tag } from "@/lib/ui/icons";

/** O que o lote precisa saber de cada contato das conversas marcadas. */
export interface ContatoDoLote {
  id: string;
  tags: readonly string[];
  /** Anonimizado ou bloqueado: não recebe etiqueta e conta no "x de n". */
  fora: boolean;
}

interface Props {
  /** Os contatos das conversas marcadas, sem repetição. Lido ao abrir o diálogo. */
  contatosDaSelecao: () => ContatoDoLote[];
  /** Quantas conversas estão marcadas. */
  conversas: number;
  orgId: string | null;
  pendente: boolean;
  /** Depois do lote: limpa a seleção. */
  onFeito: () => void;
}

/**
 * Contatos por chamada. A rota aceita 100, mas resolve um por vez (leitura e
 * gravação cada um): em partes menores nenhuma chamada chega perto do prazo do
 * cliente HTTP.
 */
const CONTATOS_POR_CHAMADA = 25;

/**
 * ETIQUETAR NA BARRA DE LOTE DA INBOX.
 *
 * A etiqueta é do CONTATO (é a que a linha da conversa mostra), então o lote vai
 * pela ação `tag` de `POST /api/v1/contacts/bulk`, a mesma da tela de Contatos:
 * mesma permissão, auditoria por contato e relatório por item.
 */
export function EtiquetarConversasEmLote({ contatosDaSelecao, conversas, orgId, pendente, onFeito }: Props) {
  const t = useT();
  const rd = useMarcaDoChat();
  const rdd = useMarcaDosDialogos();
  const qc = useQueryClient();
  // Fotografia da seleção: a lista recarrega sozinha por trás do diálogo.
  const [contatos, setContatos] = useState<ContatoDoLote[] | null>(null);
  const [op, setOp] = useState<"add" | "remove">("add");
  const [digitado, setDigitado] = useState("");
  const aberto = contatos !== null;
  const todos = contatos ?? [];
  const busca = digitado.trim();

  const { data: vocabulario } = useContactTagVocabulary(aberto ? orgId : null);
  const { data: encontradas } = useContactTagVocabulary(aberto && op === "add" && busca ? orgId : null, busca);

  /** As etiquetas que estes contatos já têm, das mais comuns para as menos. */
  const presentes = useMemo(() => {
    const contagem = new Map<string, number>();
    for (const c of contatos ?? []) {
      if (c.fora) continue;
      for (const tag of new Set(c.tags)) contagem.set(tag, (contagem.get(tag) ?? 0) + 1);
    }
    return new Map([...contagem].sort((a, b) => b[1] - a[1]));
  }, [contatos]);

  const conhecidas =
    op === "remove"
      ? [...presentes.keys()]
      : [...new Set([...(vocabulario ?? []), ...(busca ? (encontradas ?? []) : [])])];
  const sugestoes = sugestoesDeEtiqueta({ conhecidas, selecionadas: [], digitado, limite: 10 });
  const semEtiqueta = op === "remove" && presentes.size === 0;

  const lote = useMutation({
    mutationFn: async (args: { op: "add" | "remove"; tag: string; ids: string[] }) => {
      let feitos = 0;
      for (let i = 0; i < args.ids.length; i += CONTATOS_POR_CHAMADA) {
        try {
          const { data } = await apiClient.post<{ data: RelatorioDoLote }>("/api/v1/contacts/bulk", {
            action: "tag",
            op: args.op,
            tag: args.tag,
            ids: args.ids.slice(i, i + CONTATOS_POR_CHAMADA),
          });
          feitos += data.feitos;
        } catch (erro) {
          // Uma parte já gravada não pode virar "não foi possível": vira parcial.
          if (feitos === 0) throw erro;
          break;
        }
      }
      if (feitos === 0) throw new Error("nenhum contato etiquetado");
      return feitos;
    },
  });

  const fechar = () => {
    setContatos(null);
    setDigitado("");
    setOp("add");
    lote.reset();
  };

  const aplicar = () => {
    const tag = etiquetaParaGravar({ conhecidas, selecionadas: [], digitado });
    const ids = todos.filter((c) => !c.fora).map((c) => c.id);
    if (!tag || semEtiqueta || lote.isPending) return;
    const total = todos.length;
    lote.mutate(
      { op, tag, ids },
      {
        onSuccess: (feitos) => {
          if (feitos < total) {
            toast.warning(
              (op === "add" ? t("Etiqueta aplicada a {ok} de {n} contatos.") : t("Etiqueta removida de {ok} de {n} contatos."))
                .replace("{ok}", String(feitos))
                .replace("{n}", String(total)),
            );
          } else {
            const frase =
              op === "add"
                ? rotuloPorQuantidade(
                    feitos,
                    t("Etiqueta “{x}” adicionada a 1 contato."),
                    t("Etiqueta “{x}” adicionada a {n} contatos."),
                  )
                : rotuloPorQuantidade(
                    feitos,
                    t("Etiqueta “{x}” removida de 1 contato."),
                    t("Etiqueta “{x}” removida de {n} contatos."),
                  );
            toast.success(frase.replace("{n}", String(feitos)).replace("{x}", () => tag));
          }
          // A linha da conversa mostra as etiquetas do contato.
          void qc.invalidateQueries({ queryKey: ["conversations"] });
          void qc.invalidateQueries({ queryKey: ["conversation"] });
          void qc.invalidateQueries({ queryKey: ["contacts"] });
          void qc.invalidateQueries({ queryKey: ["contact"] });
          fechar();
          onFeito();
        },
      },
    );
  };

  const rotuloDoBotao = op === "add" ? t("Adicionar etiqueta") : t("Remover etiqueta");

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={pendente}
        onClick={() => setContatos(contatosDaSelecao())}
        aria-label={t("Etiquetar")}
        title={t("Etiquetar")}
        data-testid="lote-etiquetar"
        data-rd-chat={rd("lote-acao")}
        className="max-md:min-h-11"
      >
        <Tag size={14} className="md:mr-1.5" aria-hidden />
        <span className="max-md:sr-only">{t("Etiquetar")}</span>
      </Button>
      <Dialog open={aberto} onOpenChange={(v) => !v && fechar()}>
        <DialogContent className="max-w-md max-md:top-auto max-md:bottom-0 max-md:max-w-none max-md:[--ds-modal-y:0%] max-md:translate-y-0 max-md:rounded-t-lg max-md:pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]">
          <DialogHeader>
            <DialogTitle>{t("Etiquetar conversas")}</DialogTitle>
            <DialogDescription>
              {rotuloPorQuantidade(
                todos.length,
                t("A etiqueta fica no contato. Vale para 1 contato das conversas selecionadas."),
                t("A etiqueta fica no contato. Vale para os {n} contatos das conversas selecionadas."),
              ).replace("{n}", String(todos.length))}
              {todos.length < conversas ? ` ${t("Algumas conversas são do mesmo contato.")}` : null}
            </DialogDescription>
          </DialogHeader>
          <div
            role="radiogroup"
            aria-label={t("Adicionar ou remover")}
            className="grid grid-cols-2 gap-1.5"
            data-rd-dialogos={rdd("modos")}
          >
            {(["add", "remove"] as const).map((o) => (
              <Button
                key={o}
                type="button"
                role="radio"
                aria-checked={op === o}
                size="sm"
                variant={op === o ? "default" : "outline"}
                disabled={lote.isPending}
                onClick={() => {
                  setOp(o);
                  setDigitado("");
                }}
                className="max-md:min-h-11"
                data-testid={`lote-etiqueta-${o}`}
                data-rd-dialogos={rdd("modo")}
              >
                {o === "add" ? t("Adicionar") : t("Remover")}
              </Button>
            ))}
          </div>
          <div className="min-w-0 space-y-1.5" data-rd-dialogos={rdd("secao")}>
            <Label htmlFor="lote-etiqueta-conversas">{t("Etiqueta")}</Label>
            <Input
              id="lote-etiqueta-conversas"
              value={digitado}
              maxLength={40}
              autoComplete="off"
              disabled={lote.isPending || semEtiqueta}
              onChange={(e) => setDigitado(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                aplicar();
              }}
              data-testid="lote-etiqueta-input"
            />
            {semEtiqueta ? (
              <p className="text-xs text-text-muted">{t("Estes contatos não têm etiqueta.")}</p>
            ) : sugestoes.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5 pt-1 max-md:flex-nowrap max-md:overflow-x-auto">
                {sugestoes.map((s) => (
                  <li key={s} className="shrink-0">
                    <button
                      type="button"
                      disabled={lote.isPending}
                      onClick={() => setDigitado(s)}
                      className="inline-flex items-center rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
                      data-testid="lote-etiqueta-sugestao"
                    >
                      <ChipDeEtiqueta tag={s} data-rd-chat={rd("etiqueta")}>
                        {op === "remove" ? <span className="ml-1">· {presentes.get(s)}</span> : null}
                      </ChipDeEtiqueta>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          {lote.isError && (
            <p role="alert" className="text-xs text-destructive">
              {t("Não foi possível aplicar a etiqueta. Tente de novo.")}
            </p>
          )}
          <DialogFooter data-rd-dialogos={rdd("acoes")}>
            <Button type="button" variant="ghost" onClick={fechar} className="max-md:min-h-11">
              {t("Cancelar")}
            </Button>
            <Button
              type="button"
              onClick={aplicar}
              disabled={!busca || semEtiqueta || lote.isPending || todos.length === 0}
              className="max-md:min-h-11"
              data-testid="lote-etiqueta-confirmar"
            >
              {lote.isPending && <CircleNotch size={14} className="mr-1.5 animate-spin" aria-hidden />}
              {lote.isPending ? t("Aplicando…") : rotuloDoBotao}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
