/**
 * O BLOCO "ORIGEM" DO NEGÓCIO — provado pela tela, como quem atende o lê.
 *
 * De onde veio ESTA oportunidade: o anúncio da mensagem que abriu o negócio, o
 * clique (`ctwa_clid`) e as UTMs. Só leitura, no dossiê aberto pelo cartão do funil.
 *
 * Três negócios num funil PRÓPRIO (o funil padrão é de outros specs):
 *   1. nascido de mensagem com anúncio (+ UTMs nos campos do negócio);
 *   2. sem origem nenhuma → "Origem não registrada";
 *   3. negócio sem origem própria, contato com anúncio de primeiro toque → "Do contato".
 *
 * A miniatura é semeada com um host que a regra de miniatura recusa
 * (`miniaturaPermitida`): o navegador nunca busca imagem externa, e a prova é a
 * ausência do `<img>`.
 *
 * Evidência: `evidence/bloco-origem/` (ver o README da pasta).
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { expect, test, type Page } from "./helpers/test";
import { createClient } from "@supabase/supabase-js";

import { carregarEnvLocal } from "../../scripts/lib/env-de-teste";

const CREDS_PATH = path.join(process.cwd(), ".e2e-creds.json");
const EVIDENCIA = path.join(process.cwd(), "evidence", "bloco-origem");

interface Creds {
  password: string;
  org_id: string;
  users: Record<string, { id: string; email: string; role: string }>;
}

const env = carregarEnvLocal();
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const SUFIXO = `${Date.now()}`.slice(-7);
const PREFIXO_FUNIL = "Origem E2E";
const PREFIXO_CONTATO = "Origem E2E contato";
const T_COM_ANUNCIO = `Origem com anuncio ${SUFIXO}`;
const T_SEM_ORIGEM = `Origem sem nada ${SUFIXO}`;
const T_DO_CONTATO = `Origem do contato ${SUFIXO}`;

const ANUNCIO = {
  titulo: "Lavadora de alta pressão E2E",
  texto: "Lave o carro com a sua mangueira. Pague na entrega.",
  rede: "instagram",
  midia: "video",
  // Host fora da lista da Meta: o cartão não pode desenhar <img>.
  miniatura: "https://scontent.e2e-origem.test/miniatura.jpg",
};
const CTWA_DA_MENSAGEM = `ctwa-msg-${SUFIXO}`;
const CTWA_DO_CONTATO = `ctwa-contato-${SUFIXO}`;
const UTMS = {
  utm_source: "facebook",
  utm_medium: "cpc",
  utm_campaign: `campanha-e2e-${SUFIXO}`,
};

let creds: Creds;
let funilId = "";

async function login(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(creds.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/app/, { timeout: 60_000 });
}

async function insere(tabela: string, valores: Record<string, unknown>): Promise<string> {
  const { data, error } = await admin.from(tabela).insert(valores).select("id").single();
  if (error) throw new Error(`${tabela}: ${error.message}`);
  return (data as { id: string }).id;
}

async function limpar(): Promise<void> {
  const { data: contatos } = await admin
    .from("contacts")
    .select("id")
    .eq("organization_id", creds.org_id)
    .like("display_name", `${PREFIXO_CONTATO}%`);
  const idsContato = ((contatos ?? []) as { id: string }[]).map((c) => c.id);
  const { data: funis } = await admin
    .from("crm_pipelines")
    .select("id")
    .eq("organization_id", creds.org_id)
    .like("name", `${PREFIXO_FUNIL} %`);
  const idsFunil = ((funis ?? []) as { id: string }[]).map((p) => p.id);
  if (idsFunil.length > 0) {
    await admin.from("crm_lead_activities").delete().in("pipeline_id", idsFunil);
    await admin.from("crm_leads").delete().in("pipeline_id", idsFunil);
    await admin.from("crm_stages").delete().in("pipeline_id", idsFunil);
    await admin.from("crm_pipelines").delete().in("id", idsFunil);
  }
  if (idsContato.length > 0) {
    await admin.from("messages").delete().in("contact_id", idsContato);
    await admin.from("conversations").delete().in("contact_id", idsContato);
    await admin.from("contacts").delete().in("id", idsContato);
  }
}

/** Abre o dossiê do negócio pelo cartão do funil e devolve a seção Origem, aberta. */
async function abrirOrigem(page: Page, titulo: string) {
  await page.goto(`/app/pipelines/${funilId}`);
  const card = page.getByRole("group", { name: `Negócio: ${titulo}` });
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.click();
  const dossie = page.getByRole("dialog");
  await expect(dossie).toBeVisible({ timeout: 30_000 });
  const secao = dossie.locator('[data-secao="origem"]');
  await expect(secao).toBeVisible({ timeout: 30_000 });
  // Sem preferência salva a seção abre; se estiver recolhida, o clique no título a expande.
  if ((await secao.getAttribute("data-recolhida")) === "sim") {
    await secao.getByRole("button", { name: /Origem/ }).click();
  }
  await expect(secao).toHaveAttribute("data-recolhida", "nao");
  return { dossie, secao };
}

