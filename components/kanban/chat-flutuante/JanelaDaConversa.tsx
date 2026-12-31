"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { AvisoDeConexao, useBloqueioPelaConexao } from "@/components/inbox/AvisoDeConexao";
import { AvisoDeRitmo } from "@/components/inbox/AvisoDeRitmo";
import { ChatThread } from "@/components/inbox/ChatThread";
import { Composer, type ComposerHandle, type RascunhoDoComposer } from "@/components/inbox/Composer";
import { JanelaFechadaAviso } from "@/components/inbox/JanelaFechadaAviso";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth, usePermission } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useClaimConversation } from "@/hooks/inbox/useClaimConversation";
import { isNotFound, useConversation } from "@/hooks/inbox/useConversation";
import { useMarkAsRead } from "@/hooks/inbox/useMarkAsRead";
import { useParticipantesDaConversa } from "@/hooks/inbox/useParticipantesDaConversa";
import { useAgoraDaTela } from "@/hooks/system/useAgoraDaTela";
import { roleAtLeast } from "@/lib/auth/types";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { rotuloParaAEquipe } from "@/lib/contacts/rotulo-do-contato";
import { travasDoComposer } from "@/lib/inbox/travas-do-composer";
import { useMarcaDoPipeline } from "@/lib/redesign/pipeline";
import type { Message } from "@/lib/types/messaging";
import { useAlturaVisivel } from "@/lib/ui/altura-visivel";
import { ArrowSquareOut, Minus, X } from "@/lib/ui/icons";
import { iniciaisDoNome } from "@/lib/ui/iniciais";
import { cn } from "@/lib/utils";
import { temRascunho } from "@/components/inbox/rascunho-do-composer";

/**
 * A janela da conversa, presa no canto do quadro (no celular, folha de tela
 * cheia). Minimizar ESCONDE o corpo, não desmonta: o texto e os anexos seguem no
 * campo. E, minimizada, a conversa não é marcada como lida.
 */
