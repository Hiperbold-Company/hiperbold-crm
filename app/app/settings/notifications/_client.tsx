"use client";

import { useT } from "@/hooks/i18n/useT";
import { useMarcaDasConfiguracoes } from "@/lib/redesign/configuracoes";

import { useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useNotificationPermission } from "@/hooks/notifications/useNotificationPermission";
import {
  ehMotivoDoAparelho,
  encerrarPushDesteAparelho,
  pushNaoEntrega,
  syncPushSubscription,
  type ResultadoDaInscricao,
} from "@/lib/notifications/push_client";
import {
  NOTIFY_UI_CATEGORIES,
  alinharPushAoServidor,
  assinarPrefs,
  getAparelhoSnapshot,
  getAparelhoSnapshotDoServidor,
  getPrefsSnapshot,
  getPrefsSnapshotDoServidor,
  gravarAparelho,
  gravarCanal,
  type NotifyCategory,
} from "@/lib/notifications/prefs";
import type { PushPorCategoria } from "@/lib/notifications/push-por-categoria";
import { updatePushCategoryPrefs } from "@/app/actions/settings/updatePushCategoryPrefs";

const LABELS: Record<NotifyCategory, string> = {
  message: "Nova mensagem",
  lead_assigned: "Lead atribuído a você",
  lead_won: "Lead ganho",
  lead_lost: "Lead perdido",
  mention: "Você foi mencionado",
  call_inbound: "Ligação recebida",
  task_due: "Tarefa vencendo",
};

/**
 * `pushInicial` é a preferência de Push por categoria gravada no SERVIDOR para
 * a pessoa (`push_por_categoria`), lida por `page.tsx`. Vem como prop, e não de
 * uma busca na montagem: o mesmo valor nos dois lados da hidratação, e a
 * primeira pintura já mostra o que o envio vai respeitar.
 */
