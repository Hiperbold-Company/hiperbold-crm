"use client";
import { useCallback, useEffect, useRef, useState } from "react";

import { apiClient } from "@/lib/api/client";

/**
 * Tocador das prévias de voz: pede o áudio a uma rota de prévia (que devolve
 * `{ audioBase64, mimeType }` inline, sem persistir nada) e toca num
 * `<audio>` que o chamador monta com `audioRef` e `eventosDoAudio`.
 *
 * Compartilhado pela tela de provedores (voz do ElevenLabs) e pela aba Voz do
 * agente de ligação (vozes da OpenAI). O erro da rota NÃO é engolido: `ouvir`
 * relança, e cada tela decide como mostrar (toast, motivo do provedor…).
 */
export function usePreviaDeVoz() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [gerando, setGerando] = useState(false);
  const [tocando, setTocando] = useState(false);

  const parar = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    setTocando(false);
  }, []);

  // Sair da tela com a prévia tocando não deixa o som seguindo sozinho.
  useEffect(() => () => audioRef.current?.pause(), []);

  const ouvir = useCallback(
    async (url: string, corpo: Record<string, unknown>): Promise<void> => {
      parar();
      setGerando(true);
      try {
        const res = await apiClient.post<{ data: { audioBase64: string; mimeType: string } }>(url, corpo);
        const audio = audioRef.current;
        if (audio) {
          audio.src = `data:${res.data.mimeType};base64,${res.data.audioBase64}`;
          await audio.play();
          setTocando(true);
        }
      } finally {
        setGerando(false);
      }
    },
    [parar],
  );

  const eventosDoAudio = {
    onEnded: () => setTocando(false),
    onPause: () => setTocando(false),
  };

  return { audioRef, gerando, tocando, ouvir, parar, eventosDoAudio };
}
