"use client";

/**
 * ABA "SETORES" DA EQUIPE NO REDESIGN (protótipo v49): um cartão por setor, com
 * nome, cor, quantos estão disponíveis e os membros (avatar + nome, com o selo
 * "Ausente" de quem marcou ausência).
 *
 * Só LÊ: setores de `useSectors` e membros de `useAttendants` (`sector_ids`), os
 * mesmos leitores da gestão — nenhum segundo caminho. Criar, renomear, horário,
 * cor e mexer nos membros seguem em `SectorsClient`, que aparece sob o botão
 * "Gerenciar setores" (só para gerente em diante, quem pode escrever).
 *
 * "Disponível" = de plantão agora (`estaDePlantao`: `is_available` + jornada), a
 * mesma pergunta da coluna Status de Pessoas.
 */
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ChipDeEtiqueta } from "@/components/tags/ChipDeEtiqueta";
import { useT } from "@/hooks/i18n/useT";
import { useAttendants, type AttendantAvailability } from "@/hooks/team/useAttendants";
import { useSectors } from "@/hooks/team/useSectors";
import { estaDePlantao } from "@/lib/routing/eligibility";
import { iniciaisDoNome } from "@/lib/ui/iniciais";
import { SectorsClient } from "./SectorsClient";

function nomeDe(a: AttendantAvailability): string {
  return a.name ?? a.email ?? a.user_id;
}

export function SetoresEmCartoes({
  canManage,
  setoresLigado,
}: {
  canManage: boolean;
  setoresLigado: boolean;
}) {
  const t = useT();
  const setores = useSectors(setoresLigado);
  const atendentes = useAttendants(setoresLigado);
  const [gerenciando, setGerenciando] = useState(false);

  const lista = setores.data?.data ?? [];
  const roster = atendentes.data?.data ?? [];
  const agora = new Date();

  return (
    <div data-rd-ajustes="setores" className="flex flex-col gap-4">
      {canManage ? (
        <div className="flex justify-end">
          <Button
            variant="outline"
            aria-expanded={gerenciando}
            onClick={() => setGerenciando((v) => !v)}
          >
            {gerenciando ? t("Fechar a gestão") : t("Gerenciar setores")}
          </Button>
        </div>
      ) : null}

      {setores.isLoading ? (
        <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
      ) : setores.isError ? (
        <p className="text-sm text-destructive">{t("Erro ao carregar os setores.")}</p>
      ) : lista.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("Nenhum setor cadastrado ainda.")}</p>
      ) : (
        <ul data-rd-ajustes="setores-grade" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {lista.map((s) => {
            const membros = roster.filter((a) => a.sector_ids.includes(s.id));
            const disponiveis = membros.filter((a) =>
              estaDePlantao({ isAvailable: !!a.is_available, schedule: a.schedule }, agora),
            ).length;
            return (
              <li
                key={s.id}
                data-testid="cartao-de-setor"
                data-rd-ajustes="setor-cartao"
                className="flex flex-col gap-3 rounded-lg border p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {s.color ? (
                    <ChipDeEtiqueta tag={s.name} cor={s.color} className="font-medium" />
                  ) : (
                    <span className="font-medium wrap-anywhere">{s.name}</span>
                  )}
                  <span className="rd-fs-13 text-muted-foreground" data-testid="setor-disponiveis">
                    {`${disponiveis} ${t("de")} ${membros.length} ${
                      disponiveis === 1 ? t("disponível") : t("disponíveis")
                    }`}
                  </span>
                </div>
                {s.description ? (
                  <p className="text-xs text-muted-foreground wrap-anywhere">{s.description}</p>
                ) : null}
                {membros.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t("Nenhum atendente neste setor.")}</p>
                ) : (
                  <ul className="flex flex-col gap-2" data-testid="membros-do-cartao">
                    {membros.map((a) => {
                      const nome = nomeDe(a);
                      return (
                        <li key={a.user_id} className="flex items-center gap-2 text-sm">
                          <span
                            aria-hidden="true"
                            data-rd-ajustes="avatar"
                            className="inline-flex size-7 items-center justify-center rounded-full bg-accent text-xs font-bold text-accent-foreground"
                          >
                            {iniciaisDoNome(nome) ?? "?"}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{nome}</span>
                          {a.is_available ? null : (
                            <span data-rd-ajustes="selo-ausente" className="rd-fs-13 text-muted-foreground">
                              {t("Ausente")}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canManage && gerenciando ? (
        <SectorsClient canManage={canManage} setoresLigado={setoresLigado} />
      ) : null}
    </div>
  );
}
