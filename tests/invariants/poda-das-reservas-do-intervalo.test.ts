/**
 * 1060: `fn_podar_reservas_do_intervalo` apaga a reserva do intervalo por contato vencida
 * (`automation_rule_contact_window_claims`), com o piso de 31 dias no CORPO. Medido em Postgres real,
 * como `service_role` (o papel do cron).
 *
 * Previsão (sabotagem): trocar `greatest(..., 31)` por `coalesce(p_retencao_dias, 31)` faz o caso
 * "knob de 1 dia" apagar também a reserva de 10 dias, e ele fica vermelho.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const TABELA = "public.automation_rule_contact_window_claims";
const MARCA = 987654321;

/** Insere reservas sem montar org/regra/contato: o que se mede é a idade, não a chave estrangeira. */
function reserva(idadeDias: number, janela: number): void {
  sql(`set session_replication_role = replica;
       insert into ${TABELA} (organization_id, rule_id, contact_id, janela, created_at)
       values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), ${MARCA + janela}, now() - interval '${idadeDias} days');`);
}

function podarComoServidor(args: string): number {
  return Number(lastLine(sql(`set role service_role; select public.fn_podar_reservas_do_intervalo(${args});`)));
}

const idades = (): string =>
  sql(`select coalesce(string_agg((extract(day from now() - created_at))::int::text, ',' order by created_at), '')
         from ${TABELA} where janela >= ${MARCA};`);

beforeEach(() => {
  sql(`delete from ${TABELA} where janela >= ${MARCA};`);
});

describe("fn_podar_reservas_do_intervalo: o piso de 31 dias mora no corpo", () => {
  it("knob de 1 dia é elevado a 31: sai a de 40, ficam a de 10 e a de 1", () => {
    reserva(40, 1);
    reserva(10, 2);
    reserva(1, 3);
    expect(podarComoServidor("1, 10000")).toBe(1);
    expect(idades()).toBe("10,1");
  });

  it("sem argumento usa 31: sai só a de 32", () => {
    reserva(32, 1);
    reserva(30, 2);
    expect(podarComoServidor("")).toBe(1);
    expect(idades()).toBe("30");
  });

  it("respeita o limite do lote", () => {
    reserva(40, 1);
    reserva(41, 2);
    reserva(42, 3);
    expect(podarComoServidor("31, 2")).toBe(2);
    expect(idades()).toBe("40");
  });
});

describe("a porta é só a função, e só para o servidor", () => {
  it.each(["anon", "authenticated"])("%s não executa", (papel) => {
    expect(
      sql(`select has_function_privilege('${papel}', 'public.fn_podar_reservas_do_intervalo(int,int)', 'EXECUTE');`),
    ).toBe("f");
  });

  it("controle positivo: service_role executa", () => {
    expect(
      sql(`select has_function_privilege('service_role', 'public.fn_podar_reservas_do_intervalo(int,int)', 'EXECUTE');`),
    ).toBe("t");
  });
});