export function NotificationPrefsClient({ pushInicial }: { pushInicial: PushPorCategoria }) {
  const t = useT();
  const rd = useMarcaDasConfiguracoes();
  const { permission, request } = useNotificationPermission();
  const prefs = useSyncExternalStore(assinarPrefs, getPrefsSnapshot, getPrefsSnapshotDoServidor);
  const aparelho = useSyncExternalStore(assinarPrefs, getAparelhoSnapshot, getAparelhoSnapshotDoServidor);
  const [pushPorCategoria, setPushPorCategoria] = useState<PushPorCategoria>(pushInicial);
  const [erroAoSalvar, setErroAoSalvar] = useState(false);
  const denied = permission === "denied";
  const unsupported = permission === "unsupported";
  // A inscrição que não pegou (issues #3116 e #3164). `null` = nada a dizer.
  const [recusaDoPush, setRecusaDoPush] = useState<ResultadoDaInscricao | null>(null);
  // Sem aparelho ligado (ou sem permissão possível), nenhuma categoria chega.
  const pushTravado = denied || unsupported || !aparelho;

  // A bandeja com a aba aberta (`deliver.ts`) lê o `localStorage`: alinhar a
  // coluna Push local ao servidor faz ela obedecer ao que a tela mostra.
  useEffect(() => {
    alinharPushAoServidor(pushInicial);
  }, [pushInicial]);

  /**
   * A FRASE, POR CAUSA (issue #3164).
   *
   * O `ignorado` cobria caminhos que NÃO se parecem, e um texto só para todos
   * mentiria em pelo menos um: "o servidor recusou" para quem está sem internet,
   * "alguma coisa falhou" para quem precisa saber se o problema é do navegador,
   * do aparelho ou da instalação. Cada causa tem a sua frase — a pessoa só
   * consegue resolver sabendo qual é.
   *
   * `sem_vapid` devolve `null` de propósito (#3157): a página já mostra, acima
   * desta tabela, o cartão "Nesta instalação, os avisos só aparecem com o site
   * aberto", com o porquê e como conseguir as chaves. Uma segunda frase aqui
   * repetiria aquela.
   */
  function textoDaInscricao(r: ResultadoDaInscricao): string | null {
    if (r.situacao === "sem_rede")
      return t(
        "Não consegui falar com o servidor, então não sei se este aparelho ficou inscrito: confira a internet e ligue o Push de novo.",
      );
    if (r.situacao === "indisponivel")
      return t(
        "O servidor não conseguiu gravar a inscrição deste aparelho agora, então os avisos podem não chegar: tente de novo em instantes.",
      );
    if (r.situacao === "recusado")
      return t(
        "O servidor recusou a inscrição deste aparelho, então os avisos não vão chegar: o interruptor de Push voltou a ficar desligado.",
      );
    if (r.situacao !== "ignorado" || !ehMotivoDoAparelho(r.motivo)) return null;
    switch (r.motivo) {
      case "sem_service_worker":
        return t(
          "Este navegador não registrou o service worker dos avisos: com o site fechado, este aparelho não recebe aviso.",
        );
      case "sem_vapid":
        return null;
      case "inscricao_incompleta":
        return t(
          "O navegador não devolveu os dados completos da inscrição de Push deste aparelho, então os avisos não vão chegar: o interruptor voltou a ficar desligado.",
        );
      case "navegador_recusou":
        return t(
          "O navegador recusou criar a inscrição de Push deste aparelho, então os avisos não vão chegar: o interruptor voltou a ficar desligado.",
        );
    }
  }

  /** O interruptor do aparelho: inscreve ou desinscreve ESTE navegador. */
  async function onAparelho(on: boolean) {
    if (!on) {
      setRecusaDoPush(null);
      gravarAparelho(false);
      await encerrarPushDesteAparelho();
      return;
    }
    if (permission !== "granted") {
      const next = await request();
      if (next !== "granted") return;
    }
    gravarAparelho(true);
    await inscrever();
  }

  /**
   * `refazer` é a saída da recusa por serviço de push: a inscrição antiga,
   * reaproveitada, seria recusada para sempre.
   */
  async function inscrever(opcoes?: { refazer: boolean }) {
    const resultado = await syncPushSubscription(opcoes);
    // ⚠️ DIZER e DESLIGAR são decisões separadas (#3157). Quem decide se o
    // interruptor volta a desligar é `pushNaoEntrega`, pela CAUSA: o servidor
    // ou o navegador recusou a inscrição → desliga. Falta de VAPID ou de
    // service worker → a frase diz o que não vai chegar, e o interruptor
    // fica ligado, porque o aviso com a aba aberta não depende deles
    // (ver `MOTIVOS_QUE_DESLIGAM` em `push_client.ts`).
    if (pushNaoEntrega(resultado)) gravarAparelho(false);
    setRecusaDoPush(resultado && textoDaInscricao(resultado) ? resultado : null);
  }

  function onInApp(category: NotifyCategory, on: boolean) {
    gravarCanal(category, "in_app", on);
  }

  /**
   * A coluna Push: grava no `localStorage` (a bandeja com a aba aberta) E no
   * servidor (o push com o site fechado). Recusada pelo servidor, as duas
   * voltam ao que estava — interruptor que parece ligado e não está é mentira.
   */
  async function onPush(category: NotifyCategory, on: boolean) {
    if (on && permission !== "granted") {
      const next = await request();
      if (next !== "granted") return;
    }
    const anterior = pushPorCategoria;
    const proxima = { ...anterior, [category]: on };
    setPushPorCategoria(proxima);
    setErroAoSalvar(false);
    gravarCanal(category, "push", on);
    const r = await updatePushCategoryPrefs(proxima);
    if (!r.ok) {
      setPushPorCategoria(anterior);
      gravarCanal(category, "push", anterior[category]);
      setErroAoSalvar(true);
    }
  }

  return (
    <Card data-rd-configuracoes={rd("cartao")} className="p-0">
      <div className="flex items-start justify-between gap-4 border-b px-4 py-3 text-sm">
        <div>
          <p className="font-medium">{t("Receber avisos neste navegador")}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "Liga os avisos deste navegador, com o site aberto ou fechado. A coluna Push abaixo escolhe quais avisos chegam.",
            )}
          </p>
          {denied ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "O navegador bloqueou as notificações. Libere-as nas configurações do site e recarregue.",
              )}
            </p>
          ) : null}
          {recusaDoPush !== null ? (
            <div
              className={`mt-1 text-xs ${pushNaoEntrega(recusaDoPush) ? "text-destructive" : "text-muted-foreground"}`}
              data-testid="push-recusado"
              data-motivo={
                recusaDoPush.situacao === "ignorado" ? recusaDoPush.motivo : recusaDoPush.situacao
              }
              role={pushNaoEntrega(recusaDoPush) ? "alert" : "status"}
            >
              <p>{textoDaInscricao(recusaDoPush)}</p>
              {(recusaDoPush.situacao === "recusado" || recusaDoPush.situacao === "indisponivel") &&
              recusaDoPush.motivo ? (
                <p className="mt-0.5">{recusaDoPush.motivo}</p>
              ) : null}
              {recusaDoPush.situacao === "recusado" &&
              recusaDoPush.codigo === "push_service_unsupported" ? (
                <Button
                  variant="link"
                  size="sm"
                  className="mt-1"
                  onClick={() => {
                    gravarAparelho(true);
                    void inscrever({ refazer: true });
                  }}
                >
                  {t("Refazer a inscrição deste aparelho")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        <Switch
          checked={aparelho}
          disabled={denied || unsupported}
          onCheckedChange={(on) => void onAparelho(on)}
          aria-label={t("Receber avisos neste navegador")}
          data-testid={aparelho ? "alerts-toggle" : "alerts-enable"}
        />
      </div>
      <table className="w-full text-sm">
        <thead className="border-b">
          <tr>
            <th className="px-4 py-3 text-left font-medium">{t("Categoria")}</th>
            <th className="px-4 py-3 text-center font-medium">Email</th>
            <th className="px-4 py-3 text-center font-medium">In-app</th>
            <th className="px-4 py-3 text-center font-medium">Push</th>
          </tr>
        </thead>
        <tbody>
          {NOTIFY_UI_CATEGORIES.map((cat) => (
            <tr key={cat} className="border-b last:border-0">
              <td className="px-4 py-3">{t(LABELS[cat])}</td>
              <td className="px-4 py-3 text-center">
                <Switch checked={false} disabled aria-label={`${t(LABELS[cat])} via email`} />
              </td>
              <td className="px-4 py-3 text-center">
                <Switch
                  checked={prefs[cat].in_app}
                  onCheckedChange={(on) => onInApp(cat, on)}
                  aria-label={`${t(LABELS[cat])} via in_app`}
                />
              </td>
              <td className="px-4 py-3 text-center">
                <Switch
                  checked={aparelho && pushPorCategoria[cat]}
                  disabled={pushTravado}
                  onCheckedChange={(on) => void onPush(cat, on)}
                  aria-label={`${t(LABELS[cat])} via push`}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {erroAoSalvar ? (
        <p className="border-t px-4 py-3 text-sm text-destructive" data-testid="push-categoria-erro" role="alert">
          {t("Não foi possível salvar. Tente de novo.")}
        </p>
      ) : null}
    </Card>
  );
}
