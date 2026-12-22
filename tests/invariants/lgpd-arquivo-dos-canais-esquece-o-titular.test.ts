/**
 * O ARQUIVO DOS AVISOS DE CANAL ESQUECE O TITULAR (migration 1297).
 *
 * `webhook_events_log` guarda o corpo cru de cada entrega dos canais.
 * `fn_limpar_rastro_do_titular` só limpava a Nuvemshop: a mensagem de quem pediu para ser
 * apagado seguia legível ali, e a entrega que ainda seria reprocessada devolveria o texto.
 *
 * Corpos na forma que cada canal manda. O vizinho de número parecido fica inteiro.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { ondeAparece } from "./onde-aparece";
import { sql } from "./psql-transporte";

const ORG = "12970000-0000-4000-8000-00000000000a";
const OUTRA_ORG = "12970000-0000-4000-8000-00000000000b";
const B = "12970000-1111-4000-8000-000000000001";
const SOCIAL = "12970000-1111-4000-8000-000000000002";
/** Ficha com o número da conexão da própria empresa. */
const DA_CASA = "12970000-1111-4000-8000-000000000003";
/** O segundo número de B. */
const EXTRA = "5511933330009";

const linhas: Record<string, { provider: string; status: string; erro?: string; externo?: string; corpo: unknown; org?: string }> = {
  wahaDele: { provider: "waha", status: "processed", externo: "false_5511977770002@c.us_AA", corpo: { event: "message", session: "s", me: { id: "5511900000000@c.us" }, payload: { id: "false_5511977770002@c.us_AA", from: "5511977770002@c.us", body: "segredo de B" } } },
  wahaSemNono: { provider: "waha", status: "processed", corpo: { event: "message", payload: { from: "551177770002@c.us", body: "segredo de B" } } },
  wahaLid: { provider: "waha", status: "processed", corpo: { event: "message", payload: { from: "99887766554433@lid", body: "segredo de B" } } },
  uazapiParaEle: { provider: "uazapi", status: "processed", corpo: { EventType: "messages", chat: { phone: "+55 11 97777-0002", wa_chatid: "5511977770002@s.whatsapp.net" }, message: { fromMe: true, text: "segredo de B" } } },
  zernioExtra: { provider: "zernio", status: "processed", corpo: { event: "message.received", message: { id: "m1", text: "segredo de B", sender: { phoneNumber: `+${EXTRA}` } } } },
  zernioSocial: { provider: "zernio", status: "received", corpo: { event: "message.received", message: { id: "m2", platform: "instagram", text: "segredo social", sender: { id: "17841400000012345" } } } },
  pendenteDele: { provider: "waha", status: "error", erro: "transitoria: contacts", corpo: { event: "message", payload: { from: "5511977770002@c.us", body: "segredo de B" } } },
  recusadaDele: { provider: "uazapi", status: "dead", erro: "ingestao: 5511977770002 recusado", corpo: { EventType: "messages", message: { sender: "5511977770002@s.whatsapp.net", text: "segredo de B" } } },
  loteDaMeta: {
    provider: "meta_cloud", status: "received",
    corpo: { entry: [{ id: "W", changes: [{ field: "messages", value: {
      metadata: { phone_number_id: "1" },
      contacts: [{ wa_id: "5511977770002", profile: { name: "B" } }, { wa_id: "5511988880001", profile: { name: "A" } }],
      messages: [
        { from: "5511977770002", id: "wamid.1", type: "text", text: { body: "segredo de B" } },
        { from: "5511988880001", id: "wamid.2", type: "text", text: { body: "oi, liga para 5511977770002" } },
      ],
      statuses: [{ recipient_id: "5511977770002", status: "read" }],
    } }] }] },
  },
  citacaoNoGrupo: { provider: "waha", status: "received", corpo: { event: "message", payload: { from: "1203@g.us", participant: "5511988880001@c.us", body: "concordo", replyTo: { participant: "5511977770002@c.us", body: "segredo de B" }, mentionedIds: ["5511977770002@c.us", "5511966660003@c.us"] } } },
  // A é quem fala; B só aparece citado, mencionado ou como alvo da reação.
  wahaCitacaoCrua: { provider: "waha", status: "received", corpo: { event: "message", payload: { id: "false_1203@g.us_A1", from: "1203@g.us", participant: "5511988880001@c.us", body: "fechado", replyTo: { id: "false_5511977770002@c.us_X", body: "segredo de B" }, _data: { key: { remoteJid: "1203@g.us", participant: "5511988880001@s.whatsapp.net", id: "A1" }, message: { extendedTextMessage: { text: "fechado", contextInfo: { stanzaId: "X", participant: "5511977770002@s.whatsapp.net", quotedMessage: { conversation: "segredo de B" }, mentionedJid: ["5511977770002@s.whatsapp.net"] } } } } } } },
  wahaReacao: { provider: "waha", status: "received", corpo: { event: "message.reaction", payload: { from: "1203@g.us", participant: "5511988880001@c.us", reaction: { text: "ok", messageId: "false_5511977770002@c.us_X" }, _data: { key: { remoteJid: "1203@g.us", participant: "5511988880001@s.whatsapp.net" }, message: { reactionMessage: { key: { remoteJid: "1203@g.us", participant: "5511977770002@s.whatsapp.net" }, text: "ok" } } } } } },
  uazapiCitacao: { provider: "uazapi", status: "received", corpo: { EventType: "messages", owner: "5511900000000", chat: { wa_chatid: "5511988880001@s.whatsapp.net", phone: "+55 11 98888-0001" }, message: { chatid: "5511988880001@s.whatsapp.net", sender: "5511988880001@s.whatsapp.net", text: "fechado", quoted: "X", content: { text: "fechado", contextInfo: { participant: "5511977770002@s.whatsapp.net", quotedMessage: { conversation: "segredo de B" } } } } } },
  metaContexto: { provider: "meta_cloud", status: "received", corpo: { entry: [{ changes: [{ field: "messages", value: { contacts: [{ wa_id: "5511988880001" }], messages: [{ from: "5511988880001", id: "wamid.9", type: "text", text: { body: "fechado" }, context: { from: "5511977770002", id: "wamid.8" } }] } }] }] } },
  zernioDesconhecido: { provider: "zernio", status: "received", corpo: { event: "message.received", message: { id: "m9", text: "fechado", sender: { phoneNumber: "+5511988880001" }, forwardedFrom: { phoneNumber: "+5511977770002", text: "segredo de B" } } } },
  doisCartoes: { provider: "waha", status: "received", corpo: { event: "message", payload: { from: "5511988880001@c.us", type: "multi_vcard", body: "BEGIN:VCARD\nFN:Caio\nTEL;waid=5511966660003:+55 11 96666-0003\nEND:VCARD\nBEGIN:VCARD\nFN:Bruno segredo\nTEL;waid=5511977770002:+55 11 97777-0002\nEND:VCARD" } } },
  numeroDaEmpresa: { provider: "uazapi", status: "received", corpo: { EventType: "messages", owner: "5511900000000", chat: { wa_chatid: "5511988880001@s.whatsapp.net" }, message: { sender: "5511988880001@s.whatsapp.net", text: "fechado" } } },
  vizinho: { provider: "waha", status: "received", externo: "false_55119777700021@c.us_BB", corpo: { event: "message", payload: { from: "55119777700021@c.us", body: "não é B" } } },
  outraEmpresa: { provider: "waha", status: "processed", org: OUTRA_ORG, corpo: { event: "message", payload: { from: "5511977770002@c.us", body: "de outra empresa" } } },
};
const id = (nome: string) => `12970000-2222-4000-8000-${String(Object.keys(linhas).indexOf(nome) + 1).padStart(12, "0")}`;
const ler = (nome: string) => JSON.parse(sql(`select to_jsonb(w) from public.webhook_events_log w where id = '${id(nome)}';`));

