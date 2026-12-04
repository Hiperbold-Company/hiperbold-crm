"use client";
/**
 * "Enviar um teste para mim": o teste vai para o WhatsApp do perfil de quem
 * clicou (o servidor resolve o número pela sessão; a tela não manda número).
 *
 * ═══ Por que `fetch` e não `apiClient` ═══
 *
 * O `apiClient` repete 429 esperando o `Retry-After` — e o limite deste botão é
 * de dez minutos: o clique ficaria "Enviando…" por até vinte minutos, e cada
 * repetição gastaria mais uma vaga do contador. Aqui o 429 é a resposta, e vai
 * direto para a tela. A organização da aba segue no header, como em toda escrita.
 */
import Link from "next/link";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { HEADER_ORG_DA_ABA, orgDaAba } from "@/lib/auth/org-da-aba";

type Estado =
  | { fase: "ocioso" }
  | { fase: "enviando" }
  | { fase: "enviado"; destino: string }
  | { fase: "erro"; codigo: string; mensagem: string | null };

/** Quanto tempo o "Teste enviado" fica na tela. */
export const DURACAO_DO_AVISO_MS = 6000;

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

  useEffect(() => {
    if (estado.fase !== "enviado") return;
    const id = setTimeout(() => setEstado({ fase: "ocioso" }), DURACAO_DO_AVISO_MS);
    return () => clearTimeout(id);
  }, [estado]);

  async function enviar() {
    setEstado({ fase: "enviando" });
    let id = campanhaId ?? null;
    if (obterCampanhaId) {
      try {
        id = await obterCampanhaId();
      } catch {
        setEstado({ fase: "erro", codigo: "falha", mensagem: null });
        return;
      }
    }
    if (!id) {
      setEstado({ fase: "ocioso" });
      return;
    }
    try {
      const headers: Record<string, string> = {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      };
      const aba = orgDaAba();
      if (aba?.orgId) headers[HEADER_ORG_DA_ABA] = aba.orgId;
      const res = await fetch(`/api/v1/campaigns/${encodeURIComponent(id)}/testar`, {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({ para_mim: true }),
      });
      const corpo = (await res.json().catch(() => null)) as
        | { data?: { destino_mascarado?: string }; error?: { code?: string; message?: string } }
        | null;
      if (res.ok) {
        setEstado({ fase: "enviado", destino: corpo?.data?.destino_mascarado ?? "" });
        return;
      }
      setEstado({
        fase: "erro",
        codigo: corpo?.error?.code ?? (res.status === 429 ? "rate_limited" : "falha"),
        mensagem: corpo?.error?.message ?? null,
      });
    } catch {
      setEstado({ fase: "erro", codigo: "falha", mensagem: null });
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
              {t("Seu WhatsApp não está cadastrado. Um administrador cadastra em IA › Avisos.")}
              {ehAdmin && (
                <>
                  {" "}
                  <Link href="/app/ai/cases/avisos" className="underline">
                    {t("Abrir IA › Avisos")}
                  </Link>
                </>
              )}
            </>
          ) : estado.codigo === "numero_desconectado" ? (
            t("O número desta campanha não está conectado. Conecte-o em Conexões e tente de novo.")
          ) : estado.codigo === "rate_limited" ? (
            t("Você já mandou cinco testes para você nos últimos minutos. Espere um pouco antes do próximo.")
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
