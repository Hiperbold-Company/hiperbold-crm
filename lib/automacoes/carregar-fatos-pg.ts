/**
 * Os mesmos fatos de `carregar-fatos.ts`, lidos por `pg` puro — o adaptador
 * dos invariantes (sem PostgREST) e do turno local. Filtra `organization_id`
 * em toda consulta, como a versão service-role.
 *
 * ⚠️ Não carrega a janela de 24h (`fatos.janela` fica ausente): neste adaptador
 * a condição `window_open` responde sempre "não". Só `carregar-fatos.ts` lê a
 * janela, pela mesma conversa do envio (`conversaDoEnvio`).
 */
import type pg from "pg";

import { chavesRestritasDaOrganizacaoPg } from "@/lib/campos/chaves-restritas";

import { anuncioDoFluxo } from "./anuncio-do-contato";
import { fatosTemCamposPersonalizados, negocioDaExecucao, type FatosDaAutomacao, type NegocioDosFatos } from "./fatos";

function objeto(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export async function carregarFatosDaAutomacaoPg(
  pool: Pick<pg.Pool, "query">,
  orgId: string,
  contactId: string,
  vars: Record<string, unknown>,
): Promise<FatosDaAutomacao> {
  const { rows: contatos } = await pool.query(
    `select id, name, display_name, email, phone_number, birthdate::text as birthdate, tags, custom_fields, source_metadata, carteira_user_id
       from contacts where organization_id = $1 and id = $2`,
    [orgId, contactId],
  );
  const { rows: negocios } = await pool.query(
    `select id, title, pipeline_id, stage_id, status, value_cents, owner_user_id, source, tags,
            expected_close_date::text as expected_close_date, custom_fields, lost_reason
       from crm_leads where organization_id = $1 and contact_id = $2
      order by updated_at desc limit 200`,
    [orgId, contactId],
  );
  const lista: NegocioDosFatos[] = (negocios as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    title: String(r.title ?? ""),
    pipeline_id: String(r.pipeline_id),
    stage_id: String(r.stage_id),
    status: String(r.status),
    value_cents: r.value_cents === null || r.value_cents === undefined ? null : Number(r.value_cents),
    owner_user_id: (r.owner_user_id as string | null) ?? null,
    source: String(r.source ?? ""),
    tags: Array.isArray(r.tags) ? (r.tags as string[]) : [],
    expected_close_date: (r.expected_close_date as string | null) ?? null,
    custom_fields: objeto(r.custom_fields),
    lost_reason: typeof r.lost_reason === "string" ? r.lost_reason : null,
  }));
  const id = negocioDaExecucao(vars);
  const c = (contatos as Array<Record<string, unknown>>)[0];
  const fatos: FatosDaAutomacao = {
    contato: c
      ? {
          id: String(c.id),
          name: (c.name as string | null) ?? null,
          display_name: (c.display_name as string | null) ?? null,
          email: (c.email as string | null) ?? null,
          phone_number: (c.phone_number as string | null) ?? null,
          birthdate: (c.birthdate as string | null) ?? null,
          tags: Array.isArray(c.tags) ? (c.tags as string[]) : [],
          custom_fields: objeto(c.custom_fields),
          anuncio: anuncioDoFluxo(c.source_metadata),
          carteira_user_id: (c.carteira_user_id as string | null | undefined) ?? null,
        }
      : null,
    negocio: (id ? lista.find((n) => n.id === id) : undefined) ?? lista.find((n) => n.status === "open") ?? null,
    negocios: lista.map((n) => ({ id: n.id, pipeline_id: n.pipeline_id, stage_id: n.stage_id, status: n.status })),
    vars,
  };
  // 1015: só lê quando há valor a esconder (e falha de leitura = nenhum campo vira texto).
  if (fatosTemCamposPersonalizados(fatos)) {
    const lidas = await chavesRestritasDaOrganizacaoPg(pool, orgId);
    fatos.camposRestritos = lidas.ok ? [...lidas.chaves] : "todas";
  }
  return fatos;
}
