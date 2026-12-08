"use client";
/**
 * "Enviar um teste para mim": o teste vai para o WhatsApp do perfil de quem
 * clicou (o servidor resolve o número pela sessão; a tela não manda número).
 *
 * ═══ `apiClient` com UMA tentativa ═══
 *
 * O padrão do `apiClient` repete 429 esperando o `Retry-After` — e o limite
 * deste botão é de dez minutos: o clique ficaria "Enviando…" por até vinte
 * minutos, e cada repetição gastaria mais uma vaga do contador. Com
 * `maxAttempts: 1` o 429 é a resposta e vai direto para a tela. O cliente segue
 * pondo a organização da aba e a `Idempotency-Key` em toda escrita.
 *
 * ═══ Uma chamada por vez ═══
 *
 * A trava é um `useRef`, não o estado: dois cliques no mesmo quadro chegam
 * antes de o React pintar o botão desabilitado.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";

type Estado =
  | { fase: "ocioso" }
  | { fase: "enviando" }
  | { fase: "enviado"; destino: string }
  | { fase: "erro"; codigo: string; mensagem: string | null };

/** Quanto tempo o "Teste enviado" fica na tela. */
export const DURACAO_DO_AVISO_MS = 6000;

/** O prazo do envio do teste (sai pelo WhatsApp; uma tentativa só). */
export const PRAZO_DO_TESTE_MS = 30_000;

/** O código da tela quando o teste não saiu e o servidor não disse por quê. */
export const CODIGO_TESTE_FALHOU = "teste_falhou";

/**
 * Erro com uma frase pronta para a tela, lançado por `obterCampanhaId`
 * (ex.: "A campanha foi salva, mas a imagem não.").
 */
export class ErroDoTesteParaMim extends Error {}

export function BotaoTesteParaMim({
  campanhaId,
  obterCampanhaId,
  ehAdmin,
}: {
  campanhaId?: string;
  /**
   * O assistente ainda pode não ter salvo a campanha: este passo salva o
   * rascunho e devolve o id (`null` = não deu para salvar, e quem chamou já
   * mostrou o motivo). Tem precedência sobre `campanhaId`.
   */
  obterCampanhaId?: () => Promise<string | null>;
  ehAdmin: boolean;
}) {
  const t = useT();
  const [estado, setEstado] = useState<Estado>({ fase: "ocioso" });
  const emVoo = useRef(false);

  useEffect(() => {
    if (estado.fase !== "enviado") return;
    const id = setTimeout(() => setEstado({ fase: "ocioso" }), DURACAO_DO_AVISO_MS);
    return () => clearTimeout(id);
  }, [estado]);

  async function enviar() {
    if (emVoo.current) return;
    emVoo.current = true;
    try {
      await enviarUmaVez();
    } finally {
      emVoo.current = false;
    }
  }

  async function enviarUmaVez() {
    setEstado({ fase: "enviando" });
    let id = campanhaId ?? null;
    if (obterCampanhaId) {
      try {
        id = await obterCampanhaId();
      } catch (err) {
        setEstado({ fase: "erro", codigo: CODIGO_TESTE_FALHOU, mensagem: mensagemDoErro(err) });
        return;
      }
    }
    if (!id) {
      setEstado({ fase: "ocioso" });
      return;
    }
    try {
      const corpo = await apiClient.post<{ data?: { destino_mascarado?: string } }>(
        `/api/v1/campaigns/${encodeURIComponent(id)}/testar`,
        { para_mim: true },
        { maxAttempts: 1, timeoutMs: PRAZO_DO_TESTE_MS },
      );
      setEstado({ fase: "enviado", destino: corpo?.data?.destino_mascarado ?? "" });
    } catch (err) {
      setEstado({
        fase: "erro",
        codigo: err instanceof ApiError ? err.code : CODIGO_TESTE_FALHOU,
        mensagem: mensagemDoErro(err),
      });
    }
  }

  return (
    <div className="space-y-2">
      <Button size="sm" variant="outline" disabled={estado.fase === "enviando"} onClick={() => void enviar()}>
        {estado.fase === "enviando" ? t("Enviando teste…") : t("Enviar um teste para mim")}
      </Button>
      {estado.fase === "enviado" && (
        <p role="status" className="text-sm text-success-fg">
          {t("Teste enviado para {destino}.").replace("{destino}", estado.destino)}
        </p>
      )}
      {estado.fase === "erro" && (
        <p role="alert" className="text-sm text-error-fg">
          {estado.codigo === "perfil_sem_whatsapp" ? (
            <>
              {t("Seu WhatsApp não está cadastrado. Um administrador cadastra em Agente de IA › Aviso no WhatsApp.")}
              {ehAdmin && (
                <>
                  {" "}
                  <Link href="/app/ai/cases/avisos" className="underline">
                    {t("Abrir Aviso no WhatsApp")}
                  </Link>
                </>
              )}
            </>
          ) : estado.codigo === "numero_desconectado" ? (
            t("O número desta campanha não está conectado. Conecte-o em Conexões e tente de novo.")
          ) : estado.codigo === "rate_limited" ? (
            // Há dois limites (por campanha e por hora): a frase do servidor diz qual.
            (estado.mensagem ?? t("Você já mandou cinco testes para você nos últimos minutos. Espere um pouco antes do próximo."))
          ) : estado.mensagem ? (
            estado.mensagem
          ) : (
            t("Não foi possível enviar o teste agora.")
          )}
        </p>
      )}
    </div>
  );
}

/** A frase de um erro que já vem pronta para a tela; o resto vira a frase genérica. */
function mensagemDoErro(err: unknown): string | null {
  if (err instanceof ErroDoTesteParaMim) return err.message || null;
  // A frase do servidor; a sintetizada pelo cliente ("HTTP 502") não é frase.
  if (err instanceof ApiError && err.message && err.message !== err.code && !/^HTTP \d+$/.test(err.message)) {
    return err.message;
  }
  return null;
}