export function JanelaDaConversa({
  conversationId,
  pipelineId,
  composerRef,
  rascunhoGuardado,
  assinaHumanos,
  emTelaCheia,
  minimizada,
  onMinimizar,
  onFechar,
  onAbrirConversa,
}: {
  conversationId: string;
  pipelineId: string;
  composerRef: RefObject<ComposerHandle | null>;
  rascunhoGuardado: RascunhoDoComposer | null;
  assinaHumanos: boolean;
  emTelaCheia: boolean;
  minimizada: boolean;
  onMinimizar: (v: boolean) => void;
  onFechar: () => void;
  onAbrirConversa: (id: string) => void;
}) {
  const t = useT();
  const rd = useMarcaDoPipeline();
  const qc = useQueryClient();
  const { user, activeOrg } = useAuth();
  const consulta = useConversation(conversationId, true);
  const conversa = consulta.data ?? null;
  const participantes = useParticipantesDaConversa(conversa?.id ?? "");
  const assumir = useClaimConversation();
  const agora = useAgoraDaTela();
  const podeResponder = usePermission("chat.responder");
  const bloqueioPelaConexao = useBloqueioPelaConexao(conversa && !conversa.is_group ? conversa : null, user.id);
  const [respondendo, setRespondendo] = useState<Message | null>(null);
  const folhaRef = useRef<HTMLDivElement | null>(null);
  useAlturaVisivel(folhaRef, emTelaCheia);

  useMarkAsRead(minimizada ? null : (conversa?.id ?? null), conversa?.unread_count_for_assignee ?? 0);

  // Quem clicou na mensagem quer escrever: o cursor vai para o campo, uma vez.
  // No celular não: abriria o teclado por cima da conversa.
  const focou = useRef(false);
  useEffect(() => {
    if (!conversa || focou.current || emTelaCheia) return;
    focou.current = true;
    composerRef.current?.focus();
  }, [conversa, emTelaCheia, composerRef]);

  const suporteSomenteLeitura = user.support?.access_mode === "support_readonly";
  const travas = travasDoComposer(conversa, {
    agora,
    t,
    usuarioId: user.id,
    suporteSomenteLeitura,
    podeResponder,
    bloqueioPelaConexao,
    bloquearAteAssumir: activeOrg?.interface_settings?.bloquearAteAssumir === true,
    participaDoAtendimento: participantes.data?.some((p) => p.user_id === user.id) === true,
    recebeAtendimento: activeOrg?.recebe_atendimento,
  });

  const contato = conversa?.contacts ?? null;
  const provider = conversa?.channel_sessions?.provider ?? null;
  const nome = conversa ? rotuloParaAEquipe(contato, t) : t("Conversa");
  const naoLidas = conversa?.unread_count_for_assignee ?? 0;
  const detalhe = [
    contato?.phone_number ? phoneForDisplay(contato.phone_number) : null,
    conversa?.channel_sessions?.display_name,
  ]
    .filter(Boolean)
    .join(" · ");

  function fechar() {
    // Cache, não rota: o cartão se atualiza sem mexer em rolagem nem filtro.
    void qc.invalidateQueries({ queryKey: ["board", pipelineId] });
    onFechar();
  }

  function aoTeclar(e: KeyboardEvent<HTMLElement>) {
    // Menu ou seletor aberto por cima já consumiu o Esc; o que abre em portal
    // também sobe até aqui pela árvore do React, e não é o foco desta janela.
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (temRascunho(composerRef.current?.guardarRascunho?.())) return;
    fechar();
  }

  const avatar = (
    <Avatar className="size-8 shrink-0" aria-hidden>
      {contato?.avatar_storage_path && !contato.is_anonymized ? (
        <AvatarImage src={`/api/v1/contacts/${contato.id}/avatar`} alt="" className="object-cover" />
      ) : null}
      <AvatarFallback className="text-xs font-semibold">{iniciaisDoNome(nome) ?? "?"}</AvatarFallback>
    </Avatar>
  );
  const alvo = "size-11 shrink-0 px-0 md:size-8";

  const cabecalho = (
    <header
      data-rd-pipeline={rd("chat-cabecalho")}
      className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3"
    >
      {avatar}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-text" data-testid="chat-flutuante-nome">
          {nome}
        </p>
        {detalhe && <p className="truncate text-xs text-muted-foreground tabular-nums">{detalhe}</p>}
      </div>
      <Button asChild variant="ghost" size="sm" className={alvo}>
        <Link
          href={`/app/inbox?id=${conversationId}`}
          aria-label={t("Abrir no Chat")}
          title={t("Abrir no Chat")}
        >
          <ArrowSquareOut size={16} aria-hidden />
        </Link>
      </Button>
      {!emTelaCheia && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={alvo}
          onClick={() => onMinimizar(true)}
          aria-label={t("Minimizar")}
          title={t("Minimizar")}
        >
          <Minus size={16} aria-hidden />
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={alvo}
        onClick={fechar}
        aria-label={t("Fechar")}
        title={t("Fechar")}
        data-testid="chat-flutuante-fechar"
      >
        <X size={16} aria-hidden />
      </Button>
    </header>
  );

  let corpo: ReactNode;
  if (conversa) {
    corpo = (
      <>
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <ChatThread
            conversationId={conversa.id}
            provider={provider}
            agora={agora}
            onResponder={setRespondendo}
            dono={{
              userId: conversa.assigned_to_user_id ?? null,
              nome: conversa.assigned_to_user_name ?? null,
            }}
            contatoId={contato?.id ?? null}
            // Acompanhar o fim do fio não pode arrastar o quadro por baixo.
            soNaCaixa
          />
        </div>
        {!suporteSomenteLeitura && <AvisoDeRitmo conversa={conversa} />}
        {!conversa.is_group && (
          <AvisoDeConexao
            conversa={conversa}
            userId={user.id}
            contactId={contato?.id ?? null}
            onAbrirConversa={onAbrirConversa}
          />
        )}
        {travas.semPermissao && (
          <p className="border-t border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
            {travas.semPermissao}
          </p>
        )}
        {/* O campo manda assumir, e o "Assumir" do Chat mora no cabeçalho que
            esta janela não monta: sem o botão a ordem não teria onde ser cumprida. */}
        {travas.aguardandoAssumir && !suporteSomenteLeitura && (
          <div className="flex shrink-0 justify-end border-t border-border px-3 py-1.5">
            <Button
              type="button"
              size="sm"
              className="max-md:min-h-11"
              disabled={assumir.isPending}
              onClick={() =>
                assumir.mutate({
                  conversation_id: conversa.id,
                  expected_assignee: conversa.assigned_to_user_id ?? null,
                })
              }
            >
              {t("Assumir")}
            </Button>
          </div>
        )}
        {travas.motivoDaJanela && (
          <JanelaFechadaAviso conversationId={conversa.id} provider={provider} motivo={travas.motivoDaJanela} />
        )}
        <Composer
          ref={composerRef}
          conversationId={conversa.id}
          rascunhoGuardado={rascunhoGuardado}
          blockedReason={travas.blockedReason}
          janelaFechada={travas.janelaFechada}
          janelaSoDe24h={travas.janelaSoDe24h}
          disabled={travas.disabled}
          aguardandoAssumir={travas.aguardandoAssumir}
          contactName={contato?.name ?? null}
          contactDisplayName={contato?.display_name}
          currentContactId={conversa.contact_id}
          respondendo={respondendo}
          onCancelarResposta={() => setRespondendo(null)}
          assinaHumanos={assinaHumanos}
          usuarioId={user.id}
          onAbrirConversa={onAbrirConversa}
          provider={provider}
          lastInboundAt={conversa.last_inbound_at ?? null}
          channelSessionId={conversa.channel_session_id ?? null}
          podeGerenciarMensagens={
            (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "manager")
          }
        />
      </>
    );
  } else if (consulta.isPending) {
    corpo = (
      <div role="status" aria-label={t("Carregando…")} className="flex flex-1 flex-col justify-end gap-3 p-4">
        {["w-2/3", "ml-auto w-1/2", "w-1/2", "ml-auto w-2/3"].map((c) => (
          <Skeleton key={c} className={cn("h-10 rounded-lg", c)} />
        ))}
      </div>
    );
  } else {
    const semAcesso = isNotFound(consulta.error);
    corpo = (
      <div
        role="status"
        className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground"
      >
        {semAcesso ? t("Esta conversa não está no seu acesso.") : t("Não foi possível carregar a conversa.")}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-md:min-h-11"
          onClick={() => (semAcesso ? fechar() : void consulta.refetch())}
        >
          {semAcesso ? t("Fechar") : t("Tentar novamente")}
        </Button>
      </div>
    );
  }

  if (emTelaCheia) {
    return (
      <Sheet open onOpenChange={(v) => !v && fechar()}>
        <SheetContent
          ref={folhaRef}
          side="bottom"
          aria-describedby={undefined}
          data-testid="chat-flutuante"
          data-rd-pipeline={rd("chat-janela")}
          // `--vv-altura`: com o teclado aberto a folha encolhe e o campo segue à
          // vista. O X da gaveta sai: o "Fechar" é o do cabeçalho.
          className="top-[var(--vv-topo,0px)] bottom-auto flex h-[var(--vv-altura,100dvh)] flex-col gap-0 border-0 p-0 [&>button]:hidden"
        >
          <SheetTitle className="sr-only">{`${t("Conversa com")} ${nome}`}</SheetTitle>
          {cabecalho}
          {corpo}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <>
      {minimizada && (
        <button
          type="button"
          onClick={() => onMinimizar(false)}
          aria-label={`${t("Restaurar")}: ${nome}${naoLidas > 0 ? `, ${naoLidas} ${t("sem ler")}` : ""}`}
          title={t("Restaurar")}
          data-testid="chat-flutuante-pilula"
          data-rd-pipeline={rd("chat-pilula")}
          className="fixed right-4 bottom-[calc(var(--rodape-ocupado,0px)+1rem)] z-40 flex h-11 w-60 items-center gap-2 rounded-full border border-border bg-background px-2 text-left shadow-lg hover:bg-muted"
        >
          {avatar}
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-text">{nome}</span>
          {naoLidas > 0 && (
            <span className="shrink-0 rounded-full bg-primary px-2 text-xs font-medium text-primary-foreground tabular-nums">
              {naoLidas}
            </span>
          )}
        </button>
      )}
      <section
        role="dialog"
        aria-modal="false"
        aria-label={`${t("Conversa com")} ${nome}`}
        data-testid="chat-flutuante"
        data-rd-pipeline={rd("chat-janela")}
        onKeyDown={aoTeclar}
        // z-40: acima do quadro, abaixo dos diálogos e menus (z-50).
        // `hidden`, e não desmontar: minimizar não joga fora o que foi digitado.
        className={cn(
          "fixed right-4 bottom-[calc(var(--rodape-ocupado,0px)+1rem)] z-40 h-[min(640px,calc(100dvh-6rem-var(--rodape-ocupado,0px)))] w-[400px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl",
          minimizada ? "hidden" : "flex",
        )}
      >
        {cabecalho}
        {corpo}
      </section>
    </>
  );
}
