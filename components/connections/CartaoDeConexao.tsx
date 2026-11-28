"use client";
import { useEffect, useRef, type ComponentType } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { CartaoDaConexao, StatusDaConexao, TipoDaConexao } from "@/hooks/channels/useConexoes";
import { useT } from "@/hooks/i18n/useT";
import { ROTULO_DO_QR_POR_INSTANCIA, ROTULO_DO_QR_POR_SESSAO } from "@/lib/channels/rotulo-do-qr-por-sessao";
import { InstagramLogo, MessengerLogo, Plug, QrCode, WhatsappLogo } from "@/lib/ui/icons";
import { useMarcaDasConexoes } from "@/lib/redesign/conexoes";
import { useRedesign } from "@/lib/redesign/contexto";
import { EtiquetaDaConexao } from "./EtiquetaDaConexao";
import { cn } from "@/lib/utils";

/**
 * Um cartão por conexão, na grade da tela de Conexões (decisão do dono do produto, 17/11/2026).
 *
 * O cartão diz o que quem opera reconhece: se está funcionando, que tipo de canal é, o nome que
 * a equipe deu e o número (ou @). O resto (credencial, webhook, modelos) mora no Gerenciar.
 */

// Rótulos em tabela de topo: a cerca de i18n resolve t(TABELA[chave]) e cobra o espanhol de cada valor.
export const TITULO_DO_TIPO: Record<TipoDaConexao, string> = {
  whatsapp_oficial: "WhatsApp API Oficial",
  whatsapp_qr: ROTULO_DO_QR_POR_INSTANCIA,
  instagram: "Instagram",
  messenger: "Messenger",
  outros: "Outra conexão",
};

const TITULO_DA_OFICIAL_POR_PARCEIRO = "WhatsApp oficial (parceiro)";

export const ICONE_DO_TIPO: Record<TipoDaConexao, ComponentType<{ size?: number; className?: string; "aria-hidden"?: boolean }>> = {
  whatsapp_oficial: WhatsappLogo,
  whatsapp_qr: QrCode,
  instagram: InstagramLogo,
  messenger: MessengerLogo,
  outros: Plug,
};

const ROTULO_DO_STATUS: Record<StatusDaConexao, string> = {
  conectado: "Conectado",
  desconectado: "Desconectado",
  precisa_atencao: "Precisa de atenção",
};

const COR_DO_STATUS: Record<StatusDaConexao, string> = {
  conectado: "bg-success",
  desconectado: "bg-error",
  precisa_atencao: "bg-warning",
};

/**
 * O título do tipo, já com o "(parceiro)" da oficial por intermediário e o nome do serviço na conexão
 * por QR que se pareia pela sessão (a terceira forma de conexão). Sem tradução: quem chama traduz.
 */
export function tituloDaConexao(conexao: Pick<CartaoDaConexao, "tipo" | "via"> & { pareamento?: CartaoDaConexao["pareamento"] }): string {
  if (conexao.tipo === "whatsapp_oficial" && conexao.via === "parceiro") return TITULO_DA_OFICIAL_POR_PARCEIRO;
  if (conexao.tipo === "whatsapp_qr" && conexao.pareamento === "sessao") return ROTULO_DO_QR_POR_SESSAO;
  return TITULO_DO_TIPO[conexao.tipo];
}

/**
 * A frase do cartão que pede reconexão (v49). Só diz o que o estado já prova: o QR por sessão
 * que parou, o QR que aguarda leitura, qualquer outra que parou. Sem frase para "precisa de
 * atenção" que não seja o QR (não há dado de qual é a causa).
 */
const AVISO_DA_CONEXAO = {
  parou: "Parou de receber mensagens. Reconecte para voltar.",
  parou_por_sessao: "Reconecte para continuar recebendo mensagens.",
  aguardando_qr: "Aguardando a leitura do QR Code no celular.",
} as const;

export function avisoDaConexao(c: Pick<CartaoDaConexao, "status" | "status_bruto" | "tipo" | "pareamento">): keyof typeof AVISO_DA_CONEXAO | null {
  if (c.status === "desconectado") {
    return c.tipo === "whatsapp_qr" && c.pareamento === "sessao" ? "parou_por_sessao" : "parou";
  }
  if (c.status === "precisa_atencao" && c.tipo === "whatsapp_qr" && c.status_bruto === "SCAN_QR_CODE") {
    return "aguardando_qr";
  }
  return null;
}

