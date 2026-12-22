"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { usePermission } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDosDialogos } from "@/lib/redesign/dialogos";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import type { BloqueioDoBotao } from "@/lib/billing/planos/estado-do-bloqueio";
import { randomId } from "@/lib/random-id";
import { CircleNotch, Plus } from "@/lib/ui/icons";
import {
  ACEITE_NAO_REGISTRADO,
  ACEITE_OBRIGATORIO,
  type AceiteRegistrado,
} from "@/lib/instalacao/aceite-do-risco-no-qr";
import { AceiteDoRisco, RiscoAceitoPor, useAceiteDoRisco } from "./AceiteDoRisco";
import { AvisoDeLimiteDeConexoes } from "./AvisoDeLimiteDeConexoes";
import { PareamentoPorSessao } from "./PareamentoPorSessao";

/**
 * Criar uma conexão de WhatsApp por QR Code pelo serviço de WhatsApp da INSTALAÇÃO (a terceira
 * forma de conexão, Hiperbold 18/11/2026). Só aparece no Criar quando a instalação tem o serviço
 * configurado (calculado no servidor, `app/app/connections/page.tsx`).
 *
 * O caminho é o que a tela antiga já fazia: `POST /api/v1/channel-sessions` (com
 * `Idempotency-Key`, para o clique repetido não abrir duas sessões) e, em seguida, o pareamento
 * (QR que se renova, código de pareamento, status até WORKING).
 *
 * O teto de conexões do plano vale aqui como nos outros tipos: o botão fica desabilitado com o
 * motivo, e quem barra de verdade é o banco (gatilho `trg_billing_trava_channel_sessions`), que a
 * rota devolve como 409. As rotas de sessão exigem administrador (e a verificação em duas etapas):
 * para quem não é, o botão não é oferecido.
 */

/** `padrao` chega já traduzido: o literal fica em cada chamada, onde a cerca de i18n o lê. */
function errMsg(err: unknown, padrao: string, t: (texto: string) => string): string {
  return err instanceof ApiError && err.message ? t(err.message) : padrao;
}

export function CanalPorSessaoClient({
  bloqueio,
  aoMudar,
  aoPreferirOficial,
}: {
  bloqueio?: BloqueioDoBotao;
  /** Uma conexão foi criada ou conectou: quem monta refaz a grade. */
  aoMudar: () => void;
  /** "Prefiro a API oficial", no aviso de risco. */
  aoPreferirOficial?: () => void;
}) {
  const t = useT();
  const rd = useMarcaDosDialogos();
  const podeConectar = usePermission("settings.write");
  const [criando, setCriando] = useState(false);
  const [sessao, setSessao] = useState<string | null>(null);
  const chave = useRef<string | null>(null);

  const { exigido, reler } = useAceiteDoRisco();
  const [aceite, setAceite] = useState<AceiteRegistrado | null>(null);
  const [aceiteFalhou, setAceiteFalhou] = useState(false);

  async function conectar(aceitou = false) {
    setCriando(true);
    setAceiteFalhou(false);
    try {
      const res = await apiClient.post<{ data: { id: string; aceite?: AceiteRegistrado | null } }>(
        "/api/v1/channel-sessions",
        aceitou ? { aceite_do_risco: true } : {},
        { idempotencyKey: (chave.current ??= randomId()), timeoutMs: 120_000 },
      );
      chave.current = null;
      setAceite(res.data.aceite ?? null);
      setSessao(res.data.id);
      aoMudar();
    } catch (err) {
      if (err instanceof ApiError && err.code === ACEITE_NAO_REGISTRADO) {
        setAceiteFalhou(true);
        return;
      }
      if (err instanceof ApiError && err.code === ACEITE_OBRIGATORIO) await reler();
      toast.error(errMsg(err, t("Não foi possível iniciar a conexão."), t));
      aoMudar();
    } finally {
      setCriando(false);
    }
  }

  if (sessao) {
    return (
      <div className="flex flex-col gap-3" data-testid="criar-por-sessao-pareando">
        <p className="text-sm text-muted-foreground">
          {t("Escolha QR Code ou código de pareamento e confirme no WhatsApp do celular.")}
        </p>
        <PareamentoPorSessao
          sessionId={sessao}
          onConnected={() => {
            toast.success(t("WhatsApp conectado!"));
            aoMudar();
          }}
          onForcePair={async (id) => {
            await apiClient.post(`/api/v1/channel-sessions/${id}/reconnect`, { force: true });
            aoMudar();
          }}
        />
        {aceite ? <RiscoAceitoPor aceite={aceite} /> : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="criar-por-sessao">
      <p className="text-sm text-muted-foreground" data-rd-dialogos={rd("nota")}>
        {t("Novos canais começam em modo de teste, sem respostas automáticas até você autorizar números ou liberar o público.")}
      </p>
      {podeConectar && exigido ? (
        <>
          <AceiteDoRisco
            texto={exigido.texto}
            ocupado={criando}
            desabilitado={Boolean(bloqueio?.desabilitado)}
            falhou={aceiteFalhou}
            aoContinuar={() => void conectar(true)}
            aoPreferirOficial={aoPreferirOficial}
          />
          {bloqueio?.desabilitado ? <AvisoDeLimiteDeConexoes motivo={bloqueio.motivo} /> : null}
        </>
      ) : podeConectar ? (
        <div data-rd-dialogos={rd("acoes")}>
          <Button
            onClick={() => void conectar()}
            disabled={criando || Boolean(bloqueio?.desabilitado)}
            title={bloqueio?.desabilitado ? (bloqueio.motivo ?? undefined) : undefined}
            data-testid="criar-por-sessao-conectar"
          >
            {criando ? <CircleNotch size={14} className="animate-spin" aria-hidden /> : <Plus size={14} aria-hidden />}
            {t("Conectar novo WhatsApp")}
          </Button>
          {bloqueio?.desabilitado ? <AvisoDeLimiteDeConexoes motivo={bloqueio.motivo} /> : null}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="criar-por-sessao-so-admin">
          {t("Só o administrador da conta conecta um número por este caminho.")}
        </p>
      )}
    </div>
  );
}
