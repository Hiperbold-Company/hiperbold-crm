/**
 * MIGRATION 1321 — a mensagem pode levar o material da empresa.
 *
 * O gatilho D-149 só aceitava a pasta da conversa e a imagem da campanha, e o envio de "Arquivos para
 * enviar" grava `{org}/materiais/{material}-{arquivo}.{ext}`: todo INSERT falhava com 23514 e o cliente
 * ficava sem resposta. O caminho aqui sai de `destinoDoMaterialParaEnvio`, a função do envio real, para a
 * forma do banco e a do TypeScript não divergirem em silêncio.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { destinoDoMaterialParaEnvio } from "@/lib/materiais/materiais";

import { GOV_AGENT_A, GOV_CONV_UNASSIGNED, GOV_ORG, seedGov, sql } from "./gov-helpers";

const OUTRA_ORG = "cccccccc-1321-4000-8000-0000000000ff";
const MATERIAL = "cccccccc-1321-4000-8000-000000000001";
const MATERIAL_ALHEIO = "cccccccc-1321-4000-8000-000000000002";
const INEXISTENTE = "cccccccc-1321-4000-8000-00000000dead";
const ARQUIVO = "11111111-2222-4333-8444-555555555555";
const MSG = "cccccccc-1321-4000-8000-0000000000a1";

const copia = (material: string, org = GOV_ORG) =>
  destinoDoMaterialParaEnvio(org, material, `${org}/${ARQUIVO}.pdf`);

const mensagem = (caminho: string) => `
  insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id,
      type, direction, status, sent_via, media_storage_path)
    select '${MSG}', c.organization_id, c.id, c.channel_session_id, c.contact_id, 'document', 'outbound',
      'sending', 'ai', '${caminho}'
      from public.conversations c where c.id = '${GOV_CONV_UNASSIGNED}';`;

const material = (id: string, org: string) => `
  insert into public.crm_materiais (id, organization_id, nome, storage_path, mime, tamanho)
    values ('${id}', '${org}', 'Cardápio 1321', '${org}/${ARQUIVO}.pdf', 'application/pdf', 2048);`;

const RECUSA = /media_storage_path fora do prefixo/;

beforeEach(() => {
  seedGov();
  sql(`
    delete from public.messages where id = '${MSG}';
    delete from public.crm_materiais where id in ('${MATERIAL}', '${MATERIAL_ALHEIO}');
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${OUTRA_ORG}', 'outra-1321', 'Outra 1321', 'Outra 1321')
      on conflict (id) do nothing;
    ${material(MATERIAL, GOV_ORG)}
    ${material(MATERIAL_ALHEIO, OUTRA_ORG)}
  `);
});

describe("1321: a mensagem aponta para o material da empresa", () => {
  it("⭐ a cópia do material da própria organização é aceita pelo papel que envia", () => {
    sql(`begin; set local role service_role; ${mensagem(copia(MATERIAL))} commit;`);
    expect(sql(`select media_storage_path from public.messages where id = '${MSG}';`)).toBe(copia(MATERIAL));
  });

  it("material inativo ou com o arquivo trocado ainda conclui o reenvio da fila", () => {
    sql(`update public.crm_materiais set ativo = false, storage_path = '${GOV_ORG}/outro.pdf' where id = '${MATERIAL}';`);
    sql(mensagem(copia(MATERIAL)));
    expect(sql(`select count(*) from public.messages where id = '${MSG}';`)).toBe("1");
  });

  it("⭐ material de outra organização é recusado, com o prefixo dela ou com o nosso", () => {
    expect(() => sql(mensagem(copia(MATERIAL_ALHEIO)))).toThrow(RECUSA);
    expect(() => sql(mensagem(copia(MATERIAL_ALHEIO, OUTRA_ORG)))).toThrow(RECUSA);
  });

  it("⭐ material inexistente é recusado", () => {
    expect(() => sql(mensagem(copia(INEXISTENTE)))).toThrow(RECUSA);
  });

  it("⭐ forma que o servidor não gera, subpasta e escape são recusados", () => {
    for (const p of [
      `${GOV_ORG}/materiais/${MATERIAL}.pdf`,
      `${GOV_ORG}/materiais/${MATERIAL}-${ARQUIVO}`,
      `${GOV_ORG}/materiais/${MATERIAL}-${ARQUIVO}.PDF`,
      `${GOV_ORG}/materiais/${MATERIAL}-${ARQUIVO}.pdf/x.pdf`,
      `${GOV_ORG}/materiais/sub/${MATERIAL}-${ARQUIVO}.pdf`,
      `${GOV_ORG}/materiais/../materiais/${MATERIAL}-${ARQUIVO}.pdf`,
      `${GOV_ORG}/materiais/nao-e-uuid.pdf`,
      `${GOV_ORG}/materiais/`,
    ]) {
      expect(() => sql(mensagem(p)), p).toThrow(RECUSA);
    }
  });

  it("⭐ o membro também não aponta para o material de outra organização (nem insere mensagem direto)", () => {
    const como = (caminho: string) => sql(`
      begin;
      select set_config('request.jwt.claims', '{"sub":"${GOV_AGENT_A}","role":"authenticated","aal":"aal1"}', true);
      set local role authenticated;
      ${mensagem(caminho)}
      rollback;`);
    expect(() => como(copia(MATERIAL_ALHEIO))).toThrow(/permission denied|media_storage_path fora do prefixo/);
  });
});