export function StatusDaConexaoBadge({ status }: { status: StatusDaConexao }) {
  const t = useT();
  const rd = useMarcaDasConexoes();
  return (
    <span className="inline-flex items-center gap-2 text-xs font-medium" data-testid="status-da-conexao" data-status={status} data-rd-conexoes={rd("status")}>
      <span aria-hidden className={cn("inline-block h-2 w-2 shrink-0 rounded-full", COR_DO_STATUS[status])} />
      {t(ROTULO_DO_STATUS[status])}
    </span>
  );
}

export function CartaoDeConexao({
  conexao,
  aoGerenciar,
  destacado = false,
}: {
  conexao: CartaoDaConexao;
  aoGerenciar: () => void;
  /** Acabou de ser conectado (volta do OAuth): o cartão rola à vista e ganha um contorno. */
  destacado?: boolean;
}) {
  const t = useT();
  const rd = useMarcaDasConexoes();
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (destacado) ref.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [destacado]);
  const ligado = useRedesign();
  // v49: conexão que parou ou pede atenção oferece "Reconectar" (a mesma ação do Gerenciar, que
  // abre a ficha na conexão) e diz o que houve. Só a apresentação muda.
  const pedeReconexao = conexao.status !== "conectado";
  const avisoDoCartao = ligado ? avisoDaConexao(conexao) : null;
  const Icone = ICONE_DO_TIPO[conexao.tipo];
  const titulo = t(tituloDaConexao(conexao));
  const nome = conexao.nome ?? conexao.numero_ou_handle ?? t("Conexão sem nome");
  return (
    <Card
      ref={ref}
      className={cn(
        "flex flex-col gap-5 rounded-xl p-5 shadow-none transition-colors hover:border-border-strong",
        destacado && "ring-2 ring-primary",
      )}
      data-testid={`cartao-conexao-${conexao.id}`}
      data-destacado={destacado ? "true" : undefined}
      data-rd-conexoes={rd("cartao")}
    >
      <div className="flex items-start justify-between gap-3" data-rd-conexoes={rd("cartao-topo")}>
        <StatusDaConexaoBadge status={conexao.status} />
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground" data-rd-conexoes={rd("icone")}>
          <Icone size={22} aria-hidden />
        </span>
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-xs font-medium text-muted-foreground" data-testid="tipo-da-conexao" data-rd-conexoes={rd("tipo")}>
          {titulo}
        </p>
        <p className="truncate text-base font-semibold" title={nome} data-testid="nome-da-conexao" data-rd-conexoes={rd("nome")}>
          {nome}
        </p>
        {/* Sem nome, o número já é o título: a linha fica vazia (com altura, para os cartões alinharem). */}
        <p className="min-h-5 truncate text-sm text-muted-foreground" data-testid="numero-da-conexao" data-rd-conexoes={rd("numero")}>
          {conexao.numero_ou_handle === nome ? null : (conexao.numero_ou_handle ?? t("sem número informado"))}
        </p>
        {/* v49: a etiqueta colorida da conexão (o nome, na cor escolhida). Só com a chave ligada. */}
        {ligado && conexao.nome ? (
          <span className="flex" data-rd-conexoes={rd("etiqueta")}>
            <EtiquetaDaConexao texto={conexao.nome} cor={conexao.cor} title={conexao.nome} />
          </span>
        ) : null}
      </div>

      {avisoDoCartao ? (
        <p className="text-sm text-muted-foreground" data-rd-conexoes={rd("aviso")}>
          {t(AVISO_DA_CONEXAO[avisoDoCartao])}
        </p>
      ) : null}

      <div className="mt-auto border-t pt-4" data-rd-conexoes={rd("rodape")}>
        <Button
          type="button"
          variant={ligado && pedeReconexao ? "default" : "outline"}
          className="w-full"
          onClick={aoGerenciar}
          aria-label={`${ligado && pedeReconexao ? t("Reconectar") : t("Gerenciar")} ${nome}`}
          data-testid={`gerenciar-${conexao.id}`}
          data-rd-conexoes={rd(pedeReconexao ? "reconectar" : "gerenciar")}
        >
          {ligado && pedeReconexao ? t("Reconectar") : t("Gerenciar")}
        </Button>
      </div>
    </Card>
  );
}
