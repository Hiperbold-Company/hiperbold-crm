/**
 * O modal de bloqueio da assinatura SUSPENSA ou ATRASADA: cobre toda tela de /app, menos os
 * caminhos em que a pessoa resolve (Meu plano, assinar, conta, segurança, avisos, dados da empresa;
 * `lib/billing/assinatura/caminhos-livres.ts`).
 *
 * O MOTIVO vem do servidor (`lerAssinaturaInativa`, lido no layout). A ROTA é decidida aqui, pelo
 * `usePathname`: o layout de /app não roda de novo numa navegação de cliente, então uma decisão por
 * rota no servidor deixaria o modal por cima da tela de plano depois do clique no botão, ou ausente
 * no resto depois de entrar pela tela de plano.
 *
 * Não fecha (sem X, sem Esc, sem clique fora). Quem administra (o papel `admin`, o único que a tela
 * de assinar aceita) vê o botão para Meu plano; os outros papéis veem o pedido ao administrador.
 * Todos têm "Sair". O bloqueio de uso de verdade continua no servidor (modo leitura).
 */
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTransition } from "react";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { caminhoLivreSemPlano } from "@/lib/billing/assinatura/caminhos-livres";
import type { MotivoDaAssinaturaInativa } from "@/lib/billing/assinatura/assinatura-inativa";

export const CAMINHO_DE_MEU_PLANO = "/app/settings/plano";

/** O modal aparece nesta rota? Função pura. Rota vazia (desconhecida) não decide nada. */
export function modalDaAssinaturaInativaAparece(
  motivo: MotivoDaAssinaturaInativa | null,
  pathname: string | null | undefined,
): boolean {
  if (!motivo || !pathname) return false;
  return !caminhoLivreSemPlano(pathname);
}

export function AssinaturaInativaModal({
  motivo,
  podePagar,
}: {
  motivo: MotivoDaAssinaturaInativa | null;
  podePagar: boolean;
}) {
  const t = useT();
  const pathname = usePathname();
  const { signOut } = useAuth();
  const [saindo, startTransition] = useTransition();

  if (!modalDaAssinaturaInativaAparece(motivo, pathname)) return null;

  const titulo = motivo === "suspensa" ? t("Assinatura suspensa") : t("Pagamento atrasado");
  const texto =
    motivo === "suspensa"
      ? t("A assinatura desta empresa foi suspensa por falta de pagamento. O CRM fica bloqueado até a assinatura ser regularizada.")
      : t("O pagamento da assinatura desta empresa está atrasado. O CRM fica bloqueado até o pagamento ser regularizado.");

  return (
    <div
      data-testid="assinatura-inativa"
      data-motivo={motivo}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="assinatura-inativa-titulo"
        aria-describedby="assinatura-inativa-texto"
        className="w-full max-w-md rounded-lg border border-border bg-surface p-6 text-text shadow-lg"
      >
        <h2 id="assinatura-inativa-titulo" className="text-lg font-semibold">
          {titulo}
        </h2>
        <p id="assinatura-inativa-texto" className="mt-2 text-sm text-text-muted">
          {texto}
        </p>
        {!podePagar && (
          <p className="mt-3 text-sm font-medium" data-testid="assinatura-inativa-peca-ao-admin">
            {t("Peça ao administrador da empresa para regularizar a assinatura.")}
          </p>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={saindo}
            onClick={() =>
              startTransition(async () => {
                await signOut();
              })
            }
          >
            {t("Sair")}
          </Button>
          {podePagar && (
            <Button asChild autoFocus>
              <Link href={CAMINHO_DE_MEU_PLANO}>{t("Regularizar em Meu plano")}</Link>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
