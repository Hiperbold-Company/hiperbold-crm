/**
 * Cadências (migration 1063, Fase 9 / E1): o descadastro sem rotas, pelo banco.
 *
 * Prova, nas funções reais e nas tabelas provisionadas:
 *   - supressão e destinatário são só do servidor: RLS ligada e nenhum privilégio
 *     de `anon` nem de `authenticated`;
 *   - com o módulo `desligado` (migration 1016) a inscrição é recusada, mas o
 *     link de descadastro CONTINUA gravando a supressão — e, religado, a
 *     reinscrição do mesmo endereço é recusada (inclusive em outro contato);
 *   - a supressão sobrevive ao negócio apagado (o link resolve pelo destinatário);
 *   - controle: outro endereço inscreve normalmente.
 *
 * Os casos que passam pelas rotas e pelo token (oficial:
 * `cadencias-descadastro-e-visibilidade.test.ts`) chegam com o motor, na E2.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_CONTACT_1, GOV_CONTACT_2, GOV_LEAD, GOV_ORG, GOV_PIPELINE, GOV_STAGE, lastLine, seedGov, sql } from "./gov-helpers";
import { sqlDestinatarioDaInscricao } from "../support/cadencias-pg";

const CAD = "ca1063e1-0000-4000-8000-000000000001";
const INS = "ca1063e1-0000-4000-8000-000000000002";
const LEAD_2 = "ca1063e1-0000-4000-8000-000000000003";
const CONTATO_NOVO = "ca1063e1-0000-4000-8000-000000000004";
const LEAD_NOVO = "ca1063e1-0000-4000-8000-000000000005";

function estado(e: "ativo" | "desligado") {
  sql(`update public.modulos_instalados set estado='${e}' where modulo='cadencias';`);
}
function inscrever(lead: string): string {
  // `raise notice` vai para o stderr, que `sql()` não devolve: o desfecho volta por uma GUC da sessão.
  return lastLine(
    sql(`do $t$ begin
        perform public.fn_cadencia_inscrever('${GOV_ORG}','${CAD}','${lead}',null,false);
        perform set_config('cadencias.resultado', 'resultado=ok', false);
      exception when others then perform set_config('cadencias.resultado', 'resultado=' || sqlerrm, false);
      end $t$;
      select current_setting('cadencias.resultado');`),
  );
}

beforeAll(() => {
  seedGov();
  sql(`select public.fn_cadencias_provisionar();
    insert into public.modulos_instalados(modulo,estado) values('cadencias','ativo') on conflict(modulo) do update set estado='ativo';
    update public.organizations set settings=coalesce(settings,'{}'::jsonb)||'{"cadencias":{"enabled":true}}'::jsonb where id='${GOV_ORG}';
    update public.contacts set email='titular-1063@synthetic.test' where id='${GOV_CONTACT_1}';
    update public.contacts set email='outro-1063@synthetic.test' where id='${GOV_CONTACT_2}';
    update public.crm_leads set contact_id='${GOV_CONTACT_1}' where id='${GOV_LEAD}';
    insert into public.crm_leads(id,organization_id,pipeline_id,stage_id,title,contact_id)
      values('${LEAD_2}','${GOV_ORG}','${GOV_PIPELINE}','${GOV_STAGE}','Lead 1063 b','${GOV_CONTACT_2}');
    insert into public.email_cadences(id,organization_id,name,status) values('${CAD}','${GOV_ORG}','Sequência 1063','ativa');
    insert into public.email_cadence_enrollments(id,organization_id,cadence_id,lead_id,contact_id)
      values('${INS}','${GOV_ORG}','${CAD}','${GOV_LEAD}','${GOV_CONTACT_1}');`);
});

describe("supressão e destinatário: só do servidor", () => {
  it("RLS ligada e nenhum privilégio de anon nem authenticated", () => {
    for (const tabela of ["email_cadence_suppressions", "email_cadence_recipients"]) {
      expect(sql(`select relrowsecurity::text from pg_class where oid='public.${tabela}'::regclass`), tabela).toBe("true");
      for (const papel of ["anon", "authenticated"]) {
        for (const priv of ["select", "insert", "update", "delete"]) {
          expect(
            sql(`select has_table_privilege('${papel}','public.${tabela}','${priv}')::text`),
            `${papel} ${priv} em ${tabela}`,
          ).toBe("false");
        }
      }
    }
  });
});

describe("módulo desligado: inscrição recusada, descadastro grava a supressão", () => {
  it("desligado recusa a inscrição com cadencia_modulo_indisponivel", () => {
    estado("desligado");
    expect(inscrever(LEAD_2)).toContain("resultado=cadencia_modulo_indisponivel");
    expect(sql(`select count(*) from public.email_cadence_enrollments where lead_id='${LEAD_2}'`)).toBe("0");
  });

  it("desligado, o link ainda suprime o endereço e para a inscrição; repetir não duplica", () => {
    estado("desligado");
    const destinatario = sql(sqlDestinatarioDaInscricao(INS));
    const r = sql(`select public.fn_cadencia_descadastrar('${destinatario}')::text`);
    expect(JSON.parse(r)).toMatchObject({ organization_id: GOV_ORG, suprimido_agora: true, inscricoes_paradas: 1 });
    const de_novo = JSON.parse(sql(`select public.fn_cadencia_descadastrar('${destinatario}')::text`));
    expect(de_novo).toMatchObject({ suprimido_agora: false, inscricoes_paradas: 0 });
    expect(sql(`select count(*) from public.email_cadence_suppressions where organization_id='${GOV_ORG}' and contact_id='${GOV_CONTACT_1}'`)).toBe("1");
    expect(sql(`select status||':'||motivo_parada from public.email_cadence_enrollments where id='${INS}'`)).toBe("parada:descadastro");
    expect(sql(`select modulo||':'||estado from public.modulos_instalados where modulo='cadencias'`)).toBe("cadencias:desligado");
  });

  it("destinatário inexistente não afirma sucesso", () => {
    expect(sql(`select coalesce(public.fn_cadencia_descadastrar(gen_random_uuid())::text,'nulo')`)).toBe("nulo");
  });

  it("religado: o mesmo endereço é recusado, mesmo em outro contato (após a troca de e-mail) e com o negócio apagado; controle: outro endereço inscreve", () => {
    estado("ativo");
    sql(`delete from public.crm_leads where id='${GOV_LEAD}';`);
    expect(sql(`select count(*) from public.email_cadence_suppressions where organization_id='${GOV_ORG}'`)).toBe("1");
    // O fork tem e-mail único por organização (uniq_contacts_org_email): o titular troca de
    // endereço antes de o endereço antigo aparecer em outro contato. Quem recusa é o hash.
    sql(`update public.contacts set email='trocado-1063@synthetic.test' where id='${GOV_CONTACT_1}';`);
    sql(`insert into public.contacts(id,organization_id,display_name,email) values('${CONTATO_NOVO}','${GOV_ORG}','Contato novo 1063','TITULAR-1063@synthetic.test');
      insert into public.crm_leads(id,organization_id,pipeline_id,stage_id,title,contact_id)
        values('${LEAD_NOVO}','${GOV_ORG}','${GOV_PIPELINE}','${GOV_STAGE}','Lead novo 1063','${CONTATO_NOVO}');`);
    expect(inscrever(LEAD_NOVO)).toContain("resultado=cadencia_descadastrado");
    expect(inscrever(LEAD_2)).toContain("resultado=ok");
  });
});

describe("funções do módulo: só service_role executa", () => {
  it("anon e authenticated sem execute nas funções novas", () => {
    const funcoes = [
      "fn_cadencias_provisionar()",
      "fn_cadencia_hash_do_email(uuid,text)",
      "fn_cadencias_configurar(uuid,boolean)",
      "fn_cadencia_inscrever(uuid,uuid,uuid,uuid,boolean)",
      "fn_cadencias_reivindicar(timestamptz)",
      "fn_cadencia_reservar_destinatario(uuid,uuid,uuid,text)",
      "fn_cadencia_criar_tarefa(uuid,uuid,uuid,text,text,timestamptz,uuid)",
      "fn_cadencia_registrar_abertura(uuid,uuid,text)",
      "fn_cadencia_descadastrar(uuid)",
    ];
    for (const f of funcoes) {
      for (const papel of ["anon", "authenticated"]) {
        expect(sql(`select has_function_privilege('${papel}','public.${f}','execute')::text`), `${papel} ${f}`).toBe("false");
      }
      expect(sql(`select has_function_privilege('service_role','public.${f}','execute')::text`), f).toBe("true");
    }
  });
});
