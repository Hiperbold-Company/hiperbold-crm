"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { ErroDaBusca } from "@/components/inbox/enriquecimento/estadoDaTela";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import type { MotivoSemBusca } from "@/lib/enriquecimento/regras";

/** A busca pode levar até um minuto: o prazo do POST é maior que o padrão. */
export const PRAZO_DA_BUSCA_MS = 70_000;
/** De quanto em quanto o resumo é relido enquanto outra busca do contato roda. */
export const INTERVALO_DA_RELEITURA_MS = 5_000;

/** Traduz o erro HTTP da rota de busca para o que a tela entende. */
export function erroDaBuscaDe(err: unknown): ErroDaBusca {
  if (err instanceof ApiError) {
    const d = err.details ?? {};
    if (err.status === 429 && err.code === "enrichment_limite_org") return { codigo: "limite_org" };
    // Teto por hora: passa sozinho, então a tela não fala em "amanhã".
    // `retry_after_segundos` (inteiro 1..3600) é o mesmo prazo do Retry-After; fora disso, ignora.
    if (err.status === 429 && err.code === "enrichment_limite_hora") {
      const s = d.retry_after_segundos;
      return Number.isInteger(s) && (s as number) >= 1 && (s as number) <= 3600
        ? { codigo: "limite_hora", retry_after_segundos: s as number }
        : { codigo: "limite_hora" };
    }
    if (err.status === 429 && err.code === "enrichment_limite_contato") {
      return {
        codigo: "limite_contato",
        proxima_busca_em: typeof d.proxima_busca_em === "string" ? d.proxima_busca_em : null,
      };
    }
    if (err.status === 422 && err.code === "enrichment_sem_dados") {
      return {
        codigo: "sem_dados",
        motivo: typeof d.motivo === "string" ? (d.motivo as MotivoSemBusca) : undefined,
      };
    }
    if (err.status === 409 && err.code === "enrichment_em_andamento") return { codigo: "em_andamento" };
  }
  return { codigo: "falhou" };
}

/**
 * "Buscar dados da empresa": dispara a busca, expõe o estado e deixa a tela
 * reler o resumo. `onSucesso` roda quando a busca termina bem; `onReler` roda
 * a cada 5 s enquanto outra busca do mesmo contato está em andamento (409),
 * até o resumo trazer o dado (`temDado()`) ou 70 s passarem.
 */
export function useBuscarDadosDaEmpresa({
  contactId,
  onSucesso,
  onReler,
  temDado,
}: {
  contactId: string | null;
  onSucesso: () => void;
  onReler?: () => void;
  /** O resumo já traz o enriquecimento? Para encerrar a espera do 409. */
  temDado?: boolean;
}) {
  const [buscando, setBuscando] = useState(false);
  const [erroDaBusca, setErroDaBusca] = useState<ErroDaBusca | null>(null);
  const [esperando, setEsperando] = useState(false);
  const contatoAtual = useRef(contactId);
  const chamada = useRef(0);
  const callbacks = useRef({ onSucesso, onReler });
  // Já havia dado quando a espera começou (atualização): só um dado NOVO a encerra.
  const haviaDado = useRef(false);
  const temDadoAgora = useRef(temDado);
  // As referências acompanham o último render sem escrever durante ele.
  useEffect(() => {
    callbacks.current = { onSucesso, onReler };
    temDadoAgora.current = temDado;
  });

  // Trocou de contato: o que estava em curso deixa de valer.
  useEffect(() => {
    contatoAtual.current = contactId;
    chamada.current += 1;
    setBuscando(false);
    setEsperando(false);
    setErroDaBusca(null);
  }, [contactId]);

  const buscar = useCallback(
    async (opts?: { atualizar?: boolean }) => {
      if (!contactId) return;
      const id = ++chamada.current;
      const valeAinda = () => id === chamada.current && contatoAtual.current === contactId;
      setErroDaBusca(null);
      setEsperando(false);
      setBuscando(true);
      try {
        await apiClient.post(
          `/api/v1/contacts/${contactId}/enriquecimento`,
          { atualizar: opts?.atualizar === true },
          { timeoutMs: PRAZO_DA_BUSCA_MS },
        );
        if (!valeAinda()) return;
        setBuscando(false);
        callbacks.current.onSucesso();
      } catch (err) {
        if (!valeAinda()) return;
        const erro = erroDaBuscaDe(err);
        if (erro.codigo === "em_andamento") {
          // Outra busca do contato roda: segue "buscando" e espera o resumo.
          haviaDado.current = Boolean(temDadoAgora.current);
          setEsperando(true);
          return;
        }
        setBuscando(false);
        setErroDaBusca(erro);
      }
    },
    [contactId],
  );

  // Espera do 409: relê o resumo a cada 5 s, até ele trazer o dado ou 70 s.
  useEffect(() => {
    if (!esperando) return;
    const intervalo = setInterval(() => callbacks.current.onReler?.(), INTERVALO_DA_RELEITURA_MS);
    const limite = setTimeout(() => {
      setEsperando(false);
      setBuscando(false);
    }, PRAZO_DA_BUSCA_MS);
    return () => {
      clearInterval(intervalo);
      clearTimeout(limite);
    };
  }, [esperando]);

  useEffect(() => {
    if (esperando && temDado && !haviaDado.current) {
      setEsperando(false);
      setBuscando(false);
    }
  }, [esperando, temDado]);

  return { buscar, buscando, erroDaBusca };
}
