"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import { ensureNotifyServiceWorker } from "@/lib/notifications/service_worker";
import { estadoDoApp, type AmbienteDoAparelho } from "@/lib/pwa/estado-da-instalacao";
import { pedirInstalacao, usePedidoDeInstalacao } from "@/lib/pwa/pedido-de-instalacao";
import { useRedesign } from "@/lib/redesign/contexto";
import { Bell } from "@/lib/ui/icons";

import { AparelhosConectados } from "./_aparelhos";

type Aparelho = Omit<AmbienteDoAparelho, "temPedido">;

interface NavegadorComExtras {
  readonly standalone?: boolean;
  readonly userAgentData?: { readonly mobile?: boolean };
}

/** Lido depois de montar: o servidor não conhece aparelho, navegador nem endereço. */
async function lerAparelho(): Promise<Aparelho> {
  const seguro = window.isSecureContext;
  // Registrar é também a prova: https com certificado não reconhecido recusa.
  const registro = seguro ? await ensureNotifyServiceWorker() : null;
  const extras = navigator as Navigator & NavegadorComExtras;
  return {
    seguro,
    swOk: registro !== null,
    standalone: window.matchMedia("(display-mode: standalone)").matches || extras.standalone === true,
    ua: navigator.userAgent,
    plataforma: navigator.platform,
    toques: navigator.maxTouchPoints,
    celularPelaDica: extras.userAgentData?.mobile === true,
    dedo: window.matchMedia("(pointer: coarse)").matches,
  };
}

function Caixa({ estado, children }: { estado: string; children: ReactNode }) {
  return (
    <Card data-testid={`app-${estado}`} className="flex flex-col gap-3 p-4 text-sm">
      {children}
    </Card>
  );
}

type Plataforma = "iphone" | "android";

/**
 * O QR do endereço em que a pessoa está, gerado aqui mesmo (sem rede): o servidor
 * não conhece o endereço público. Falha de geração deixa só o texto do endereço.
 */
