"use client";

/**
 * ANOTAÇÕES DO CLIENTE — o bloco de notas da equipe, na lateral do Inbox.
 *
 * O texto livre que a equipe quer ter à mão durante a conversa: dados da
 * empresa do cliente, combinados, preferências de entrega. Uma anotação por
 * CONTATO (não por conversa, como as notas internas da linha do tempo), gravada
 * em `custom_fields` pelo esquema central `lib/contacts/anotacao-do-cliente.ts`.
 *
 * Salvar manda só `anotacao: { texto, anterior }`: o SERVIDOR troca esta chave
 * sobre a ficha que ele leu (os outros campos ficam como estão) e recusa com 409
 * quando a anotação já não é a que esta tela abriu. No 409 a tela relê a ficha
 * e mantém o texto digitado: o aviso já saiu, e salvar de novo é decisão de quem
 * leu o texto novo.
 */
import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { useMarcaDoPipeline } from "@/lib/redesign/pipeline";
import { useContact } from "@/hooks/contacts/useContact";
import { useUpdateContact } from "@/hooks/contacts/useUpdateContact";
import { useT } from "@/hooks/i18n/useT";
import { lerAnotacao, TETO_DA_ANOTACAO } from "@/lib/contacts/anotacao-do-cliente";
import { ApiError } from "@/lib/api/types";
import { PencilSimple as Pencil, Plus } from "@/lib/ui/icons";

interface Props {
  contactId: string;
  /** Atendente ou acima, fora do suporte só-leitura e com o contato não anonimizado. */
  podeEditar: boolean;
  /**
   * De QUAL tela o bloco é (oficial #5760): `chat` (padrão) é a lateral do
   * Inbox, e usa as marcas do redesign do Chat; `pipeline` é o topo do dossiê
   * do negócio, que é do Pipeline — lá as marcas do Chat não existem, quem
   * marca o bloco é o próprio dossiê (`dossie-anotacoes`), o bloco não leva o
   * divisor da lateral e some para contato anonimizado.
   */
  contexto?: "chat" | "pipeline";
}

