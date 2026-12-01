"use client";

import { useState } from "react";

import { caminhoDeOrigemValido } from "@/lib/auth/url-do-403";
import { useT } from "@/lib/i18n/IdiomaProvider";

type Estado = "parado" | "enviando" | "enviado" | "ja_pedido" | "erro";

/**
 * O botão "Pedir acesso" da página 403 do redesign. Manda a tela de onde a
 * pessoa veio (o `referrer` do mesmo site; sem ele, `/app`) e mostra o desfecho:
 * pedido enviado, ou "já pediu nas últimas 24 h". Quem decide o limite é a rota.
 */
export function PedirAcesso({ telaPadrao = "/app", de }: { telaPadrao?: string; de?: string | null }) {
  const t = useT();
  const [estado, setEstado] = useState<Estado>("parado");
  const [erro, setErro] = useState<string | null>(null);

  async function pedir() {
    setEstado("enviando");
    setErro(null);
    try {
      const res = await fetch("/api/v1/access-requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tela: telaDeOrigem(telaPadrao, de) }),
      });
      const json = (await res.json().catch(() => null)) as {
        data?: { status?: string };
        error?: { message?: string };
      } | null;
      if (res.ok) {
        setEstado(json?.data?.status === "ja_pedido" ? "ja_pedido" : "enviado");
        return;
      }
      setErro(json?.error?.message ?? t("Não foi possível enviar o pedido agora."));
      setEstado("erro");
    } catch {
      setErro(t("Não foi possível enviar o pedido agora."));
      setEstado("erro");
    }
  }

  if (estado === "enviado" || estado === "ja_pedido") {
    return (
      <p role="status" data-rd-sistema="aviso" data-rd-motivo="pedido-de-acesso">
        {estado === "enviado" ? t("Pedido enviado") : t("Você já pediu nas últimas 24 h")}
      </p>
    );
  }

  return (
    <div data-rd-motivo="pedir-acesso">
      <button type="button" onClick={pedir} disabled={estado === "enviando"} aria-busy={estado === "enviando"}>
        {estado === "enviando" ? t("Enviando…") : t("Pedir acesso")}
      </button>
      {erro ? <p role="alert">{erro}</p> : null}
    </div>
  );
}

/** A tela vem do `?de=` (posto no redirecionamento); sem ele, do referrer; sem os dois, o padrão. */
export function telaDeOrigem(padrao: string, de?: string | null): string {
  const daUrl = caminhoDeOrigemValido(de);
  if (daUrl) return daUrl;
  try {
    if (document.referrer) {
      const url = new URL(document.referrer);
      if (url.origin === window.location.origin && url.pathname.startsWith("/app")) return url.pathname;
    }
  } catch {
    // referrer ilegível: usa o padrão
  }
  return padrao;
}