beforeAll(() => {
  const inserts = Object.entries(linhas).map(([nome, l]) => {
    const corpo = JSON.stringify(l.corpo);
    return `insert into public.webhook_events_log (id, organization_id, provider, raw_body, payload_parsed, status, error_message, external_id)
      values ('${id(nome)}', '${l.org ?? ORG}', '${l.provider}', '${corpo}', '${corpo}'::jsonb, '${l.status}', ${l.erro ? `'${l.erro}'` : "null"}, ${l.externo ? `'${l.externo}'` : "null"});`;
  });
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'lgpd-1297-a', 'A', 'A'), ('${OUTRA_ORG}', 'lgpd-1297-b', 'B', 'B');
    insert into public.contacts (id, organization_id, name, phone_number, source_metadata, social_identity) values
      ('${B}', '${ORG}', 'Bruno', '+5511977770002', '{"waha_lid":"99887766554433@lid"}', null),
      ('${SOCIAL}', '${ORG}', 'Social', null, '{}', 'instagram:178900:17841400000012345'),
      ('${DA_CASA}', '${ORG}', 'Recepção', '+5511900000000', '{}', null);
    insert into public.channel_sessions (organization_id, waha_session_name, webhook_secret_encrypted, phone_number)
      values ('${ORG}', 'lgpd-1297', '\\x00'::bytea, '+5511900000000');
    insert into public.contact_phones (organization_id, contact_id, phone_number, tipo) values ('${ORG}', '${B}', '+${EXTRA}', 'celular');
    ${inserts.join("\n")}
    select public.fn_lgpd_cascade_redact_contact('${ORG}', '${B}', null);
    select public.fn_lgpd_cascade_redact_contact('${ORG}', '${SOCIAL}', null);
    select public.fn_lgpd_cascade_redact_contact('${ORG}', '${DA_CASA}', null);
  `);
});

describe("1297: o arquivo dos canais esquece o titular", () => {
  it.each(["wahaDele", "wahaSemNono", "wahaLid", "uazapiParaEle", "zernioExtra", "zernioSocial", "pendenteDele", "recusadaDele"])(
    "%s: o corpo e o id com telefone saem, a linha fica",
    (nome) => {
      const l = ler(nome);
      expect(l.payload_parsed).toBeNull();
      expect(l.raw_body).toBe("[redigido]");
      expect(l.external_id).toBeNull();
      expect(JSON.stringify(l)).not.toMatch(/segredo|77770002|33330009/);
    },
  );

  it("a entrega dele que ainda seria reprocessada é fechada; a morta continua morta", () => {
    for (const nome of ["pendenteDele", "zernioSocial"]) {
      expect(ler(nome)).toMatchObject({ status: "processed", error_message: "lgpd: titular apagado a pedido" });
    }
    expect(ler("recusadaDele")).toMatchObject({ status: "dead", error_message: "ingestao: [redigido] recusado" });
  });

  it("no lote com duas pessoas sai só a parte dele, e a mensagem da outra segue pendente", () => {
    const l = ler("loteDaMeta");
    const valor = l.payload_parsed.entry[0].changes[0].value;
    expect(l.status).toBe("received");
    expect(valor.messages).toEqual([{ from: "5511988880001", id: "wamid.2", type: "text", text: { body: "oi, liga para [redigido]" } }]);
    expect(valor.contacts).toHaveLength(1);
    expect(valor.statuses).toEqual([]);
    expect(JSON.stringify(l)).not.toContain("5511977770002");
  });

  it("a mensagem de outra pessoa que o cita perde só a citação", () => {
    const l = ler("citacaoNoGrupo");
    expect(l.status).toBe("received");
    expect(l.payload_parsed.payload).toEqual({ from: "1203@g.us", participant: "5511988880001@c.us", body: "concordo", mentionedIds: ["5511966660003@c.us"] });
  });

  it.each(["wahaCitacaoCrua", "wahaReacao", "uazapiCitacao", "metaContexto", "zernioDesconhecido"])(
    "%s: a mensagem pendente de A sobrevive e segue para entrar",
    (nome) => {
      const l = ler(nome);
      expect(l.status).toBe("received");
      expect(JSON.stringify(l.payload_parsed)).toMatch(/5511988880001/);
      expect(JSON.stringify(l.payload_parsed)).toMatch(/fechado|"ok"/);
      expect(JSON.stringify(l)).not.toMatch(/segredo|77770002/);
    },
  );

  it("de uma mensagem com dois cartões sai só o dele", () => {
    const corpo = ler("doisCartoes").payload_parsed.payload.body as string;
    expect(corpo).toContain("FN:Caio");
    expect(corpo).toContain("[redigido]");
    expect(corpo).not.toMatch(/segredo|97777/);
  });

  it("o número da própria empresa não apaga as entregas de quem fala com ela", () => {
    const l = ler("numeroDaEmpresa");
    expect(l.payload_parsed).toEqual(linhas.numeroDaEmpresa!.corpo);
    expect(l.status).toBe("received");
  });

  it("nenhuma outra tabela da organização guarda o telefone dele", () => {
    expect(ondeAparece(ORG, "segredo|77770002(?![0-9])|33330009|99887766554433|17841400000012345")).toEqual([]);
  });

  it("número parecido e outra empresa não são tocados", () => {
    for (const nome of ["vizinho", "outraEmpresa"]) {
      const l = ler(nome);
      expect(l.payload_parsed).toEqual(linhas[nome]!.corpo);
      expect(l.raw_body).toBe(JSON.stringify(linhas[nome]!.corpo));
      expect(l.external_id).toBe(linhas[nome]!.externo ?? null);
    }
  });
});
