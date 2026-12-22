import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { LeadTimeline } from "@/components/kanban/LeadTimeline";
import { ATIVIDADE_RETOMADA_NAO_ENVIADA, MOTIVO_RETOMADA_NAO_ENVIADA } from "@/lib/atendimento/negocio-da-retomada";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import chines from "@/lib/i18n/traducoes/zh-CN.json";
import { activityLabel } from "@/lib/leads/activity-vocabulary";
import type { TimelineItemView } from "@/lib/types/contacts";

afterEach(cleanup);

const LEAD = "11111111-1111-4111-8111-111111111111";
const item = (id: string, type: string, reason: string) =>
  ({
    id,
    lead_id: LEAD,
    type,
    reason,
    actor_kind: "system",
    performed_at: "2026-12-22T12:00:00Z",
    created_at: "2026-12-22T12:00:00Z",
  }) as unknown as TimelineItemView;

describe("retomada não enviada na linha do tempo do negócio", () => {
  it.each([
    ["pt-BR", "Retomada não enviada", "Retomada não enviada: o negócio fechou ou mudou de contato."],
    ["es", "Reactivación no enviada", "Reactivación no enviada: el negocio se cerró o cambió de contacto."],
    ["en", "Re-engagement not sent", "Re-engagement not sent: the deal was closed or changed contact."],
  ] as const)("%s: rótulo e motivo, sem se esconder num bloco", (idioma, rotulo, motivo) => {
    render(
      <IdiomaProvider locale={idioma}>
        <LeadTimeline
          leadId={LEAD}
          // Vizinhas do mesmo autor no mesmo minuto: um tipo comum colapsaria com elas.
          itens={[
            item("a", "lead_cooled", "x"),
            item("b", ATIVIDADE_RETOMADA_NAO_ENVIADA, MOTIVO_RETOMADA_NAO_ENVIADA),
            item("c", "lead_cooled", "y"),
          ]}
          chegouAoVivo={new Set()}
          isLoading={false}
          isError={false}
        />
      </IdiomaProvider>,
    );
    expect(screen.getByText(rotulo)).toBeTruthy();
    expect(screen.getByText(motivo)).toBeTruthy();
  });

  // O chinês ainda não é oferecido na tela; o que se confere é o catálogo.
  it("zh-CN: o catálogo tem as duas frases", () => {
    const catalogo = chines as Record<string, string>;
    expect(catalogo[activityLabel(ATIVIDADE_RETOMADA_NAO_ENVIADA)]).toMatch(/未发送/);
    expect(catalogo[MOTIVO_RETOMADA_NAO_ENVIADA]).toMatch(/未发送/);
  });
});
