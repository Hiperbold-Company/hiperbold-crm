"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirmar } from "@/components/ui/confirmar";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { useMarcaDoCatalogo } from "@/lib/redesign/catalogo";
import { copyToClipboard } from "@/lib/clipboard";
import { FORMATOS_DO_FEED, type FormatoDoFeed } from "@/lib/catalogo/feed";
import type { FonteDoFeedNaTela } from "@/lib/catalogo/fonte-do-feed";
import { CircleNotch, Copy, LinkIcon } from "@/lib/ui/icons";

interface PlanoConferido {
  criar: number;
  atualizar: number;
  desativar: number;
  inalterados: number;
  erros: number;
  /** A trava da desativação recusou a rodada: "Sincronizar agora" fica desligado. */
  recusa: string | null;
}

type Acao = "conferir" | "sincronizar" | "desligar" | null;

/** O selo do canto: "Em dia", "Falhou" ou "Sem feed" (plano da Fase 17, §2). */
function estadoDoSelo(fonte: FonteDoFeedNaTela | null): "em_dia" | "falhou" | "sem_feed" {
  if (!fonte) return "sem_feed";
  return fonte.falhasSeguidas > 0 ? "falhou" : "em_dia";
}

/**
 * CATÁLOGO POR FEED — a seção que o módulo `catalogo_por_feed` acende na tela de
 * Produtos (porte do oficial, #3587/#4179; módulo de tabela do fork, migration
 * 1140). Só existe com o módulo instalado e ativo: `page.tsx` nem lê a fonte sem ele.
 *
 * Duas coisas, nesta ordem: o ESTADO da sincronização (a última leitura, o que
 * ela fez e, quando falha seguido, o motivo) e, para quem pode mudar preço, o
 * endereço do feed com "Conferir" antes de "Sincronizar agora" — a rodada mexe
 * no preço que o atendente de IA responde, então olhar antes é o caminho do botão.
 *
 * A URL chega MASCARADA do servidor para quem está abaixo de gerente
 * (`fonteDoFeedNaTela`): a tela só mostra o que recebe.
 */
