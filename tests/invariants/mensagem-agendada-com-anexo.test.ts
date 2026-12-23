/**
 * O anexo da mensagem agendada no banco (migration 1302): os CHECKs, a poda que
 * não apaga o que ainda vai sair, e a rede da anonimização.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const ORG = "13020000-0000-4000-8000-000000000001";
const OUTRA = "13020000-0000-4000-8000-0000000000ff";
const CONTATO = "13020000-0000-4000-8000-000000000002";
const SESSAO = "13020000-0000-4000-8000-000000000003";
const CONVERSA = "13020000-0000-4000-8000-000000000004";
const ARQUIVO = `${ORG}/${CONVERSA}/out-1.pdf`;

const agendar = (o: { body?: string; caminho?: string | null; mime?: string | null; status?: string } = {}) => {
  const caminho = o.caminho === undefined ? ARQUIVO : o.caminho;
  const mime = o.mime === undefined ? "application/pdf" : o.mime;
  const lit = (v: string | null) => (v === null ? "null" : `'${v}'`);
  return `insert into public.scheduled_messages
      (organization_id, conversation_id, contact_id, body, send_at, status, media_storage_path, media_mime, media_size_bytes)
    values ('${ORG}', '${CONVERSA}', '${CONTATO}', '${o.body ?? ""}', now() + interval '30 days', '${o.status ?? "agendada"}',
            ${lit(caminho)}, ${lit(mime)}, ${caminho === null ? "null" : "10"});`;
};
const recusa = (comando: string): string => {
  try {
    sql(comando);
    return "";
  } catch (e) {
    return String((e as { stderr?: unknown }).stderr ?? e);
  }
};
const podar = () => sql("select public.fn_enfileirar_midia_vencida(500);");
const naFila = () =>
  lastLine(sql(`select count(*) from public.storage_redaction_queue where object_path = '${ARQUIVO}';`));

beforeEach(() => {
  sql(`
    insert into storage.buckets (id, name) values ('whatsapp-media', 'whatsapp-media') on conflict (id) do nothing;
    delete from public.storage_redaction_queue where organization_id = '${ORG}';
    delete from storage.objects where name like '${ORG}/%';
    delete from public.organizations where id = '${ORG}';
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG}', 'org-anexo-1302', 'Org Anexo 1302', 'Org Anexo 1302');
    insert into public.contacts (id, organization_id, name) values ('${CONTATO}', '${ORG}', 'Maria');
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${SESSAO}', '${ORG}', 'anexo-1302', '\\x00'::bytea);
    insert into public.conversations (id, organization_id, contact_id, channel_session_id)
      values ('${CONVERSA}', '${ORG}', '${CONTATO}', '${SESSAO}');
    insert into storage.objects (bucket_id, name, created_at)
      values ('whatsapp-media', '${ARQUIVO}', now() - interval '10 days');
  `);
});

describe("CHECKs do anexo agendado", () => {
  it("texto vazio só com anexo", () => {
    expect(recusa(agendar())).toBe("");
    expect(recusa(agendar({ caminho: null, mime: null }))).toMatch(/scheduled_messages_body_check/);
  });

  it("recusa caminho de outra organização, com `..`, e anexo pela metade", () => {
    for (const o of [
      { caminho: `${OUTRA}/${CONVERSA}/x.pdf` },
      { caminho: `${ORG}/../${OUTRA}/x.pdf` },
      { mime: null },
    ]) {
      expect(recusa(agendar({ body: "oi", ...o }))).toMatch(/scheduled_messages_media_check/);
    }
  });
});

describe("a poda de arquivos", () => {
  it("não apaga o anexo que ainda vai sair", () => {
    sql(agendar());
    podar();
    expect(naFila()).toBe("0");
  });

  it("CONTROLE: cancelada solta o arquivo, e ele vai para a fila", () => {
    sql(agendar({ status: "cancelada" }));
    podar();
    expect(naFila()).toBe("1");
  });

  it("contato anonimizado: a rodada tira os ponteiros, cancela a pendente e recolhe o arquivo", () => {
    sql(agendar({ body: "Oi Maria" }));
    sql(`update public.contacts set is_anonymized = true, anonymized_at = now() where id = '${CONTATO}';`);
    podar();
    expect(
      lastLine(
        sql(`select status || '|' || body || '|' || coalesce(media_storage_path, 'null') || '|' || coalesce(media_mime, 'null')
               from public.scheduled_messages where organization_id = '${ORG}';`),
      ),
    ).toBe("cancelada|[mensagem anonimizada]|null|null");
    expect(naFila()).toBe("1");
  });

  it("a função segue só do service_role", () => {
    const fn = "public.fn_enfileirar_midia_vencida(integer)";
    expect(
      lastLine(
        sql(`select has_function_privilege('anon', '${fn}', 'execute')::text || ',' ||
                    has_function_privilege('authenticated', '${fn}', 'execute')::text || ',' ||
                    has_function_privilege('service_role', '${fn}', 'execute')::text;`),
      ),
    ).toBe("false,false,true");
  });
});
