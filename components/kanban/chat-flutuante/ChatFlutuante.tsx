"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { ComposerHandle, RascunhoDoComposer } from "@/components/inbox/Composer";
import { ContextoDoChatFlutuante, type ChatFlutuanteApi } from "./contexto";
import { JanelaDaConversa } from "./JanelaDaConversa";

/**
 * RESPONDER SEM SAIR DO FUNIL.
 *
 * A janela monta o MESMO fio e o MESMO campo de mensagem do Chat, com as mesmas
 * travas (`lib/inbox/travas-do-composer.ts`); nada é copiado. Ela fica por cima
 * do quadro, sem navegar: rolagem, filtros e funil continuam onde estavam.
 *
 * Uma por vez. Abrir outra troca o conteúdo, e o rascunho da anterior fica
 * guardado (o texto é DA conversa, como no Chat) enquanto o funil está aberto.
 */
export function temRascunho(r: RascunhoDoComposer | undefined): boolean {
  return Boolean(r && (r.texto || r.arquivos.length || r.modo === "note" || r.sugestaoUsada));
}

export function ChatFlutuanteProvider({
  children,
  pipelineId,
  assinaHumanos = false,
}: {
  children: ReactNode;
  /** O quadro a reler ao fechar: a última mensagem e o "sem ler" do cartão mudam. */
  pipelineId: string;
  assinaHumanos?: boolean;
}) {
  const [aberta, setAberta] = useState<{
    id: string;
    versao: number;
    rascunho: RascunhoDoComposer | null;
    /** Decidido na abertura: trocar de forma com a conversa aberta remontaria o campo. */
    emTelaCheia: boolean;
  } | null>(null);
  const [minimizada, setMinimizada] = useState(false);
  const composerRef = useRef<ComposerHandle | null>(null);
  const rascunhos = useRef(new Map<string, RascunhoDoComposer>());
  const abertaRef = useRef(aberta);
  useEffect(() => {
    abertaRef.current = aberta;
  }, [aberta]);

  /** Guarda o que está no campo ANTES de a janela trocar ou sumir. */
  const guardarRascunho = useCallback(() => {
    const atual = abertaRef.current;
    const rascunho = composerRef.current?.guardarRascunho?.();
    if (!atual || !rascunho) return;
    if (temRascunho(rascunho)) rascunhos.current.set(atual.id, rascunho);
    else rascunhos.current.delete(atual.id);
  }, []);

  const abrir = useCallback(
    (id: string) => {
      setMinimizada(false);
      if (abertaRef.current?.id === id) return;
      guardarRascunho();
      const rascunho = rascunhos.current.get(id) ?? null;
      const emTelaCheia = window.matchMedia?.("(max-width: 767px)").matches === true;
      setAberta((antes) => ({ id, versao: (antes?.versao ?? 0) + 1, rascunho, emTelaCheia }));
    },
    [guardarRascunho],
  );

  const fechar = useCallback(() => {
    guardarRascunho();
    setAberta(null);
  }, [guardarRascunho]);

  const api = useMemo<ChatFlutuanteApi>(() => ({ abrir }), [abrir]);

  return (
    <ContextoDoChatFlutuante.Provider value={api}>
      {children}
      {aberta && (
        <JanelaDaConversa
          key={`${aberta.id}:${aberta.versao}`}
          conversationId={aberta.id}
          pipelineId={pipelineId}
          composerRef={composerRef}
          rascunhoGuardado={aberta.rascunho}
          assinaHumanos={assinaHumanos}
          emTelaCheia={aberta.emTelaCheia}
          minimizada={minimizada}
          onMinimizar={setMinimizada}
          onFechar={fechar}
          onAbrirConversa={abrir}
        />
      )}
    </ContextoDoChatFlutuante.Provider>
  );
}
