/**
 * MIGRATION 1091 — campanha com imagem e intervalo aleatório.
 *
 * O que só o banco prova: os quatro campos da imagem andam juntos, o tipo é
 * vocabulário fechado, o tamanho tem teto, o caminho fica preso à pasta DESTA
 * campanha nesta organização (outra organização ou outra campanha é recusada
 * mesmo por escrita direta), e a variação do intervalo só existe com intervalo
 * de pelo menos 60 s no texto livre. E a poda: a imagem órfã de campanha entra
 * na fila de remoção, a imagem em uso não.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { GOV_CONV_UNASSIGNED, GOV_ORG, GOV_SESSION, lastLine, seedGov, sql } from "./gov-helpers";

const CAMPANHA = "cccccccc-9191-4000-8000-000000000001";
const OUTRA_CAMPANHA = "cccccccc-9191-4000-8000-000000000002";
const OUTRA_ORG = "cccccccc-9191-4000-8000-0000000000ff";

const conta = (q: string) => Number(lastLine(sql(q)));

function imagem(caminho: string, mime = "image/jpeg", tamanho = 2048): string {
  return `update public.campaigns
             set media_storage_path = '${caminho}', media_mime = '${mime}',
                 media_filename = 'foto.jpg', media_size_bytes = ${tamanho}
           where id = '${CAMPANHA}';`;
}

beforeEach(() => {
  seedGov();
  sql(`
    delete from public.campaigns where id in ('${CAMPANHA}', '${OUTRA_CAMPANHA}');
    insert into public.campaigns (id, organization_id, name, channel_session_id, base_legal, message_mode, intervalo_segundos)
      values ('${CAMPANHA}', '${GOV_ORG}', 'com imagem 1091', '${GOV_SESSION}', 'consent', 'text', 120),
             ('${OUTRA_CAMPANHA}', '${GOV_ORG}', 'outra 1091', '${GOV_SESSION}', 'consent', 'text', 120);
  `);
});

describe("1091: a imagem da campanha", () => {
  it("as colunas nascem nulas e a variação nasce 0", () => {
    expect(
      sql(`select coalesce(media_storage_path, '-') || '|' || intervalo_variacao_segundos
             from public.campaigns where id = '${CAMPANHA}';`),
    ).toBe("-|0");
  });

  it("⭐ caminho da própria campanha passa", () => {
    sql(imagem(`${GOV_ORG}/campanhas/${CAMPANHA}/abc.jpg`));
    expect(sql(`select media_mime from public.campaigns where id = '${CAMPANHA}';`)).toBe("image/jpeg");
  });

  it("⭐ caminho de outra organização é recusado pelo banco", () => {
    expect(() => sql(imagem(`${OUTRA_ORG}/campanhas/${CAMPANHA}/abc.jpg`))).toThrow(
      /campaigns_media_storage_path_check/,
    );
  });

  it("⭐ caminho de outra campanha é recusado pelo banco", () => {
    expect(() => sql(imagem(`${GOV_ORG}/campanhas/${OUTRA_CAMPANHA}/abc.jpg`))).toThrow(
      /campaigns_media_storage_path_check/,
    );
  });

  it("subpasta e `..` fora do prefixo são recusados", () => {
    expect(() => sql(imagem(`${GOV_ORG}/campanhas/${CAMPANHA}/../${OUTRA_CAMPANHA}/a.jpg`))).toThrow(
      /campaigns_media_storage_path_check/,
    );
    expect(() => sql(imagem(`${GOV_ORG}/campanhas/${CAMPANHA}/sub/a.jpg`))).toThrow(
      /campaigns_media_storage_path_check/,
    );
  });

  it("os quatro campos andam juntos", () => {
    expect(() =>
      sql(`update public.campaigns set media_storage_path = '${GOV_ORG}/campanhas/${CAMPANHA}/a.jpg'
             where id = '${CAMPANHA}';`),
    ).toThrow(/campaigns_media_campos_juntos/);
  });

  it("tipo fora do vocabulário é recusado", () => {
    expect(() => sql(imagem(`${GOV_ORG}/campanhas/${CAMPANHA}/a.gif`, "image/gif"))).toThrow(
      /campaigns_media_mime_check/,
    );
  });

  it("tamanho acima de 5 MB é recusado", () => {
    expect(() => sql(imagem(`${GOV_ORG}/campanhas/${CAMPANHA}/a.jpg`, "image/jpeg", 5242881))).toThrow(
      /campaigns_media_size_check/,
    );
  });
});

describe("1091: a faixa do intervalo", () => {
  it("variação com intervalo >= 60 no texto livre passa", () => {
    sql(`update public.campaigns set intervalo_variacao_segundos = 240 where id = '${CAMPANHA}';`);
    expect(sql(`select intervalo_variacao_segundos from public.campaigns where id = '${CAMPANHA}';`)).toBe("240");
  });

  it("variação com intervalo abaixo de 60 ou nulo é recusada", () => {
    expect(() =>
      sql(`update public.campaigns set intervalo_segundos = 30, intervalo_variacao_segundos = 60
             where id = '${CAMPANHA}';`),
    ).toThrow(/campaigns_variacao_exige_intervalo_e_texto/);
    expect(() =>
      sql(`update public.campaigns set intervalo_segundos = null, intervalo_variacao_segundos = 60
             where id = '${CAMPANHA}';`),
    ).toThrow(/campaigns_variacao_exige_intervalo_e_texto/);
  });

  it("variação com modelo é recusada", () => {
    expect(() =>
      sql(`update public.campaigns set message_mode = 'template', provider_template_name = 'oferta',
             provider_template_language = 'pt_BR', intervalo_variacao_segundos = 60 where id = '${CAMPANHA}';`),
    ).toThrow(/campaigns_variacao_exige_intervalo_e_texto/);
  });

  it("variação negativa ou acima de 86400 é recusada", () => {
    expect(() =>
      sql(`update public.campaigns set intervalo_variacao_segundos = -1 where id = '${CAMPANHA}';`),
    ).toThrow(/campaigns_intervalo_variacao_check/);
    expect(() =>
      sql(`update public.campaigns set intervalo_variacao_segundos = 86401 where id = '${CAMPANHA}';`),
    ).toThrow(/campaigns_intervalo_variacao_check/);
  });
});

describe("1091: a poda das imagens de campanha", () => {
  const EM_USO = `${GOV_ORG}/campanhas/${CAMPANHA}/em-uso.jpg`;
  const TROCADA = `${GOV_ORG}/campanhas/${CAMPANHA}/trocada.jpg`;
  const RECENTE = `${GOV_ORG}/campanhas/${CAMPANHA}/recente.jpg`;
  const DE_CAMPANHA_APAGADA = `${GOV_ORG}/campanhas/cccccccc-9191-4000-8000-00000000dead/x.png`;
  const naFila = (p: string) =>
    conta(`select count(*) from public.storage_redaction_queue where bucket = 'whatsapp-media' and object_path = '${p}'`);

  beforeEach(() => {
    sql(`
      insert into storage.buckets (id, name) values ('whatsapp-media', 'whatsapp-media') on conflict (id) do nothing;
      delete from public.storage_redaction_queue where object_path like '${GOV_ORG}/campanhas/%';
      delete from storage.objects where name like '${GOV_ORG}/campanhas/%';
      insert into storage.objects (bucket_id, name, metadata, created_at) values
        ('whatsapp-media', '${EM_USO}', '{"size": 1000}'::jsonb, now() - interval '3 days'),
        ('whatsapp-media', '${TROCADA}', '{"size": 1000}'::jsonb, now() - interval '3 days'),
        ('whatsapp-media', '${RECENTE}', '{"size": 1000}'::jsonb, now() - interval '1 hour'),
        ('whatsapp-media', '${DE_CAMPANHA_APAGADA}', '{"size": 1000}'::jsonb, now() - interval '3 days');
      ${imagem(EM_USO)}
    `);
  });

  it("⭐ enfileira a trocada e a de campanha apagada; nunca a em uso nem a recente", () => {
    const r = sql(`select public.fn_enfileirar_imagens_de_campanha_orfas(500)::text;`);
    expect(JSON.parse(lastLine(r))).toEqual({ imagens_de_campanha: 2 });
    expect(naFila(TROCADA)).toBe(1);
    expect(naFila(DE_CAMPANHA_APAGADA)).toBe(1);
    expect(naFila(EM_USO)).toBe(0);
    expect(naFila(RECENTE)).toBe(0);
  });

  it("segunda chamada não duplica (o que está em curso segura o caminho)", () => {
    sql(`select public.fn_enfileirar_imagens_de_campanha_orfas(500);`);
    const r = sql(`select public.fn_enfileirar_imagens_de_campanha_orfas(500)::text;`);
    expect(JSON.parse(lastLine(r))).toEqual({ imagens_de_campanha: 0 });
  });

  it("anon e authenticated não executam a poda", () => {
    expect(
      sql(`select has_function_privilege('anon', 'public.fn_enfileirar_imagens_de_campanha_orfas(integer)', 'execute')::text
               || '|' ||
               has_function_privilege('authenticated', 'public.fn_enfileirar_imagens_de_campanha_orfas(integer)', 'execute')::text;`),
    ).toBe("false|false");
  });
});

/**
 * Achado 1 do auditor (03/12): o gatilho D-149 (`fn_messages_media_path_da_conversa`) só aceitava
 * `{org}/{conversa}/…`, e a mensagem da campanha por QR aponta para a imagem da campanha. O INSERT
 * falhava com 23514 e TODO destinatário virava `send_exception`.
 *
 * O conserto não pode reabrir o D-149 (o membro grava `messages` pelo PostgREST): além do prefixo
 * da conversa, o gatilho aceita SÓ o caminho que é a imagem ATUAL de uma campanha da MESMA
 * organização da mensagem, normalizado e com um segmento depois da pasta. Nunca "qualquer coisa
 * sob {org}/".
 */
