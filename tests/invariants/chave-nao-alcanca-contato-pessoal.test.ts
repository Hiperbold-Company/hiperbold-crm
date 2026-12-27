/**
 * A chave de integração não agenda nem abre negócio com contato marcado como pessoal, e a resposta é a MESMA de um
 * contato que não existe. A pessoa na tela segue como antes (agenda permitida, negócio recusado com o motivo).
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  alterarAgendamentoHandler,
  cancelarAgendamentoHandler,
  marcarAgendamentoHandler,
} from "@/app/api/v1/agenda/agendamentos/_handler";
import { createLeadHandler } from "@/app/api/v1/leads/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";

import { pgComoSupabase } from "../pg-como-supabase";
import { sql } from "./gov-helpers";

const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
});
const db = pgComoSupabase(pool);

const id = (n: number) => `13160000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ORG, DONA, COMUM, PESSOAL, INEXISTENTE, FUNIL, ETAPA, TIPO] = [1, 2, 3, 4, 5, 6, 7, 8].map(id) as [
  string, string, string, string, string, string, string, string,
];

const CHAVE: HandlerCtx["actor"] = { type: "api_token", id: id(9), role: "manager" };
const PESSOA: HandlerCtx["actor"] = { type: "user", id: DONA, role: "admin" };

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${DONA}', 'dona-1316@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG}', 'chave-1316', 'Chave', 'Chave');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${DONA}', '${ORG}', 'admin', now());
    insert into public.attendant_availability (organization_id, user_id, schedule) values ('${ORG}', '${DONA}',
      '{"timezone":"America/Sao_Paulo","windows":[{"dow":1,"start":"09:00","end":"18:00"},{"dow":2,"start":"09:00","end":"18:00"},{"dow":3,"start":"09:00","end":"18:00"},{"dow":4,"start":"09:00","end":"18:00"},{"dow":5,"start":"09:00","end":"18:00"}]}');
    insert into public.calendar_event_types (id, organization_id, slug, name, duration_minutes, default_owner_user_id, is_active)
      values ('${TIPO}', '${ORG}', 'consulta-1316', 'Consulta', 30, '${DONA}', true);
    insert into public.contacts (id, organization_id, name, is_personal) values
      ('${COMUM}', '${ORG}', 'Cliente', false), ('${PESSOAL}', '${ORG}', 'Pessoal', true);
    insert into public.crm_pipelines (id, organization_id, name, slug) values ('${FUNIL}', '${ORG}', 'Funil', 'funil-1316');
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${ETAPA}', '${ORG}', '${FUNIL}', 'Novo', 'novo', 1000);
  `);
});

afterAll(async () => {
  await pool.end();
});

type Recusa = { status?: number; code?: string; message?: string } | null;
const recusa = (p: Promise<unknown>): Promise<Recusa> =>
  p.then(() => null, (e: Recusa) => ({ status: e?.status, code: e?.code, message: e?.message }));

const agendar = (actor: HandlerCtx["actor"], contato: string) =>
  recusa(
    marcarAgendamentoHandler(db, { organization_id: ORG, actor, requestId: "req-1316" }, {
      event_type_id: TIPO, starts_at: "2027-09-01T13:00:00.000Z", contact_id: contato,
    } as never),
  );
const abrirNegocio = (actor: HandlerCtx["actor"], contato: string) =>
  recusa(
    createLeadHandler(db, { organization_id: ORG, actor, requestId: "req-1316" }, {
      pipeline_id: FUNIL, stage_id: ETAPA, title: "Negócio", contact_id: contato,
    } as never),
  );

describe("contato pessoal pela chave de integração", () => {
  it.each([["agendar", agendar], ["abrir negócio", abrirNegocio]] as const)(
    "%s: o mesmo 404 do contato que não existe; contato comum passa da conferência",
    async (_nome, agir) => {
      const inexistente = await agir(CHAVE, INEXISTENTE);
      expect(inexistente).toMatchObject({ status: 404, code: "not_found" });
      expect(await agir(CHAVE, PESSOAL)).toEqual(inexistente);
      expect((await agir(CHAVE, COMUM))?.code).not.toBe("not_found");
    },
  );

  it("a pessoa segue como antes", async () => {
    expect((await agendar(PESSOA, PESSOAL))?.code).not.toBe("not_found");
    expect(await abrirNegocio(PESSOA, PESSOAL)).toMatchObject({ status: 403, code: "forbidden" });
  });

  describe("compromisso já marcado", () => {
    const [DO_COMUM, DO_PESSOAL, NENHUM] = [21, 22, 23].map(id) as [string, string, string];

    beforeAll(() => {
      for (const [n, compromisso, contato] of [[1, DO_COMUM, `'${COMUM}'`], [2, DO_PESSOAL, `'${PESSOAL}'`]] as const) {
        sql(`insert into public.calendar_appointments
               (id, organization_id, event_type_id, owner_user_id, contact_id, title, starts_at, ends_at, time_zone, status)
             values ('${compromisso}', '${ORG}', '${TIPO}', '${DONA}', ${contato}, 'Compromisso',
               '2027-10-0${n}T13:00:00Z', '2027-10-0${n}T13:30:00Z', 'America/Sao_Paulo', 'confirmed')`);
      }
    });

    it.each([
      ["remarcar", (actor: HandlerCtx["actor"], alvo: string) =>
        recusa(alterarAgendamentoHandler(db, { organization_id: ORG, actor, requestId: "req-1316" }, { id: alvo, title: "Outro" } as never))],
      ["cancelar", (actor: HandlerCtx["actor"], alvo: string) =>
        recusa(cancelarAgendamentoHandler(db, { organization_id: ORG, actor, requestId: "req-1316" }, { id: alvo, reason: "teste", motivo: "teste" } as never))],
    ] as const)("%s: a chave recebe o 404 do compromisso que não existe; a pessoa não", async (_nome, agir) => {
      const inexistente = await agir(CHAVE, NENHUM);
      expect(inexistente).toMatchObject({ status: 404, code: "not_found" });
      expect(await agir(CHAVE, DO_PESSOAL)).toEqual(inexistente);
      expect((await agir(CHAVE, DO_COMUM))?.code).not.toBe("not_found");
      expect((await agir(PESSOA, DO_PESSOAL))?.code).not.toBe("not_found");
    });
  });
});