function useQrDoEndereco(endereco: string): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    void import("qrcode")
      .then((m) => m.default.toString(endereco, { type: "svg", margin: 0 }))
      .then((svg) => {
        if (vivo) setSrc(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`);
      })
      .catch(() => {
        if (vivo) setSrc(null);
      });
    return () => {
      vivo = false;
    };
  }, [endereco]);
  return src;
}

/**
 * "App no celular" do protótipo v49 para quem abre a tela no computador: QR + abas
 * iPhone/Android + passos, e o cartão de avisos. Só com a chave ligada.
 *
 * "Enviar aviso de teste" e "Aparelhos conectados" ficam em `_aparelhos.tsx`. Falta o
 * interruptor de avisos aqui (o aviso é ligado em Notificações).
 */
function InstalarNoCelularRd() {
  const t = useT();
  const [plataforma, setPlataforma] = useState<Plataforma>("iphone");
  const endereco = window.location.origin;
  const qr = useQrDoEndereco(endereco);
  const passos =
    plataforma === "iphone"
      ? [
          t("Abra este endereço no Safari do iPhone (ou aponte a câmera para o QR code)."),
          t("Toque em Compartilhar, na barra do Safari."),
          t("Escolha Adicionar à Tela de Início."),
          t("Abra pelo ícone novo, entre de novo com seu e-mail e senha e ligue os avisos em Notificações."),
        ]
      : [
          t("Abra este endereço no Chrome do celular (ou aponte a câmera para o QR code)."),
          t("No menu do navegador (⋮), toque em Instalar app ou Adicionar à tela inicial."),
          t("Depois, abra pelo ícone novo e ligue os avisos em Notificações."),
        ];
  const dica =
    plataforma === "iphone"
      ? t("No iPhone, os avisos só funcionam no app aberto pela tela de início, com iOS 16.4 ou mais novo.")
      : t(
          "Não achou a opção? Se o link foi aberto por outro aplicativo (como o WhatsApp), toque no menu (⋮), escolha Abrir no Chrome e repita.",
        );
  return (
    <div data-testid="app-outro" data-rd-ajustes="grade-cfg">
      <section data-rd-ajustes="cartao-cfg" aria-labelledby="app-instalar">
        <div>
          <h2 id="app-instalar">{t("Instalar no celular")}</h2>
          <p>{t("Leva menos de um minuto e não precisa de loja de aplicativos.")}</p>
        </div>
        <div data-rd-ajustes="linha-pedido">
          <div data-rd-ajustes="icone-q" role="img" aria-label={t("QR code para instalar o app")}>
            {qr ? <img src={qr} alt="" width={132} height={132} /> : null}
          </div>
          <div>
            <strong>{t("Aponte a câmera do celular para instalar")}</strong>
            <p>{t("Ou abra este endereço no navegador do celular e siga os passos abaixo.")}</p>
            <p>
              <code>{endereco}</code>
            </p>
          </div>
        </div>
        <div role="tablist" aria-label={t("Tipo de celular")} data-rd-ajustes="pilula">
          {(["iphone", "android"] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={plataforma === p}
              onClick={() => setPlataforma(p)}
            >
              {p === "iphone" ? "iPhone" : "Android"}
            </button>
          ))}
        </div>
        <ol data-rd-ajustes="passos-cfg">
          {passos.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ol>
        <p data-rd-ajustes="aviso-info">{dica}</p>
      </section>
      <section data-rd-ajustes="cartao-cfg" aria-labelledby="app-avisos">
        <div>
          <h2 id="app-avisos">{t("Avisos no celular")}</h2>
          <p>
            {t("Receba um aviso quando chegar mensagem nova ou uma tarefa vencer, mesmo com o app fechado.")}
          </p>
        </div>
        <div data-rd-ajustes="acoes-cfg">
          <Link
            href="/app/settings/notifications"
            className="inline-flex min-h-11 items-center gap-2 font-medium text-accent underline-offset-4 hover:underline"
          >
            <Bell size={16} aria-hidden />
            {t("Ligar os avisos em Notificações")}
          </Link>
        </div>
      </section>
      <AparelhosConectados />
    </div>
  );
}

export function AplicativoNoCelular() {
  const t = useT();
  const ligado = useRedesign();
  const temPedido = usePedidoDeInstalacao();
  const [aparelho, setAparelho] = useState<Aparelho | null>(null);

  useEffect(() => {
    let vivo = true;
    void lerAparelho().then((lido) => {
      if (vivo) setAparelho(lido);
    });
    return () => {
      vivo = false;
    };
  }, []);

  if (!aparelho) return null;
  const estado = estadoDoApp({ ...aparelho, temPedido });
  const avisos = (
    <Link
      href="/app/settings/notifications"
      className="inline-flex min-h-11 items-center font-medium text-accent underline-offset-4 hover:underline"
    >
      {t("Ligar os avisos em Notificações")}
    </Link>
  );

  switch (estado) {
    case "sem-https":
      return (
        <Caixa estado={estado}>
          <p className="font-medium">{t("Esta instalação não tem app no celular.")}</p>
          <p className="text-muted-foreground">
            {t(
              "O endereço não usa conexão segura (https), e sem ela nenhum navegador instala o app nem entrega aviso com o app fechado. Quem administra o servidor pode ligar um domínio com https.",
            )}
          </p>
        </Caixa>
      );
    case "sem-sw":
      return (
        <Caixa estado={estado}>
          <p className="font-medium">{t("Este navegador não conseguiu preparar o app neste endereço.")}</p>
          <p className="text-muted-foreground">
            {t("Se o sistema acabou de ser atualizado, espere um pouco e recarregue a página.")}
          </p>
          <p className="text-muted-foreground">
            {t(
              "Isso acontece no modo privado e quando o certificado de segurança do endereço não é reconhecido. Abra o endereço no Chrome ou no Safari, fora do modo privado; se continuar, quem administra o servidor precisa de um certificado válido.",
            )}
          </p>
        </Caixa>
      );
    case "instalado":
      return (
        <Caixa estado={estado}>
          <p className="font-medium">{t("Você já está usando o app.")}</p>
          {avisos}
        </Caixa>
      );
    case "iphone-embutido":
    case "android-embutido":
      return (
        <Caixa estado={estado}>
          <p className="font-medium">
            {t("Este navegador, aberto de dentro de outro aplicativo, não instala o app.")}
          </p>
          <p className="text-muted-foreground">
            {estado === "iphone-embutido"
              ? t("Toque no menu (⋯) e escolha Abrir no Safari. Depois, volte a esta tela.")
              : t("Toque no menu (⋮) e escolha Abrir no Chrome. Depois, volte a esta tela.")}
          </p>
        </Caixa>
      );
    case "iphone":
    case "iphone-outro-navegador":
      return (
        <Caixa estado={estado}>
          <ol className="list-decimal space-y-2 pl-5">
            <li>
              {estado === "iphone"
                ? t("Toque em Compartilhar, na barra do Safari.")
                : t("Toque em Compartilhar, no menu ou na barra de endereço do navegador.")}
            </li>
            <li>{t("Escolha Adicionar à Tela de Início.")}</li>
            <li>{t("Abra pelo ícone novo, entre de novo com seu e-mail e senha e ligue os avisos em Notificações.")}</li>
          </ol>
          <p className="text-muted-foreground">
            {t("No iPhone, os avisos só funcionam no app aberto pela tela de início, com iOS 16.4 ou mais novo.")}
          </p>
          {estado === "iphone" && (
            <p className="text-muted-foreground">
              {t(
                "Não achou a opção? Se o link foi aberto por outro aplicativo (como o WhatsApp), toque em Abrir no Safari e repita.",
              )}
            </p>
          )}
        </Caixa>
      );
    case "android-botao":
      return (
        <Caixa estado={estado}>
          <p>{t("Instale o app para abrir pelo ícone e receber os avisos.")}</p>
          <Button size="lg" className="self-start" onClick={() => void pedirInstalacao()}>
            {t("Instalar app")}
          </Button>
          {avisos}
        </Caixa>
      );
    case "android-menu":
      return (
        <Caixa estado={estado}>
          <p>{t("No menu do navegador (⋮), toque em Instalar app ou Adicionar à tela inicial.")}</p>
          <p className="text-muted-foreground">
            {t("Depois, abra pelo ícone novo e ligue os avisos em Notificações.")}
          </p>
          <p className="text-muted-foreground">
            {t(
              "Não achou a opção? Se o link foi aberto por outro aplicativo (como o WhatsApp), toque no menu (⋮), escolha Abrir no Chrome e repita.",
            )}
          </p>
        </Caixa>
      );
    case "outro":
      if (ligado) return <InstalarNoCelularRd />;
      return (
        <Caixa estado={estado}>
          <p>
            {t(
              "Abra este endereço no celular. No computador, Chrome e Edge instalam pelo ícone na barra de endereço.",
            )}
          </p>
        </Caixa>
      );
  }
}
