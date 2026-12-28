/**
 * Quem nunca cadastrou a jornada abre a Agenda sem erro: a rota da TELA responde
 * 200 com `publicou_horarios: false`. Jornada corrompida continua recusada.
 */
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import { GET } from "@/app/api/v1/agenda/horarios-livres/route";
import { horariosLivresDaOrg } from "@/lib/agenda/consulta";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const TIPO = "aaaaaaaa-0000-4000-8000-000000000002";
const DONO = "aaaaaaaa-0000-4000-8000-000000000003";

function banco(disponibilidade: { schedule: unknown } | null) {
  const linhas: Record<string, unknown> = {
    calendar_event_types: { id: TIPO, name: "Consulta", slug: "consulta", duration_minutes: 30, is_active: true, default_owner_user_id: DONO },
    attendant_availability: disponibilidade,
  };
  return {
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: linhas[tabela] ?? null, error: null });
      return q;
    },
  } as never;
}

const pedir = () =>
  GET(
    new NextRequest(
      `http://local/api/v1/agenda/horarios-livres?event_type_id=${TIPO}&de=2027-01-04T00:00:00Z&ate=2027-01-11T00:00:00Z`,
    ),
  );

beforeEach(() => {
  vi.mocked(requireRole).mockResolvedValue({ ok: true, user: { id: DONO, idioma: "pt-BR" }, org: { orgId: ORG } } as never);
});

it("sem jornada cadastrada: 200, lista vazia e publicou_horarios false", async () => {
  vi.mocked(createClient).mockResolvedValue(banco(null));
  const r = await pedir();
  expect(r.status).toBe(200);
  expect((await r.json()).data).toMatchObject({ slots: [], publicou_horarios: false, fuso_suposto: true });
});

it("jornada corrompida continua sendo recusa com o motivo", async () => {
  vi.mocked(createClient).mockResolvedValue(banco({ schedule: { timezone: "America/Sao_Paulo", windows: "x" } }));
  const r = await pedir();
  expect(r.status).toBe(422);
  expect((await r.json()).error.message).toContain("mal configurada");
});

it("a coleta que serve a IA e a escrita segue recusando quem nunca cadastrou", async () => {
  const r = await horariosLivresDaOrg(banco(null), ORG, {
    eventTypeId: TIPO,
    de: new Date("2027-01-04T00:00:00Z"),
    ate: new Date("2027-01-11T00:00:00Z"),
    agora: new Date("2027-01-01T00:00:00Z"),
  });
  expect(r).toMatchObject({ ok: false, codigo: "jornada_mal_configurada", nuncaConfigurou: true });
});
