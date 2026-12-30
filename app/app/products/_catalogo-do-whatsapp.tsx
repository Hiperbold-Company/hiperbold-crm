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
import type { ConexaoNaTela, FonteDoWhatsAppNaTela } from "@/lib/catalogo/fonte-do-whatsapp";
import { useMarcaDoCatalogo } from "@/lib/redesign/catalogo";
import { CircleNotch, WhatsappLogo } from "@/lib/ui/icons";

/**
 * Voltas de um "Sincronizar agora": cada uma baixa um lote de fotos, e a tela repete enquanto
 * sobrar produto e a volta render. O que passar disto o cron termina, de hora em hora.
 */
export const MAXIMO_DE_VOLTAS = 12;
/** A rota tem 75 s para a leitura e as fotos; o prazo padrão do cliente cortaria a volta no meio. */
const PRAZO_MS = 95_000;
const ROTA = "/api/v1/products/whatsapp-catalog";

interface ErroDoProduto {
  nome: string | null;
  motivo: string;
}
interface Conferencia {
  numero: string;
  resumo: { criar: number; atualizar: number; desativar: number; inalterados: number; erros: number };
  recusa: string | null;
  troca_de_numero: boolean;
  erros: ErroDoProduto[];
}
interface Volta {
  resumo: { criados: number; atualizados: number; desativados: number; erros: number; adiados: number };
  erros: ErroDoProduto[];
}

/**
 * CATÁLOGO DO WHATSAPP — a seção que o módulo `catalogo_do_whatsapp` acende em Produtos quando a
 * empresa tem um número conectado. Mesma ordem do catálogo por feed: o estado da última leitura e,
 * para gerente ou acima, "Conferir" antes de "Sincronizar agora", porque a rodada muda o preço que
 * o atendente de IA responde.
 */