test.describe("Bloco Origem no dossiê do negócio", () => {
  test.describe.configure({ timeout: 180_000 });

  test.beforeAll(async () => {
    if (!fs.existsSync(CREDS_PATH)) {
      execFileSync("npx", ["tsx", "scripts/seed-e2e-credentials.ts"], { stdio: "inherit" });
    }
    creds = JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as Creds;
    await limpar();

    const { data: existente } = await admin
      .from("channel_sessions")
      .select("id")
      .eq("organization_id", creds.org_id)
      .limit(1)
      .maybeSingle();
    const canalId =
      (existente as { id: string } | null)?.id ??
      (await insere("channel_sessions", {
        organization_id: creds.org_id,
        waha_session_name: `e2e-bloco-origem-${SUFIXO}`,
        webhook_secret_encrypted: "e2e",
      }));

    funilId = await insere("crm_pipelines", {
      organization_id: creds.org_id,
      name: `${PREFIXO_FUNIL} ${SUFIXO}`,
      slug: `origem-e2e-${SUFIXO}`,
    });
    const etapaId = await insere("crm_stages", {
      organization_id: creds.org_id,
      pipeline_id: funilId,
      name: "Entrada",
      slug: `entrada-${SUFIXO}`,
      position: 1000,
    });

    const agora = Date.now();
    const telefone = (n: number) => `+55119${String(agora + n).slice(-8)}`;

    // 1 — contato + conversa + mensagem de entrada com anúncio; o negócio aponta a mensagem
    // pela prova de nascimento (a primeira via que a rota lê).
    const contato1 = await insere("contacts", {
      organization_id: creds.org_id,
      display_name: `${PREFIXO_CONTATO} 1 ${SUFIXO}`,
      phone_number: telefone(1),
    });
    const conversa1 = await insere("conversations", {
      organization_id: creds.org_id,
      contact_id: contato1,
      channel_session_id: canalId,
      status: "open",
    });
    await insere("messages", {
      organization_id: creds.org_id,
      conversation_id: conversa1,
      channel_session_id: canalId,
      contact_id: contato1,
      direction: "inbound",
      status: "received",
      sent_via: "external_device",
      type: "text",
      body: "Oi, vi o anúncio",
      metadata: {
        anuncio: ANUNCIO,
        meta_ctwa_message_v1: { platform: "meta_ads", source_type: "ad", ctwa_clid: CTWA_DA_MENSAGEM },
      },
    });
    // A prova `meta_capi_lead_birth_v1` só a função de nascimento grava (o
    // banco recusa com `meta_capi_lead_birth_v1_reserved`); a fixture usa o
    // outro caminho da rota: o registro de nascimento aponta a conversa, e a
    // mensagem com anúncio está nela, até 10 min antes do negócio.
    const negocio1 = await insere("crm_leads", {
      organization_id: creds.org_id,
      pipeline_id: funilId,
      stage_id: etapaId,
      contact_id: contato1,
      title: T_COM_ANUNCIO,
      position_in_stage: 1000,
      source: "manual",
      custom_fields: UTMS,
    });
    {
      const { error } = await admin.from("crm_lead_activities").insert({
        organization_id: creds.org_id,
        lead_id: negocio1,
        source_module: "canal.ingest",
        source_id: conversa1,
        type: "lead_created",
        actor_kind: "system",
        performed_at: new Date().toISOString(),
      });
      if (error) throw new Error(`crm_lead_activities: ${error.message}`);
    }

    // 2 — nada em lugar nenhum.
    const contato2 = await insere("contacts", {
      organization_id: creds.org_id,
      display_name: `${PREFIXO_CONTATO} 2 ${SUFIXO}`,
      phone_number: telefone(2),
    });
    await insere("crm_leads", {
      organization_id: creds.org_id,
      pipeline_id: funilId,
      stage_id: etapaId,
      contact_id: contato2,
      title: T_SEM_ORIGEM,
      position_in_stage: 2000,
      source: "manual",
    });

    // 3 — o contato tem o anúncio de primeiro toque (como `estamparAtribuicaoDoContato` grava);
    // o negócio não tem origem própria.
    const contato3 = await insere("contacts", {
      organization_id: creds.org_id,
      display_name: `${PREFIXO_CONTATO} 3 ${SUFIXO}`,
      phone_number: telefone(3),
      source: "meta_ads",
      source_metadata: {
        ad_platform: "meta_ads",
        ad_source_id: CTWA_DO_CONTATO,
        ad_title: "Anúncio do primeiro toque E2E",
        ad_body: "Texto do anúncio de primeiro toque.",
        ad_raw: { sourceApp: "facebook" },
        ad_captured_at: new Date(agora - 86_400_000).toISOString(),
      },
    });
    await insere("crm_leads", {
      organization_id: creds.org_id,
      pipeline_id: funilId,
      stage_id: etapaId,
      contact_id: contato3,
      title: T_DO_CONTATO,
      position_in_stage: 3000,
      source: "manual",
    });
  });

  test.afterAll(async () => {
    await limpar();
  });

  test("negócio nascido de anúncio mostra o anúncio, a rede, a mídia, o clique e as UTMs", async ({ page }) => {
    await login(page, creds.users.manager!.email);
    const { secao } = await abrirOrigem(page, T_COM_ANUNCIO);

    const bloco = secao.getByTestId("origem-do-negocio");
    await expect(bloco).toBeVisible({ timeout: 30_000 });

    const anuncio = bloco.locator('[data-origem-grupo="anuncio"]');
    await expect(anuncio).toHaveAttribute("data-origem-de", "negocio");
    await expect(anuncio).toContainText(ANUNCIO.titulo);
    await expect(anuncio).toContainText(ANUNCIO.texto);
    await expect(anuncio).toContainText("Instagram");
    await expect(anuncio).toContainText("Vídeo");
    await expect(anuncio).toContainText("ctwa_clid");
    await expect(anuncio).toContainText(CTWA_DA_MENSAGEM);
    // Dado do próprio negócio: sem o selo "Do contato".
    await expect(secao.getByTestId("origem-do-contato")).toHaveCount(0);
    // Miniatura de host recusado: nenhuma imagem é desenhada (nada externo é buscado).
    await expect(anuncio.locator("img")).toHaveCount(0);

    const rastreio = bloco.locator('[data-origem-grupo="rastreio"]');
    await expect(rastreio).toHaveAttribute("data-origem-de", "negocio");
    await expect(rastreio).toContainText(UTMS.utm_source);
    await expect(rastreio).toContainText(UTMS.utm_medium);
    await expect(rastreio).toContainText(UTMS.utm_campaign);

    fs.mkdirSync(EVIDENCIA, { recursive: true });
    // A seção fica abaixo da dobra do painel: rolar até ela para a captura mostrar a Origem.
    await secao.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(EVIDENCIA, "01-com-anuncio.png") });
  });

  test("negócio sem origem nenhuma diz 'Origem não registrada'", async ({ page }) => {
    await login(page, creds.users.manager!.email);
    const { secao } = await abrirOrigem(page, T_SEM_ORIGEM);

    await expect(secao.getByTestId("origem-vazia")).toHaveText("Origem não registrada", { timeout: 30_000 });
    await expect(secao.getByTestId("origem-do-negocio")).toHaveCount(0);

    fs.mkdirSync(EVIDENCIA, { recursive: true });
    // A seção fica abaixo da dobra do painel: rolar até ela para a captura mostrar a Origem.
    await secao.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(EVIDENCIA, "02-sem-origem.png") });
  });

  test("negócio sem origem própria mostra a do contato, com o selo 'Do contato'", async ({ page }) => {
    await login(page, creds.users.manager!.email);
    const { secao } = await abrirOrigem(page, T_DO_CONTATO);

    const anuncio = secao.locator('[data-origem-grupo="anuncio"]');
    await expect(anuncio).toBeVisible({ timeout: 30_000 });
    await expect(anuncio).toHaveAttribute("data-origem-de", "contato");
    await expect(anuncio.getByTestId("origem-do-contato")).toHaveText("Do contato");
    await expect(anuncio).toContainText("Anúncio do primeiro toque E2E");
    await expect(anuncio).toContainText(CTWA_DO_CONTATO);
    await expect(secao.getByTestId("origem-vazia")).toHaveCount(0);

    fs.mkdirSync(EVIDENCIA, { recursive: true });
    // A seção fica abaixo da dobra do painel: rolar até ela para a captura mostrar a Origem.
    await secao.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(EVIDENCIA, "03-do-contato.png") });
  });
});
