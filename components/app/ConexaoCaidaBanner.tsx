/**
 * A conexão caiu — e você vê isso na tela em que já está.
 *
 * ─── Por que uma faixa, se o aviso já vai para a Central ───────────────────
 *
 * Porque a Central é uma tela que se ABRE, e ninguém a abre por acaso. A falha
 * que originou este componente não foi a falta do aviso — foi a falta de alguém
 * para lê-lo: a sessão caiu, o estado foi gravado, e a descoberta aconteceu
 * horas depois, quando o dono estranhou o silêncio e foi olhar por conta própria.
 * Um aviso guardado onde ninguém passa repete exatamente esse defeito.
 *
 * Esta faixa aparece em TODA tela de /app — inclusive no inbox, onde a pessoa
 * está justamente quando as mensagens deveriam estar chegando. É o lugar onde a
 * ausência delas é sentida.
 *
 * ─── Por que não é e-mail ──────────────────────────────────────────────────
 *
 * Seria melhor: chega mesmo com o navegador fechado. Mas `RESEND_API_KEY` é
 * opcional e está VAZIA numa instalação real — e um aviso que depende de env
 * opcional é um aviso que não existe justamente em quem instalou sozinho e não
 * configurou nada. A faixa funciona em toda instalação, sem configurar nada.
 * O e-mail é um acréscimo possível depois; a faixa é o que não pode faltar.
 *
 * ─── O X fecha ESTA queda, não o aviso ─────────────────────────────────────
 *
 * Fechada, a faixa some só nesta aba e só para as conexões que estavam caídas. Volta se cair outra, se a
 * mesma voltar e cair de novo, ou ao abrir o CRM de novo.
 */
"use client";
// Client de propósito, e a razão não é interatividade: a faixa é renderizada
// pelo layout de /app, que é servidor, mas fica DENTRO do `IdiomaProvider`. Um
// componente de servidor não enxerga contexto de client, então ou ele recebia o
// idioma por prop — mudando a assinatura e todo chamador — ou passa a ser
// client e o lê de onde já está. Ele não faz nada de servidor: é Link e prosa.
import Link from "next/link";
import { useEffect } from "react";

import { BotaoFecharAviso, esquecerAvisoFechado, useAvisoFechavel } from "@/components/ui/aviso-fechavel";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { ROLE_RANK } from "@/lib/auth/types";
import { PlugsConnected } from "@/lib/ui/icons";
import type { ConexaoCaida } from "@/lib/channels/health";

/**
 * `precisaEscanear` muda o texto do botão, não só a cor: reconectar por QR é uma
 * ação concreta ("Escanear"), enquanto um canal em FAILED exige olhar o que
 * aconteceu antes de agir. Mandar "Escanear" para quem precisa investigar faria
 * a pessoa perder tempo numa tela que não resolve o problema dela.
 */
export function ConexaoCaidaBanner({ caidas }: { caidas: ConexaoCaida[] }) {
  const t = useT();
  const { user, activeOrg } = useAuth();
  const chave = `conexao-caida:${activeOrg?.orgId ?? ""}`;
  const { fechado, fechar } = useAvisoFechavel(chave, caidas.map((c) => c.id).sort().join(","));
  const nenhumaCaida = caidas.length === 0;
  useEffect(() => {
    if (nenhumaCaida) esquecerAvisoFechado(chave);
  }, [nenhumaCaida, chave]);
  if (nenhumaCaida || fechado) return null;

  // Mesmo piso da tela de Conexões: administrador ou gerente (decisão do dono do produto, 03/11/2026).
  const podeAbrirConexoes = (user.is_platform_admin && !user.support)
    || (activeOrg !== null && ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager);
  const uma = caidas.length === 1 ? caidas[0] : null;
  const precisaEscanear = caidas.some((c) => c.status === "SCAN_QR_CODE");
  // Uma conexão só que precisa de QR: o link leva ao cartão dela e já abre o QR
  // (`ConexoesShell` repassa `?reconectar=` ao cartão da aba de entrada, a da API não oficial).
  const destino =
    uma && uma.status === "SCAN_QR_CODE"
      ? `/app/connections?reconectar=${encodeURIComponent(uma.id)}`
      : "/app/connections";
  // Quem não vê Conexões mas é dona de um número vai para "Minha conexão", onde religa o dele.
  const minhaConexao = !podeAbrirConexoes && activeOrg?.dona_de_conexao === true;
  const destinoDaMinha = uma
    ? `/app/minha-conexao?reconectar=${encodeURIComponent(uma.id)}`
    : "/app/minha-conexao";

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="sticky top-0 z-50 flex items-center justify-between gap-3 border-b border-error/40 bg-surface bg-linear-to-b from-error-bg to-error-bg px-4 py-2 text-sm text-error-fg max-md:gap-2 max-md:py-1 max-md:pr-1"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <PlugsConnected size={16} className="shrink-0" aria-hidden />
        <span className="min-w-0">
          {uma ? (
            <>
              <span className="max-md:sr-only">WhatsApp </span>
              {/* No celular o nome longo corta com "…"; "está desconectado" sai inteiro na linha de baixo. */}
              <strong className="font-semibold max-md:block max-md:truncate">{uma.apelido}</strong>{" "}
              {t("está desconectado")}
            </>
          ) : (
            <>
              <strong className="font-semibold">
                {caidas.length} {t("conexões")}
              </strong>{" "}
              {t("de WhatsApp estão desconectadas")}
            </>
          )}
          {/* No celular a faixa fica em uma ou duas linhas: a consequência só o leitor de tela recebe. */}
          <span className="max-md:sr-only">{` — ${t("nenhuma mensagem entra nem sai.")}`}</span>
        </span>
      </div>
      {podeAbrirConexoes ? <Link
        href={destino}
        aria-label={precisaEscanear ? t("Escanear o QR") : undefined}
        className="shrink-0 rounded-md border border-error/30 bg-surface hover:bg-surface-elevated px-3 py-1 font-medium max-md:inline-flex max-md:min-h-11 max-md:items-center text-error-fg"
      >
        {precisaEscanear ? (
          <>
            <span className="md:hidden">{t("Escanear")}</span>
            <span className="max-md:hidden">{t("Escanear o QR")}</span>
          </>
        ) : t("Ver conexões")}
      </Link> : minhaConexao ? <Link
        href={destinoDaMinha}
        className="shrink-0 rounded-md border border-error/30 bg-surface hover:bg-surface-elevated px-3 py-1 font-medium max-md:inline-flex max-md:min-h-11 max-md:items-center text-error-fg"
      >
        {t("Ver minha conexão")}
      </Link> : <span className="max-md:sr-only">{t("Peça a um administrador ou gerente para revisar a conexão do WhatsApp.")}</span>}
      <BotaoFecharAviso aoFechar={fechar} className="max-md:size-11" />
    </div>
  );
}