export function CatalogoDoWhatsApp({
  fonte,
  conexoes,
  podeEditar,
}: {
  fonte: FonteDoWhatsAppNaTela | null;
  conexoes: ConexaoNaTela[];
  podeEditar: boolean;
}) {
  const t = useT();
  const rd = useMarcaDoCatalogo();
  const router = useRouter();
  const { confirmar } = useConfirmar();
  const daFonte = conexoes.find((c) => c.id === fonte?.conexaoId);
  const [conexaoId, setConexaoId] = React.useState(daFonte?.id ?? (conexoes.length === 1 ? conexoes[0]!.id : ""));
  const [conferido, setConferido] = React.useState<Conferencia | null>(null);
  const [erro, setErro] = React.useState<string | null>(null);
  const [errosDosProdutos, setErrosDosProdutos] = React.useState<ErroDoProduto[]>([]);
  const [faltam, setFaltam] = React.useState<number | null>(null);
  const [acao, setAcao] = React.useState<"conferir" | "sincronizar" | "desligar" | null>(null);

  const ligado = fonte?.ativo === true;
  const falhou = ligado && fonte.falhasSeguidas > 0;
  const ocupado = acao !== null;
  const mensagem = (e: unknown, padrao: string) => (e instanceof Error && e.message ? e.message : padrao);

  function limpar() {
    setConferido(null);
    setErro(null);
    setErrosDosProdutos([]);
  }

  async function conferir() {
    setAcao("conferir");
    limpar();
    try {
      const { data } = await apiClient.post<{ data: Conferencia }>(
        ROTA,
        { channel_session_id: conexaoId, dry_run: true },
        { timeoutMs: PRAZO_MS, maxAttempts: 1 },
      );
      setConferido(data);
      setErrosDosProdutos(data.erros);
    } catch (e) {
      setErro(mensagem(e, t("Não foi possível conferir o catálogo do WhatsApp.")));
    } finally {
      setAcao(null);
    }
  }

  async function sincronizar() {
    const numeroConferido = conferido?.numero;
    setAcao("sincronizar");
    limpar();
    try {
      for (let volta = 1; ; volta += 1) {
        const { data } = await apiClient.post<{ data: Volta }>(
          ROTA,
          { channel_session_id: conexaoId, dry_run: false, numero_conferido: numeroConferido, continuacao: volta > 1 },
          { timeoutMs: PRAZO_MS, maxAttempts: 1 },
        );
        const { criados, atualizados, adiados } = data.resumo;
        setErrosDosProdutos(data.erros);
        if (adiados === 0) {
          toast.success(t("Catálogo do WhatsApp sincronizado."));
          break;
        }
        if (volta >= MAXIMO_DE_VOLTAS || criados + atualizados === 0) {
          toast.info(
            t("Faltam {n} produtos. Eles entram sozinhos nas próximas leituras, de hora em hora.").replace(
              "{n}",
              String(adiados),
            ),
          );
          break;
        }
        setFaltam(adiados);
      }
    } catch (e) {
      setErro(mensagem(e, t("Não foi possível sincronizar o catálogo.")));
    } finally {
      setFaltam(null);
      setAcao(null);
      // Também depois de erro: as voltas que deram certo já mudaram a lista.
      router.refresh();
    }
  }

  async function desligar() {
    const sim = await confirmar({
      titulo: t("Desligar o catálogo do WhatsApp?"),
      descricao: t("O CRM para de ler o catálogo deste número. Os produtos que já vieram dele continuam como estão."),
      confirmar: t("Desligar"),
      perigo: true,
    });
    if (!sim) return;
    setAcao("desligar");
    limpar();
    try {
      await apiClient.delete(ROTA);
      toast.success(t("Catálogo do WhatsApp desligado."));
      router.refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setAcao(null);
    }
  }

  return (
    <section
      className="mb-6 rounded-lg border p-4 text-sm"
      data-testid="catalogo-do-whatsapp"
      data-rd-catalogo={rd("feed")}
      aria-labelledby="titulo-do-catalogo-do-whatsapp"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 id="titulo-do-catalogo-do-whatsapp" className="font-medium" data-rd-catalogo={rd("feed-titulo")}>
          {t("Catálogo do WhatsApp")}
        </h2>
        <Badge
          variant={falhou ? "error" : ligado ? "success" : "neutral"}
          data-testid="selo-do-catalogo-do-whatsapp"
          data-rd-catalogo={rd("feed-selo")}
          data-estado={falhou ? "falhou" : ligado ? "em_dia" : "desligado"}
        >
          {falhou ? t("Falhou") : ligado ? t("Em dia") : t("Desligado")}
        </Badge>
      </div>
      <p className="mt-1 text-muted-foreground" data-rd-catalogo={rd("feed-texto")}>
        {t(
          "Os produtos cadastrados no WhatsApp Business aparecem aqui sozinhos, de hora em hora. Mude nome, preço, descrição e fotos no WhatsApp: a sincronização repõe os dados de lá. Produto que sai do catálogo é desativado, nunca apagado. Para tirar um produto de linha, oculte-o no WhatsApp: desativado só aqui, a próxima leitura o reativa.",
        )}
      </p>

      {fonte ? (
        <dl className="mt-3 space-y-2" data-testid="estado-do-catalogo-do-whatsapp" data-rd-catalogo={rd("feed-dados")}>
          <div>
            <dt className="text-muted-foreground">{t("Número")}</dt>
            <dd className="min-w-0 break-words">{daFonte?.nome ?? t("Este número não está mais nas Conexões")}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("Última leitura")}</dt>
            <dd>
              {fonte.ultimaLeitura ? (
                <span title={fonte.ultimaLeitura} data-rd-catalogo={rd("feed-ultima")}>
                  {fonte.ultimaLeituraRelativa}
                </span>
              ) : (
                t("ainda não leu")
              )}
              {fonte.resumo ? (
                <p className="mt-1" data-testid="resumo-do-catalogo-do-whatsapp" data-rd-catalogo={rd("feed-contagens")}>
                  <span className="font-semibold">{fonte.resumo.criados}</span> {t("novos")} ·{" "}
                  <span className="font-semibold">{fonte.resumo.atualizados}</span> {t("atualizados")} ·{" "}
                  <span className="font-semibold">{fonte.resumo.desativados}</span> {t("desativados")} ·{" "}
                  <span className={fonte.resumo.erros > 0 ? "font-semibold text-destructive" : "font-semibold"}>
                    {fonte.resumo.erros}
                  </span>{" "}
                  {t("com erro")}
                  {fonte.resumo.adiados > 0 ? (
                    <>
                      {" "}
                      · <span className="font-semibold">{fonte.resumo.adiados}</span> {t("para a próxima leitura")}
                    </>
                  ) : null}
                </p>
              ) : null}
            </dd>
          </div>
          {falhou ? (
            <div
              className="rounded-md bg-destructive/10 p-2 text-destructive"
              role="alert"
              data-testid="falha-do-catalogo-do-whatsapp"
              data-rd-catalogo={rd("feed-falha")}
            >
              <p>
                {t("A leitura do catálogo falhou {n} vez(es) seguida(s). Nada foi desativado por causa disso.").replace(
                  "{n}",
                  String(fonte.falhasSeguidas),
                )}
              </p>
              {fonte.ultimoErro ? (
                <p className="mt-1 text-xs">
                  {t("Último motivo:")} {t(fonte.ultimoErro)}
                </p>
              ) : null}
            </div>
          ) : null}
        </dl>
      ) : (
        <div className="mt-3 flex items-center gap-2 text-muted-foreground" data-rd-catalogo={rd("feed-vazio")}>
          <WhatsappLogo aria-hidden />
          <p>
            {podeEditar
              ? t("Escolha o número, confira o que vai entrar e sincronize.")
              : t("Peça a um gerente para ligar o catálogo do WhatsApp.")}
          </p>
        </div>
      )}

      {ligado && fonte.numeroMudou ? (
        <p className="mt-3 rounded-md bg-muted p-2" role="status" data-testid="numero-mudou-do-catalogo-do-whatsapp">
          {t("Esta conexão agora está em outro número. Confira o catálogo novo antes de sincronizar.")}
        </p>
      ) : null}

      {podeEditar && conexoes.length > 0 ? (
        <div
          className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center"
          data-testid="acoes-do-catalogo-do-whatsapp"
          data-rd-catalogo={rd("feed-acoes")}
        >
          <select
            value={conexaoId}
            disabled={ocupado}
            onChange={(e) => {
              setConexaoId(e.target.value);
              limpar();
            }}
            aria-label={t("Número do WhatsApp")}
            className="h-9 w-full min-w-0 rounded-md border bg-background px-2 sm:w-auto sm:max-w-md"
            data-testid="numero-do-catalogo-do-whatsapp"
            data-rd-catalogo={rd("feed-campo")}
          >
            {conexaoId === "" ? <option value="">{t("Escolha o número")}</option> : null}
            {conexoes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.conectada ? c.nome : `${c.nome} (${t("desconectado")})`}
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            disabled={ocupado || conexaoId === ""}
            onClick={() => void conferir()}
            data-testid="conferir-catalogo-do-whatsapp"
          >
            {acao === "conferir" ? <CircleNotch className="animate-spin" aria-hidden /> : null}
            {t("Conferir")}
          </Button>
          <Button
            // Número já ligado sincroniza direto; ligar ou trocar de número passa antes pelo "Conferir".
            disabled={
              ocupado ||
              conexaoId === "" ||
              (conferido ? conferido.recusa !== null : !(ligado && conexaoId === fonte.conexaoId && !fonte.numeroMudou))
            }
            onClick={() => void sincronizar()}
            data-testid="sincronizar-catalogo-do-whatsapp"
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
          {ligado ? (
            <Button
              variant="ghost"
              className="text-destructive"
              disabled={ocupado}
              onClick={() => void desligar()}
              data-testid="desligar-catalogo-do-whatsapp"
            >
              {t("Desligar")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {acao === "sincronizar" ? (
        <p className="mt-2 text-muted-foreground" role="status" data-testid="andamento-do-catalogo-do-whatsapp">
          {faltam === null
            ? t("Lendo o catálogo e baixando as fotos. Pode levar alguns minutos; deixe esta página aberta.")
            : t("Faltam {n} produtos. Deixe esta página aberta.").replace("{n}", String(faltam))}
        </p>
      ) : null}
      {erro ? (
        <p
          className="mt-2 text-destructive"
          role="alert"
          data-testid="erro-do-catalogo-do-whatsapp"
          data-rd-catalogo={rd("feed-erro")}
        >
          {erro}
        </p>
      ) : null}
      {conferido ? (
        <div
          className="mt-2 rounded-md bg-muted p-2 text-muted-foreground"
          data-testid="previa-do-catalogo-do-whatsapp"
          data-rd-catalogo={rd("feed-previa")}
        >
          <p>
            {t("Se sincronizar agora:")} {conferido.resumo.criar} {t("novos")} · {conferido.resumo.atualizar}{" "}
            {t("atualizados")} · {conferido.resumo.desativar} {t("desativados")} · {conferido.resumo.inalterados}{" "}
            {t("sem mudança")} · {conferido.resumo.erros} {t("com erro")}
          </p>
          {conferido.troca_de_numero && conferido.recusa === null ? (
            <p className="mt-1">
              {t("Os produtos que vieram do outro número e não estão neste catálogo serão desativados.")}
            </p>
          ) : null}
        </div>
      ) : null}
      {conferido?.recusa ? (
        <p
          className="mt-2 rounded-md bg-destructive/10 p-2 text-destructive"
          role="alert"
          data-testid="recusa-do-catalogo-do-whatsapp"
          data-rd-catalogo={rd("feed-recusa")}
        >
          {t("Esta leitura não será aplicada:")} {conferido.recusa}
        </p>
      ) : null}
      {errosDosProdutos.length > 0 ? (
        <ul className="mt-2 space-y-1 text-muted-foreground" data-testid="erros-dos-produtos-do-whatsapp">
          {errosDosProdutos.map((e, i) => (
            <li key={i} className="break-words">
              <span className="font-medium">{e.nome ?? t("Produto sem nome")}:</span> {e.motivo}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
