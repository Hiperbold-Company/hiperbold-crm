"use client";

/**
 * A chave "IA aplica sozinha" de uma etiqueta (C20 do v49, migration 1046).
 *
 * Ligada, o agente de IA põe a etiqueta sem perguntar quando a conversa se
 * encaixa. Desligada, ele só sugere, e a sugestão espera a equipe em
 * IA › Sugestões. A troca grava na hora (`definir_ia_aplica`); falha volta a
 * chave para o estado anterior e diz o porquê.
 */
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { Switch } from "@/components/ui/switch";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

const ERROS: Record<string, string> = {
  forbidden: "Só um gerente ou administrador da organização pode mudar as etiquetas.",
  mfa_required: "Confirme o segundo fator para mudar as etiquetas.",
  etiqueta_inexistente: "Esta etiqueta não existe mais nesta organização. Recarregue a página.",
};

export function ChaveIaAplica({ tag, ligado, idioma }: { tag: string; ligado: boolean; idioma: Idioma }) {
  const t = (texto: string) => traduzir(texto, idioma);
  const router = useRouter();
  const [valor, setValor] = useState(ligado);
  const [ocupado, setOcupado] = useState(false);

  async function trocar(proximo: boolean) {
    const anterior = valor;
    setValor(proximo);
    setOcupado(true);
    try {
      const resposta = await fetch("/api/v1/tags/vocabulario", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acao: "definir_ia_aplica", tag, ia_aplica: proximo }),
      });
      if (!resposta.ok) {
        const corpo = (await resposta.json().catch(() => null)) as { error?: { code?: string } } | null;
        setValor(anterior);
        toast.error(t(ERROS[corpo?.error?.code ?? ""] ?? "Não foi possível concluir agora. Tente de novo."));
        return;
      }
      toast.success(
        proximo
          ? t("A IA vai aplicar esta etiqueta sozinha.")
          : t("A IA vai só sugerir esta etiqueta para a equipe aprovar."),
      );
      router.refresh();
    } catch {
      setValor(anterior);
      toast.error(t("Não foi possível falar com o servidor. Recarregue a página e confira antes de tentar de novo."));
    } finally {
      setOcupado(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <Switch
        checked={valor}
        disabled={ocupado}
        onCheckedChange={(v) => void trocar(v)}
        aria-label={`${t("IA aplica sozinha")}: ${tag}`}
      />
      <span className="text-sm text-muted-foreground" aria-hidden>
        {valor ? t("Sim") : t("Não")}
      </span>
    </span>
  );
}
