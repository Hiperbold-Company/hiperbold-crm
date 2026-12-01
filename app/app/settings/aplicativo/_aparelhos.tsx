"use client";

import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { rotuloDoAparelho } from "@/lib/notifications/rotulo-do-aparelho";

type Aparelho = {
  id: string;
  endpoint: string;
  user_agent: string | null;
  connected_at: string;
  last_used_at: string;
};

type Aviso = { tom: "ok" | "erro"; texto: string };

/** Aparelho do próprio navegador, para marcar "este aparelho" (null = não inscrito aqui). */
async function endpointDesteNavegador(): Promise<string | null> {
  try {
    if (!("serviceWorker" in navigator)) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    return sub?.endpoint ?? null;
  } catch {
    return null;
  }
}

function quando(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
}

/**
 * "Enviar aviso de teste" e "Aparelhos conectados" do App no celular (v49).
 * Tudo é da própria pessoa: a lista e o teste só alcançam as inscrições dela.
 */
export function AparelhosConectados() {
  const t = useT();
  const [aparelhos, setAparelhos] = useState<Aparelho[] | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [deste, setDeste] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<Aviso | null>(null);

  const carregar = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/notifications/push/devices", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const json = (await res.json()) as { data?: { aparelhos?: Aparelho[] } };
      setAparelhos(json.data?.aparelhos ?? []);
      setFalhou(false);
    } catch {
      setFalhou(true);
    }
  }, []);

  useEffect(() => {
    void carregar();
    void endpointDesteNavegador().then(setDeste);
  }, [carregar]);

  async function enviarTeste() {
    setEnviando(true);
    setAviso(null);
    try {
      const res = await fetch("/api/v1/notifications/push/test", { method: "POST" });
      const json = (await res.json().catch(() => null)) as {
        data?: { sent?: number };
        error?: { message?: string };
      } | null;
      if (!res.ok) {
        setAviso({ tom: "erro", texto: json?.error?.message ?? t("Não foi possível enviar o aviso de teste.") });
      } else if ((json?.data?.sent ?? 0) > 0) {
        setAviso({ tom: "ok", texto: t("Aviso de teste enviado. Ele deve chegar em instantes.") });
      } else {
        setAviso({
          tom: "erro",
          texto: t("Nenhum aparelho seu está com os avisos ligados. Ligue os avisos em Notificações e tente de novo."),
        });
      }
    } catch {
      setAviso({ tom: "erro", texto: t("Não foi possível enviar o aviso de teste.") });
    } finally {
      setEnviando(false);
      void carregar();
    }
  }

  async function desconectar(a: Aparelho) {
    setAviso(null);
    try {
      const res = await fetch("/api/v1/notifications/push", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: a.endpoint }),
      });
      if (!res.ok) throw new Error(String(res.status));
      if (a.endpoint === deste) {
        // Este navegador também para de receber: sem isto o aparelho ficaria inscrito no serviço de push.
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = await reg?.pushManager.getSubscription();
        await sub?.unsubscribe().catch(() => false);
        setDeste(null);
      }
      setAviso({ tom: "ok", texto: t("Aparelho desconectado.") });
    } catch {
      setAviso({ tom: "erro", texto: t("Não foi possível desconectar o aparelho.") });
    }
    void carregar();
  }

  return (
    <section data-rd-ajustes="cartao-cfg" aria-labelledby="app-aparelhos" data-testid="app-aparelhos">
      <div>
        <h2 id="app-aparelhos">{t("Aparelhos conectados")}</h2>
        <p>{t("Os aparelhos seus que recebem avisos mesmo com o app fechado.")}</p>
      </div>
      <div data-rd-ajustes="acoes-cfg">
        <Button type="button" onClick={() => void enviarTeste()} disabled={enviando}>
          {t("Enviar aviso de teste")}
        </Button>
      </div>
      {aviso ? (
        <p role={aviso.tom === "erro" ? "alert" : "status"} data-rd-ajustes="aviso-info">
          {aviso.texto}
        </p>
      ) : null}
      {falhou ? (
        <p data-rd-ajustes="aviso-info">{t("Não foi possível carregar os aparelhos agora.")}</p>
      ) : aparelhos === null ? null : aparelhos.length === 0 ? (
        <p data-rd-ajustes="aviso-info">{t("Nenhum aparelho conectado ainda.")}</p>
      ) : (
        <ul>
          {aparelhos.map((a) => {
            const { navegador, sistema } = rotuloDoAparelho(a.user_agent);
            const nome =
              navegador && sistema
                ? t("{navegador} no {sistema}").replace("{navegador}", navegador).replace("{sistema}", sistema)
                : (navegador ?? sistema ?? t("Aparelho sem nome"));
            const usadoDepois = new Date(a.last_used_at).getTime() - new Date(a.connected_at).getTime() > 60_000;
            return (
              <li key={a.id} data-rd-ajustes="linha-pedido">
                <div>
                  <strong>
                    {nome}
                    {a.endpoint === deste ? ` (${t("este aparelho")})` : ""}
                  </strong>
                  <p>
                    {t("Conectado em")} {quando(a.connected_at)}
                    {usadoDepois ? ` · ${t("Último uso")} ${quando(a.last_used_at)}` : ""}
                  </p>
                </div>
                <Button type="button" variant="outline" onClick={() => void desconectar(a)}>
                  {t("Desconectar")}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
