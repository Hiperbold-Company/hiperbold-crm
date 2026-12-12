/**
 * Migration 1246 — `fn_assumir_carteira_vazia`: assumir a conversa dá carteira
 * SÓ ao cliente ainda sem dono, com a leitura e a escrita na mesma transação.
 *
 * Mede no banco: (1) sem dono → grava quem assumiu; (2) com dono (de um colega)
 * → não toca, nem para gerente, que a porta comum deixaria sobrescrever;
 * (3) pessoal e mesclado ficam de fora; (4) só `service_role` executa.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const ORG = "c4c4c4c4-0000-4000-8000-000000000001";
const ATENDENTE = "c4c4c4c4-1111-4000-8000-000000000001";
const GESTOR = "c4c4c4c4-1111-4000-8000-000000000002";
const COLEGA = "c4c4c4c4-1111-4000-8000-000000000003";
const SEM_DONO = "c4c4c4c4-3333-4000-8000-000000000001";
const DO_COLEGA = "c4c4c4c4-3333-4000-8000-000000000002";
const PESSOAL = "c4c4c4c4-3333-4000-8000-000000000003";
const MESCLADO = "c4c4c4c4-3333-4000-8000-000000000004";

function assumir(ator: string, contato: string): string {
  return lastLine(
    sql(`
      set role service_role;
      select coalesce(public.fn_assumir_carteira_vazia('${ORG}', '${ator}', '${contato}')::text, 'NULL');
    `),
  );
}

function donoDe(contato: string): string {
  return lastLine(sql(`select coalesce(carteira_user_id::text, 'NULL') from public.contacts where id = '${contato}';`));
}

describe("fn_assumir_carteira_vazia (migration 1246)", () => {
  beforeAll(() => {
    sql(`
      insert into auth.users (id, email) values
        ('${ATENDENTE}', 'assumir-a@invariant.test'),
        ('${GESTOR}', 'assumir-m@invariant.test'),
        ('${COLEGA}', 'assumir-c@invariant.test')
      on conflict (id) do nothing;
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${ORG}', 'assumir-carteira-inv', 'Assumir Carteira Org', 'Assumir Inv')
        on conflict (id) do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
        ('${ATENDENTE}', '${ORG}', 'agent', now()),
        ('${GESTOR}', '${ORG}', 'manager', now()),
        ('${COLEGA}', '${ORG}', 'agent', now())
      on conflict (user_id, organization_id) do nothing;
      insert into public.contacts (id, organization_id, display_name) values
        ('${SEM_DONO}', '${ORG}', 'Sem Dono'),
        ('${DO_COLEGA}', '${ORG}', 'Do Colega'),
        ('${PESSOAL}', '${ORG}', 'Pessoal'),
        ('${MESCLADO}', '${ORG}', 'Mesclado')
      on conflict (id) do nothing;
      update public.contacts set carteira_user_id = null, carteira_origem = null, carteira_definida_em = null
        where organization_id = '${ORG}';
      update public.contacts set carteira_user_id = '${COLEGA}', carteira_origem = 'manual', carteira_definida_em = now()
        where id = '${DO_COLEGA}';
      update public.contacts set is_personal = true where id = '${PESSOAL}';
      update public.contacts set is_merged_into = '${SEM_DONO}' where id = '${MESCLADO}';
    `);
  });

  afterAll(() => {
    sql(`
      delete from public.crm_leads where organization_id = '${ORG}';
      delete from public.conversations where organization_id = '${ORG}';
      update public.contacts set is_merged_into = null where organization_id = '${ORG}';
      delete from public.contacts where organization_id = '${ORG}';
      delete from public.user_organizations where organization_id = '${ORG}';
      delete from public.organizations where id = '${ORG}';
      delete from auth.users where id in ('${ATENDENTE}', '${GESTOR}', '${COLEGA}');
    `);
  });

  it("cliente com dono não muda, nem quando quem assume é gerente", () => {
    expect(assumir(GESTOR, DO_COLEGA)).toBe("NULL");
    expect(donoDe(DO_COLEGA)).toBe(COLEGA);
  });

  it("pessoal e mesclado ficam de fora", () => {
    expect(assumir(GESTOR, PESSOAL)).toBe("NULL");
    expect(assumir(GESTOR, MESCLADO)).toBe("NULL");
    expect(donoDe(PESSOAL)).toBe("NULL");
    expect(donoDe(MESCLADO)).toBe("NULL");
  });

  it("sem dono: grava quem assumiu; a segunda chamada (outro gerente) não sobrescreve", () => {
    expect(assumir(GESTOR, SEM_DONO)).toBe(GESTOR);
    expect(donoDe(SEM_DONO)).toBe(GESTOR);
    sql(`update public.user_organizations set role = 'manager' where organization_id = '${ORG}' and user_id = '${COLEGA}';`);
    expect(assumir(COLEGA, SEM_DONO)).toBe("NULL");
    expect(donoDe(SEM_DONO)).toBe(GESTOR);
  });

  it("só service_role executa", () => {
    const grants = sql(`
      select string_agg(grantee, ',' order by grantee) from information_schema.routine_privileges
       where routine_schema = 'public' and routine_name = 'fn_assumir_carteira_vazia'
         and privilege_type = 'EXECUTE' and grantee in ('anon', 'authenticated', 'PUBLIC');
    `);
    expect(lastLine(grants)).toBe("");
  });
});