describe("1091: a mensagem da campanha aponta para a imagem dela (gatilho D-149)", () => {
  const MSG = "cccccccc-9191-4000-8000-0000000000a1";
  const CAMINHO = `${GOV_ORG}/campanhas/${CAMPANHA}/abc.jpg`;

  function mensagem(caminho: string, org = GOV_ORG): string {
    return `insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id,
        type, direction, status, sent_via, media_storage_path)
      select '${MSG}', '${org}', c.id, c.channel_session_id, c.contact_id, 'image', 'outbound', 'sending',
        'automation', '${caminho}'
        from public.conversations c where c.id = '${GOV_CONV_UNASSIGNED}';`;
  }

  beforeEach(() => {
    sql(`delete from public.messages where id = '${MSG}';`);
    sql(imagem(CAMINHO));
  });

  it("⭐ a imagem atual da campanha da mesma organização é aceita", () => {
    sql(mensagem(CAMINHO));
    expect(sql(`select media_storage_path from public.messages where id = '${MSG}';`)).toBe(CAMINHO);
  });

  it("⭐ caminho de campanha que não é a imagem atual dela é recusado", () => {
    expect(() => sql(mensagem(`${GOV_ORG}/campanhas/${CAMPANHA}/outra.jpg`))).toThrow(/media_storage_path|23514/);
  });

  it("⭐ caminho de campanha que não existe (ou de outra campanha sem imagem) é recusado", () => {
    expect(() => sql(mensagem(`${GOV_ORG}/campanhas/${OUTRA_CAMPANHA}/abc.jpg`))).toThrow(
      /media_storage_path|23514/,
    );
    expect(() =>
      sql(mensagem(`${GOV_ORG}/campanhas/cccccccc-9191-4000-8000-00000000dead/abc.jpg`)),
    ).toThrow(/media_storage_path|23514/);
  });

  it("⭐ escape do prefixo e caminho genérico sob a organização seguem recusados", () => {
    for (const p of [
      `${GOV_ORG}/campanhas/${CAMPANHA}/../${OUTRA_CAMPANHA}/abc.jpg`,
      `${GOV_ORG}/campanhas/${CAMPANHA}//abc.jpg`,
      `${GOV_ORG}/campanhas/${CAMPANHA}/sub/abc.jpg`,
      `${GOV_ORG}/qualquer/abc.jpg`,
    ]) {
      expect(() => sql(mensagem(p)), p).toThrow(/media_storage_path|23514/);
    }
  });
});
