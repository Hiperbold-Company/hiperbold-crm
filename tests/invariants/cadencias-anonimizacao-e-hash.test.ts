/**
 * Achados M1, B1 e B3 da auditoria das cadências de e-mail (migration 1063), no banco:
 *  - M1: anonimizar o contato (pela cascata LGPD real) desfaz o vínculo contato <-> hash
 *    do e-mail antigo em email_cadence_recipients e email_cadence_suppressions; o hash
 *    sozinho mantém a supressão (reinscrever o mesmo endereço em outro contato segue
 *    recusado) e o link antigo de descadastro funcionando.
 *  - M1: o hash usa a pimenta da instalação (private.app_secrets): quem conhece só o id
 *    da empresa não o recalcula com a fórmula antiga, e sem a pimenta a função lança.
 *  - B3: a anonimização não apaga do histórico o motivo de quem já tinha parado.
 *  - B1: pixel recarregado conta no máximo uma vez por inscrição e passo por hora, e só
 *    em inscrição ativa.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { GOV_MANAGER, GOV_ORG, GOV_PIPELINE, GOV_STAGE, lastLine, seedGov, sql } from "./gov-helpers";

const ID = (sufixo: string) => `ca173810-0000-4000-8000-${sufixo.padStart(12, "0")}`;
const CAD = ID("1");
const n = (consulta: string) => Number(lastLine(sql(consulta)));
function contato(id: string, email: string) {
  sql(`insert into public.contacts(id,organization_id,display_name,email) values('${id}','${GOV_ORG}','Pessoa sintética','${email}');`);
}
function negocio(id: string, dono: string) {
  sql(`insert into public.crm_leads(id,organization_id,pipeline_id,stage_id,contact_id,title) values('${id}','${GOV_ORG}','${GOV_PIPELINE}','${GOV_STAGE}','${dono}','Negócio sintético');`);
}
function inscrever(lead: string): string {
  return lastLine(sql(`select public.fn_cadencia_inscrever('${GOV_ORG}','${CAD}','${lead}','${GOV_MANAGER}',true)->>'id';`));
}
function tentarInscrever(lead: string): string {
  try { return inscrever(lead); } catch (erro) { return String((erro as { stderr?: string }).stderr ?? erro); }
}
function reservar(inscricao: string): string {
  return lastLine(sql(`update public.email_cadence_enrollments set processamento_id=gen_random_uuid(),envio_pendente_passo_id=null where id='${inscricao}';
    select public.fn_cadencia_reservar_destinatario('${GOV_ORG}','${inscricao}',(select processamento_id from public.email_cadence_enrollments where id='${inscricao}'),'email-1')->>'destinatario_id';`));
}
const anonimizar = (pessoa: string) => sql(`select public.fn_lgpd_cascade_redact_contact('${GOV_ORG}','${pessoa}',gen_random_uuid());`);

beforeAll(() => {
  seedGov();
  sql(`select public.fn_cadencias_provisionar();
    insert into public.modulos_instalados(modulo,estado) values('cadencias','ativo') on conflict(modulo) do update set estado='ativo';
    update public.organizations set settings=coalesce(settings,'{}'::jsonb)||'{"cadencias":{"enabled":true}}'::jsonb where id='${GOV_ORG}';
    insert into public.email_cadences(id,organization_id,name,status) values('${CAD}','${GOV_ORG}','Sequência sintética','ativa');`);
});

describe("M1: anonimizar desvincula o contato do hash, e a supressão continua valendo", () => {
  it("depois de anonimizar, nenhum destinatário nem supressão aponta para o contato; o mesmo e-mail em outro contato segue recusado", () => {
    const pessoa = ID("a1"), lead = ID("b1");
    contato(pessoa, "m1-titular@synthetic.test"); negocio(lead, pessoa);
    const destinatario = reservar(inscrever(lead));
    expect(lastLine(sql(`select public.fn_cadencia_descadastrar('${destinatario}')->>'suprimido_agora'`))).toBe("true");
    expect(n(`select count(*) from public.email_cadence_recipients where contact_id='${pessoa}'`)).toBe(1);
    expect(n(`select count(*) from public.email_cadence_suppressions where contact_id='${pessoa}'`)).toBe(1);

    anonimizar(pessoa);

    expect(n(`select count(*) from public.email_cadence_recipients where contact_id='${pessoa}'`)).toBe(0);
    expect(n(`select count(*) from public.email_cadence_suppressions where contact_id='${pessoa}'`)).toBe(0);
    expect(n(`select count(*) from public.email_cadence_suppressions where organization_id='${GOV_ORG}'
      and email_hash=public.fn_cadencia_hash_do_email('${GOV_ORG}','m1-titular@synthetic.test')`)).toBe(1);

    const outra = ID("a2"), leadOutra = ID("b2");
    contato(outra, "M1-Titular@synthetic.test"); negocio(leadOutra, outra);
    expect(tentarInscrever(leadOutra)).toContain("cadencia_descadastrado");

    // O link antigo ainda resolve pelo hash, sem contato, e não cria supressão nova.
    expect(lastLine(sql(`select public.fn_cadencia_descadastrar('${destinatario}')->>'suprimido_agora'`))).toBe("false");
  });

  it("supressão sem hash ganha o do e-mail que o contato tinha antes de perder o vínculo", () => {
    const pessoa = ID("a3");
    contato(pessoa, "m1-sem-hash@synthetic.test");
    sql(`insert into public.email_cadence_suppressions(organization_id,email_hash,contact_id,origem) values('${GOV_ORG}',null,'${pessoa}','backfill');`);
    anonimizar(pessoa);
    expect(n(`select count(*) from public.email_cadence_suppressions where contact_id='${pessoa}' or (organization_id='${GOV_ORG}' and email_hash is null)`)).toBe(0);
    expect(n(`select count(*) from public.email_cadence_suppressions where organization_id='${GOV_ORG}'
      and email_hash=public.fn_cadencia_hash_do_email('${GOV_ORG}','m1-sem-hash@synthetic.test')`)).toBe(1);
  });

  it("o hash usa a pimenta da instalação: a fórmula sem segredo não o reproduz, e sem pimenta a função lança", () => {
    const semSegredo = lastLine(sql(`select extensions.crypt(encode(extensions.digest('alguem@synthetic.test','sha256'),'hex'),
      '$2a$08$' || substr(translate(encode(extensions.digest('cadencias:' || '${GOV_ORG}','sha256'),'base64'),'+','.'),1,22));`));
    expect(lastLine(sql(`select public.fn_cadencia_hash_do_email('${GOV_ORG}','alguem@synthetic.test')`))).not.toBe(semSegredo);
    expect(n(`select count(*) from private.app_secrets where name='cadencia_email_pimenta' and length(value)>=32`)).toBe(1);
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(lastLine(sql(`select has_table_privilege('${role}','private.app_secrets','select')::text`))).toBe("false");
    }
    let erro = "";
    try {
      sql(`begin; delete from private.app_secrets where name='cadencia_email_pimenta';
        select public.fn_cadencia_hash_do_email('${GOV_ORG}','alguem@synthetic.test'); rollback;`);
    } catch (e) { erro = String((e as { stderr?: string }).stderr ?? e); }
    expect(erro).toContain("cadencia_pimenta_ausente");
    expect(n(`select count(*) from private.app_secrets where name='cadencia_email_pimenta'`)).toBe(1);
  });
});

describe("B3: anonimizar preserva o motivo de quem já tinha parado", () => {
  it("só a inscrição ativa vira sem_email; a descadastrada mantém o motivo; rastreio e erro saem de todas", () => {
    const pessoa = ID("a4"), lead1 = ID("b4"), lead2 = ID("b5");
    contato(pessoa, "b3@synthetic.test"); negocio(lead1, pessoa); negocio(lead2, pessoa);
    const ativa = inscrever(lead1); const parada = inscrever(lead2);
    sql(`update public.email_cadence_enrollments set status='parada',motivo_parada='descadastro',ultimo_erro='erro sintético' where id='${parada}';`);
    anonimizar(pessoa);
    expect(lastLine(sql(`select status||':'||motivo_parada||':'||rastreio_consentido::text from public.email_cadence_enrollments where id='${ativa}'`))).toBe("parada:sem_email:false");
    expect(lastLine(sql(`select status||':'||motivo_parada||':'||rastreio_consentido::text||':'||coalesce(ultimo_erro,'nulo') from public.email_cadence_enrollments where id='${parada}'`))).toBe("parada:descadastro:false:nulo");
  });
});

describe("B1: pixel recarregado não infla aberturas", () => {
  it("conta uma vez por inscrição e passo por hora, outro passo conta, e inscrição não ativa não conta", () => {
    const pessoa = ID("a6"), lead = ID("b6");
    contato(pessoa, "b1@synthetic.test"); negocio(lead, pessoa);
    const ins = inscrever(lead);
    const abrir = (passo: string) => lastLine(sql(`select public.fn_cadencia_registrar_abertura('${ins}','${GOV_ORG}','${passo}')::text;`));
    expect(abrir("email-1")).toBe("true");
    expect(abrir("email-1")).toBe("false");
    expect(abrir("email-1")).toBe("false");
    expect(abrir("email-2")).toBe("true");
    expect(n(`select aberturas from public.email_cadence_enrollments where id='${ins}'`)).toBe(2);
    sql(`update public.email_cadence_events set created_at=now()-interval '2 hours' where enrollment_id='${ins}' and tipo='aberto';`);
    expect(abrir("email-1")).toBe("true");
    sql(`update public.email_cadence_events set created_at=now()-interval '2 hours' where enrollment_id='${ins}' and tipo='aberto';
      update public.email_cadence_enrollments set status='concluida' where id='${ins}';`);
    expect(abrir("email-1")).toBe("false");
    expect(n(`select aberturas from public.email_cadence_enrollments where id='${ins}'`)).toBe(3);
  });
});