export function FonteDoFeed({ fonte, podeEditar }: { fonte: FonteDoFeedNaTela | null; podeEditar: boolean }) {
  const t = useT();
  const rd = useMarcaDoCatalogo();
  const router = useRouter();
  const { confirmar } = useConfirmar();
  const [url, setUrl] = React.useState(podeEditar ? (fonte?.url ?? "") : "");
  const [formato, setFormato] = React.useState<FormatoDoFeed>(fonte?.formato ?? "json");
  const [conferido, setConferido] = React.useState<PlanoConferido | null>(null);
  const [erroDaConferencia, setErroDaConferencia] = React.useState<string | null>(null);
  const [acao, setAcao] = React.useState<Acao>(null);
  const selo = estadoDoSelo(fonte);

  async function enviar(dryRun: boolean) {
    setAcao(dryRun ? "conferir" : "sincronizar");
    setErroDaConferencia(null);
    try {
      const corpo = await apiClient.post<{ data: { resumo: Omit<PlanoConferido, "recusa">; recusa?: string | null } }>(
        "/api/v1/products/feed",
        { url: url.trim(), formato, dry_run: dryRun },
      );
      if (dryRun) {
        setConferido({ ...corpo.data.resumo, recusa: corpo.data.recusa ?? null });
      } else {
        setConferido(null);
        toast.success(t("Catálogo sincronizado com o feed."));
        router.refresh();
      }
    } catch (e) {
      // Erro só da conferência fica no formulário; o da sincronização vai ao aviso de sempre.
      if (dryRun) {
        setErroDaConferencia(e instanceof Error && e.message ? e.message : t("Não foi possível conferir o feed."));
      } else {
        showApiError(e);
      }
    } finally {
      setAcao(null);
    }
  }

  async function desligar() {
    const ok = await confirmar({
      titulo: t("Desligar o feed?"),
      descricao: t(
        "O endereço do feed é apagado e o catálogo para de sincronizar. Os produtos que vieram do feed continuam como estão.",
      ),
      confirmar: t("Desligar feed"),
      perigo: true,
    });
    if (!ok) return;
    setAcao("desligar");
    try {
      await apiClient.delete("/api/v1/products/feed");
      setUrl("");
      setConferido(null);
      toast.success(t("Feed desligado."));
      router.refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setAcao(null);
    }
  }

  async function copiar() {
    if (!fonte) return;
    if (await copyToClipboard(fonte.url)) toast.success(t("Endereço copiado."));
    else toast.error(t("Não foi possível copiar."));
  }

  const ocupado = acao !== null;

  return (
    <section className="mb-6 rounded-lg border p-4 text-sm" data-testid="fonte-do-feed" data-rd-catalogo={rd("feed")} aria-labelledby="titulo-do-feed">
      <div className="flex items-start justify-between gap-2">
        <h2 id="titulo-do-feed" className="font-medium" data-rd-catalogo={rd("feed-titulo")}>
          {t("Catálogo por feed")}
        </h2>
        <Badge
          variant={selo === "em_dia" ? "success" : selo === "falhou" ? "error" : "neutral"}
          data-testid="selo-do-feed"
          data-rd-catalogo={rd("feed-selo")}
          data-estado={selo}
        >
          {selo === "em_dia" ? t("Em dia") : selo === "falhou" ? t("Falhou") : t("Sem feed")}
        </Badge>
      </div>
      <p className="mt-1 text-muted-foreground" data-rd-catalogo={rd("feed-texto")}>
        {t(
          "O sistema de estoque da revenda publica a lista de produtos num endereço, e o catálogo acompanha sozinho a cada 2 horas. Produto que sai do feed é desativado, nunca apagado.",
        )}
      </p>

      {fonte ? (
        <dl className="mt-3 space-y-2" data-testid="estado-do-feed" data-rd-catalogo={rd("feed-dados")}>
          <div>
            <dt className="text-muted-foreground">{t("Endereço do feed")}</dt>
            <dd className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate font-mono" title={fonte.url} data-testid="endereco-do-feed" data-rd-catalogo={rd("feed-endereco")}>
                {fonte.url}
              </span>
              {podeEditar ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => void copiar()}
                  aria-label={t("Copiar endereço")}
                  title={t("Copiar endereço")}
                  data-testid="copiar-endereco-do-feed"
                >
                  <Copy aria-hidden />
                </Button>
              ) : null}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("Última sincronização")}</dt>
            <dd>
              {fonte.ultimaLeitura ? (
                <span title={fonte.ultimaLeitura} data-testid="ultima-leitura-do-feed" data-rd-catalogo={rd("feed-ultima")}>
                  {fonte.ultimaLeituraRelativa ?? fonte.ultimaLeitura}
                </span>
              ) : (
                t("ainda não leu")
              )}
              {fonte.resumo ? (
                <p className="mt-1" data-testid="resumo-do-feed" data-rd-catalogo={rd("feed-contagens")}>
                  <span className="font-semibold">{fonte.resumo.criados}</span> {t("novos")} ·{" "}
                  <span className="font-semibold">{fonte.resumo.atualizados}</span> {t("atualizados")} ·{" "}
                  <span className="font-semibold">{fonte.resumo.desativados}</span> {t("desativados")} ·{" "}
                  <span className={fonte.resumo.erros > 0 ? "font-semibold text-destructive" : "font-semibold"}>
                    {fonte.resumo.erros}
                  </span>{" "}
                  {t("com erro")}
                </p>
              ) : null}
            </dd>
          </div>
          {fonte.falhasSeguidas > 0 ? (
            <div className="rounded-md bg-destructive/10 p-2 text-destructive" role="alert" data-testid="falha-do-feed" data-rd-catalogo={rd("feed-falha")}>
              <p>
                {t("A leitura do feed falhou {n} vez(es) seguida(s). Nada foi desativado por causa disso.").replace(
                  "{n}",
                  String(fonte.falhasSeguidas),
                )}
              </p>
              {fonte.ultimoErro ? (
                <p className="mt-1 text-xs">
                  {t("Último motivo:")} {fonte.ultimoErro}
                </p>
              ) : null}
            </div>
          ) : null}
        </dl>
      ) : (
        <div className="mt-3 flex items-center gap-2 text-muted-foreground" data-testid="sem-feed" data-rd-catalogo={rd("feed-vazio")}>
          <LinkIcon aria-hidden />
          <div>
            <p>{t("Nenhum feed cadastrado nesta empresa.")}</p>
            {podeEditar ? null : <p>{t("Peça a um gerente para cadastrar o feed.")}</p>}
          </div>
        </div>
      )}

      {podeEditar ? (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center" data-testid="acoes-do-feed" data-rd-catalogo={rd("feed-acoes")}>
          <input
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setConferido(null);
              setErroDaConferencia(null);
            }}
            placeholder="https://"
            aria-label={t("Endereço do feed")}
            className="h-9 w-full rounded-md border px-3 sm:max-w-md"
            data-testid="url-do-feed"
            data-rd-catalogo={rd("feed-campo")}
          />
          <select
            value={formato}
            onChange={(e) => {
              const valor = e.target.value as FormatoDoFeed;
              setFormato(FORMATOS_DO_FEED.includes(valor) ? valor : "json");
              setConferido(null);
              setErroDaConferencia(null);
            }}
            aria-label={t("Formato do feed")}
            className="h-9 rounded-md border px-2"
            data-testid="formato-do-feed"
            data-rd-catalogo={rd("feed-campo")}
          >
            <option value="json">JSON</option>
            <option value="csv">CSV</option>
            <option value="xml">XML</option>
          </select>
          <Button
            variant="outline"
            disabled={ocupado || url.trim() === ""}
            onClick={() => void enviar(true)}
            data-testid="conferir-feed"
          >
            {t("Conferir")}
          </Button>
          <Button
            disabled={ocupado || conferido === null || conferido.recusa !== null}
            onClick={() => void enviar(false)}
            data-testid="sincronizar-feed"
          >
            {acao === "sincronizar" ? (
              <>
                <CircleNotch className="animate-spin" aria-hidden />
                {t("Sincronizando…")}
              </>
            ) : (
              t("Sincronizar agora")
            )}
          </Button>
          {fonte ? (
            <Button
              variant="ghost"
              className="text-destructive"
              disabled={ocupado}
              onClick={() => void desligar()}
              data-testid="desligar-feed"
            >
              {acao === "desligar" ? <CircleNotch className="animate-spin" aria-hidden /> : null}
              {t("Desligar feed")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {erroDaConferencia ? (
        <p className="mt-2 text-destructive" role="alert" data-testid="erro-da-conferencia-do-feed" data-rd-catalogo={rd("feed-erro")}>
          {erroDaConferencia}
        </p>
      ) : null}
      {conferido ? (
        <p className="mt-2 rounded-md bg-muted p-2 text-muted-foreground" data-testid="plano-do-feed" data-rd-catalogo={rd("feed-previa")}>
          {t("Se sincronizar agora:")} {conferido.criar} {t("novos")} · {conferido.atualizar} {t("atualizados")} ·{" "}
          {conferido.desativar} {t("desativados")} · {conferido.inalterados} {t("sem mudança")} · {conferido.erros}{" "}
          {t("com erro")}
        </p>
      ) : null}
      {conferido?.recusa ? (
        <p className="mt-2 rounded-md bg-destructive/10 p-2 text-destructive" role="alert" data-testid="recusa-do-feed" data-rd-catalogo={rd("feed-recusa")}>
          {t("Esta leitura não será aplicada:")} {conferido.recusa}
        </p>
      ) : null}
    </section>
  );
}
