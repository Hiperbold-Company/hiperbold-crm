"use client";

/**
 * "RECEBE ATENDIMENTO" — o interruptor por pessoa (migration 1322), igual nas três listas da Equipe.
 *
 * Ligar é direto. Desligar abre a confirmação, porque é ali que se sabe o que continua no nome da pessoa e se
 * alguém ainda atende: avisa, nunca bloqueia.
 */
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { useImpactoDeDesligar, useMudarRecebeAtendimento } from "@/hooks/team/useRecebeAtendimento";

export const AJUDA_RECEBE_ATENDIMENTO =
  "Desligado, a pessoa usa o CRM normalmente, mas nenhum contato, conversa ou negócio fica no nome dela.";

export function InterruptorRecebeAtendimento({
  userId,
  nome,
  recebe,
  comRotulo = false,
}: {
  userId: string;
  nome: string;
  recebe: boolean;
  /** Escreve o nome do interruptor ao lado, quando não há cabeçalho de coluna. */
  comRotulo?: boolean;
}) {
  const t = useT();
  const id = useId();
  const [confirmando, setConfirmando] = useState(false);
  const mudar = useMudarRecebeAtendimento();
  const impacto = useImpactoDeDesligar(userId, confirmando);
  const i = impacto.data;

  return (
    <>
      <span className="inline-flex items-center gap-2 max-md:min-h-11">
        <Switch
          id={id}
          checked={recebe}
          disabled={mudar.isPending}
          aria-label={`${t("Recebe atendimento")}: ${nome}`}
          title={t(AJUDA_RECEBE_ATENDIMENTO)}
          data-testid={`recebe-atendimento-${userId}`}
          onCheckedChange={(v) => (v ? mudar.mutate({ userId, recebe: true }) : setConfirmando(true))}
        />
        {comRotulo ? (
          <label htmlFor={id} className="cursor-pointer text-xs text-muted-foreground">
            {t("Recebe atendimento")}
          </label>
        ) : null}
      </span>

      <Dialog open={confirmando} onOpenChange={setConfirmando}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{`${t("Desligar o atendimento de")} ${nome}?`}</DialogTitle>
            <DialogDescription>{t(AJUDA_RECEBE_ATENDIMENTO)}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-sm" aria-live="polite" data-testid="impacto-de-desligar">
            {impacto.isError ? (
              <p className="text-destructive">{t("Não foi possível conferir o que está no nome desta pessoa. Você ainda pode desligar.")}</p>
            ) : !i ? (
              <p className="text-muted-foreground">{t("Conferindo o que está no nome desta pessoa…")}</p>
            ) : (
              <>
                {i.conversas_abertas + i.negocios_abertos > 0 ? (
                  <p>
                    {`${t("Abertos no nome desta pessoa:")} ${i.conversas_abertas} ${i.conversas_abertas === 1 ? t("conversa") : t("conversas")}, ${i.negocios_abertos} ${i.negocios_abertos === 1 ? t("negócio") : t("negócios")}. `}
                    {t("Eles continuam como estão. Se quiser, transfira para outra pessoa.")}
                  </p>
                ) : null}
                {i.ultima_pessoa ? (
                  <p role="alert" className="font-medium text-destructive">
                    {t("Esta é a última pessoa que recebe atendimento. Sem ela, as conversas novas ficam na fila, sem responsável.")}
                  </p>
                ) : null}
                {i.canais_sem_ninguem.length > 0 ? (
                  <p role="alert" className="font-medium text-destructive wrap-anywhere">
                    {`${t("Ficam sem ninguém que atenda:")} ${i.canais_sem_ninguem.join(", ")}. `}
                    {t("Escolha outra pessoa em Configurações > Atendimento.")}
                  </p>
                ) : null}
                {i.canais_de_destino.length > 0 ? (
                  <p className="wrap-anywhere">
                    {`${t("É o destino padrão das conversas de:")} ${i.canais_de_destino.join(", ")}. `}
                    {t("As conversas novas deixam de ir para ela.")}
                  </p>
                ) : null}
                {i.tipos_de_agenda.length > 0 ? (
                  <p className="wrap-anywhere">
                    {`${t("Atende na agenda:")} ${i.tipos_de_agenda.join(", ")}. `}
                    {t("Escolha outra pessoa em Configurações > Agenda, senão não haverá horário para marcar.")}
                  </p>
                ) : null}
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmando(false)}>
              {t("Cancelar")}
            </Button>
            <Button
              disabled={mudar.isPending || impacto.isLoading}
              data-testid="confirmar-desligar-atendimento"
              onClick={() =>
                mudar.mutate({ userId, recebe: false }, { onSuccess: () => setConfirmando(false) })
              }
            >
              {t("Desligar atendimento")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