export function AnotacoesDoCliente({ contactId, podeEditar, contexto = "chat" }: Props) {
  const t = useT();
  // Os hooks sempre rodam (regra dos hooks); o contexto só escolhe o resultado.
  const rdDoChat = useMarcaDoChat();
  const rd: typeof rdDoChat = contexto === "chat" ? rdDoChat : () => undefined;
  const rdDoPipeline = useMarcaDoPipeline();
  const { data, isLoading, refetch } = useContact(contactId);
  const atualizar = useUpdateContact(contactId);
  // `null` = editor fechado. Texto vazio é um rascunho que apaga a anotação.
  const [texto, setTexto] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  // A anotação que esta edição abriu — o servidor só grava se ela ainda for a vigente.
  const [anterior, setAnterior] = useState("");

  const anotacao = lerAnotacao(data?.data?.custom_fields);

  /*
   * O contato ANONIMIZADO não aceita escrita — o `PATCH` devolve 403 e o
   * `custom_fields` dele já foi zerado pelo gatilho da LGPD. No dossiê o bloco
   * some (quem o monta só tem o `contact_id`; é este componente quem lê a
   * ficha); na lateral do Inbox quem chama já não o monta.
   */
  const anonimizado = data?.data?.is_anonymized === true;

  function abrir() {
    setTexto(anotacao);
    setAnterior(anotacao);
  }

  async function salvar() {
    if (texto === null) return;
    setSalvando(true);
    try {
      const resposta = await atualizar.mutateAsync({ anotacao: { texto, anterior } });
      toast.success(t("Anotação salva."));
      // O que foi digitado durante a gravação continua no campo (oficial #6870),
      // e o próximo salvar parte do que o servidor acabou de gravar.
      setAnterior(lerAnotacao(resposta?.data?.custom_fields));
      setTexto((atual) => (atual === texto ? null : atual));
    } catch (err) {
      // `useUpdateContact` já mostrou o erro da API. No conflito, relê a ficha:
      // a anotação nova aparece, e o próximo salvar parte dela.
      if (err instanceof ApiError && err.status === 409) {
        try {
          const relido = await refetch();
          setAnterior(lerAnotacao(relido.data?.data?.custom_fields));
        } catch (erroDaReleitura) {
          showApiError(erroDaReleitura);
        }
      }
    } finally {
      setSalvando(false);
    }
  }

  if (contexto === "pipeline" && anonimizado) return null;

  const bloco = (
    <>
      <section data-testid="inbox-anotacoes" className="min-w-0">
        <div data-rd-chat={rd("secao-topo")} className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-text">{t("Anotações do cliente")}</h3>
          {podeEditar && texto === null && anotacao && (
            <button
              type="button"
              onClick={abrir}
              title={t("Editar anotação")}
              aria-label={t("Editar anotação")}
              data-testid="editar-anotacao"
              className="rounded-md p-1 text-text-muted hover:bg-surface-elevated hover:text-text"
            >
              <Pencil className="size-3.5" aria-hidden />
            </button>
          )}
        </div>

        {isLoading ? (
          <Skeleton className="mt-2 h-14 w-full" />
        ) : !data?.data ? (
          // Sem a ficha não se sabe se há anotação: oferecer um campo vazio
          // convidaria a escrever por cima do que não carregou.
          <div className="mt-2 space-y-2">
            <p role="alert" className="text-xs text-error-fg">{t("Erro ao carregar contato.")}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>
              {t("Tentar novamente")}
            </Button>
          </div>
        ) : texto !== null ? (
          <div className="mt-2 space-y-2">
            <Textarea
              autoFocus
              rows={5}
              value={texto}
              maxLength={TETO_DA_ANOTACAO}
              onChange={(e) => setTexto(e.target.value)}
              placeholder={t("Ex.: empresa de enxoval em Recife, compra no atacado todo mês, entregar à tarde.")}
              aria-label={t("Anotações do cliente")}
              data-testid="texto-da-anotacao"
              data-rd-chat={rd("anotacao-campo")}
              className="text-xs"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-text-muted">
                {texto.length}/{TETO_DA_ANOTACAO}
              </span>
              <div className="flex gap-1">
                <Button size="sm" variant="outline" onClick={() => setTexto(null)} disabled={salvando}>
                  {t("Cancelar")}
                </Button>
                <Button size="sm" onClick={() => void salvar()} disabled={salvando} data-testid="salvar-anotacao">
                  {t("Salvar")}
                </Button>
              </div>
            </div>
          </div>
        ) : anotacao ? (
          <p
            data-rd-chat={rd("anotacao-texto")}
            className="mt-2 rounded-md border border-warning/40 bg-warning-bg p-2 text-xs whitespace-pre-wrap wrap-anywhere text-warning-fg"
            data-testid="anotacao-do-cliente"
          >
            {anotacao}
          </p>
        ) : podeEditar ? (
          rd("anotacao-nova") ? (
            // Redesign (v49): o mesmo tracejado do "+ Tag" da ficha.
            <button
              type="button"
              onClick={abrir}
              data-testid="adicionar-anotacao"
              data-rd-chat={rd("anotacao-nova")}
              className="mt-2 inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-border-strong px-3 text-xs font-semibold text-muted-foreground hover:text-text"
            >
              <Plus className="size-3.5" aria-hidden />
              {t("Adicionar anotação")}
            </button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              className="mt-2 w-full text-xs"
              onClick={abrir}
              data-testid="adicionar-anotacao"
            >
              <Plus className="mr-1 size-3.5" aria-hidden />
              {t("Adicionar anotação")}
            </Button>
          )
        ) : (
          <p className="mt-2 text-xs text-text-muted">{t("Nenhuma anotação sobre este cliente.")}</p>
        )}
      </section>
      {contexto === "chat" && <Separator />}
    </>
  );

  // No dossiê o bloco vem numa moldura própria (e some junto com ela quando o
  // contato está anonimizado — o `return null` acima).
  if (contexto === "pipeline") {
    return (
      <div
        data-testid="dossie-anotacoes"
        data-rd-pipeline={rdDoPipeline("dossie-anotacoes")}
        className="mt-3 rounded-md border border-border p-3"
      >
        {bloco}
      </div>
    );
  }
  return bloco;
}
