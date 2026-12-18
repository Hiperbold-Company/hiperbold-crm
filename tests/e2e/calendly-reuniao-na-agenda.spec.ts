import { randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";

import { test, expect, type APIRequestContext, type Page } from "./helpers/test";
import { aguardarGradeHidratada, irParaASemanaDoCompromisso } from "./helpers/agenda-semana-integra";
import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";
import { assinarComoOCalendly } from "../../lib/calendly/assinatura";
import { encryptWebhookSecret } from "../../lib/webhooks/secrets";

/**
 * O MÓDULO CALENDLY, PROVADO PELA TELA — da reunião marcada lá até a Agenda daqui.
 *
 * ─── O que esta spec prova ───────────────────────────────────────────────────
 * Um cliente americano marca no Calendly. O aviso (`invitee.created`, assinado
 * como o Calendly assina) chega ao webhook da empresa, e quem opera o CRM, SÓ
 * PELA TELA, tem de ver:
 *   1. Integrações › Calendly: a conta conectada;
 *   2. Agenda: a reunião no dia e na hora que o cliente escolheu;
 *   3. o detalhe: "Veio do Calendly", o link da videochamada, e NENHUM botão de
 *      cancelar (cancelar e remarcar se fazem no Calendly);
 *   4. o negócio aberto do contato: a atividade "Agendamento marcado";
 *   5. depois do `invitee.canceled`: a reunião aparece cancelada;
 *   6. assinatura inválida: 401, e nada é gravado.
 *
 * ─── Por que o webhook entra por `request` e o resto pela tela ───────────────
 * O Calendly é de fora: não há como fazê-lo chamar o servidor de teste. O POST é
 * a porta de entrada real (mesma rota, mesma assinatura HMAC, mesma cifra da
 * chave); tudo o que o operador vê é dirigido pelo navegador. `curl` sozinho não
 * provaria nada do que importa aqui.
 *
 * ─── Seed ────────────────────────────────────────────────────────────────────
 * Empresa própria, com o recurso ligado em `settings.calendly.enabled`, uma
 * integração `healthy` com a chave de assinatura cifrada pelo banco
 * (`fn_encrypt_oauth`, a mesma cifra que a rota decifra), um tipo de reunião, um
 * contato com e-mail e um negócio aberto dele. Tudo apagado no fim.
 *
 * Capturas em `evidence/calendly/` (citadas no README.md da pasta).
 */
const credenciais = credenciaisSupabaseDeTeste();
const db = createClient(credenciais.url, credenciais.serviceRole, { auth: { persistSession: false } });

const FUSO = "America/New_York";
const ESPERA = 60_000;
const SENHA = `Local-${randomUUID()}!`;
const SUFIXO = randomUUID().slice(0, 8);
const CHAVE_DE_ASSINATURA = randomBytes(24).toString("hex");
const TOKEN_DO_CAMINHO = randomBytes(24).toString("hex");
const EMAIL_DO_CONTATO = `comprador-${SUFIXO}@cliente.test`;
const NOME_DO_CONTATO = `Alex Johnson ${SUFIXO}`;
const URL_DA_VIDEOCHAMADA = `https://meet.google.com/e2e-${SUFIXO}-abc`;
const EVIDENCIA = "evidence/calendly";

test.use({ timezoneId: FUSO, viewport: { width: 1440, height: 1000 } });
test.describe.configure({ timeout: 240_000 });

let userId = "";
let emailDoDono = "";
let orgId = "";
let funilId = "";
let negocioId = "";
let tipoId = "";

const ref = (coisa: string) => `https://api.calendly.com/scheduled_events/E-${SUFIXO}/${coisa}/I-${SUFIXO}`;
const CONVIDADO = ref("invitees");
const REUNIAO = `https://api.calendly.com/scheduled_events/E-${SUFIXO}`;

async function inserir(tabela: string, valor: Record<string, unknown>): Promise<string> {
  const { data, error } = await db.from(tabela).insert(valor).select("id").single();
  if (error) throw error;
  return (data as { id: string }).id;
}

/** O instante UTC em que, em `fuso`, o relógio marca `hora`:00 daqui a `dias` dias. */
function instanteNoFuso(dias: number, hora: number, fuso: string): Date {
  const alvo = new Date(Date.now() + dias * 86_400_000);
  const partes = (d: Date) =>
    Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: fuso,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
        .formatToParts(d)
        .map((p) => [p.type, Number(p.value)]),
    ) as Record<"year" | "month" | "day" | "hour" | "minute", number>;
  const dia = partes(alvo);
  // Palpite em UTC, corrigido pela diferença que o fuso mostra (duas passadas cobrem a virada de horário de verão).
  let palpite = Date.UTC(dia.year, dia.month - 1, dia.day, hora, 0, 0);
  for (let i = 0; i < 2; i++) {
    const visto = partes(new Date(palpite));
    const diferenca =
      Date.UTC(dia.year, dia.month - 1, dia.day, hora, 0) -
      Date.UTC(visto.year, visto.month - 1, visto.day, visto.hour, visto.minute);
    palpite += diferenca;
  }
  return new Date(palpite);
}

const INICIO = instanteNoFuso(1, 15, FUSO);
const FIM = new Date(INICIO.getTime() + 30 * 60_000);

function aviso(evento: "invitee.created" | "invitee.canceled", extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    event: evento,
    created_at: new Date().toISOString(),
    payload: {
      uri: CONVIDADO,
      email: EMAIL_DO_CONTATO,
      name: NOME_DO_CONTATO,
      timezone: FUSO,
      text_reminder_number: null,
      questions_and_answers: [],
      cancel_url: "https://calendly.com/cancellations/e2e",
      reschedule_url: "https://calendly.com/reschedulings/e2e",
      rescheduled: false,
      old_invitee: null,
      new_invitee: null,
      scheduled_event: {
        uri: REUNIAO,
        name: "Mortgage consultation",
        start_time: INICIO.toISOString(),
        end_time: FIM.toISOString(),
        location: { type: "google_conference", join_url: URL_DA_VIDEOCHAMADA },
        event_memberships: [{ user_email: emailDoDono }],
      },
      ...extra,
    },
  });
}

/** Posta como o Calendly posta: corpo cru + cabeçalho `Calendly-Webhook-Signature`. */
async function enviar(request: APIRequestContext, corpo: string, chave: string, cabecalho?: string) {
  const t = Math.floor(Date.now() / 1000);
  return request.post(`/api/v1/webhooks/calendly/${TOKEN_DO_CAMINHO}`, {
    headers: {
      "content-type": "application/json",
      ...(cabecalho === "" ? {} : { "calendly-webhook-signature": cabecalho ?? assinarComoOCalendly(corpo, chave, t) }),
    },
    data: corpo,
  });
}

async function reunioesDoCalendly(ref: string): Promise<Array<{ id: string; status: string; source: string; contact_id: string | null }>> {
  const { data, error } = await db
    .from("calendar_appointments")
    .select("id, status, source, contact_id")
    .eq("organization_id", orgId)
    .eq("source", "calendly")
    .eq("external_ref", ref);
  if (error) throw error;
  return (data ?? []) as Array<{ id: string; status: string; source: string; contact_id: string | null }>;
}

async function entrar(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel(/e-?mail/i).fill(emailDoDono);
  await page.getByLabel(/senha/i).fill(SENHA);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/app(?:\/|$)/, { timeout: ESPERA });
}

/** Abre a Agenda, vai até a semana da reunião e devolve o cartão dela na grade. */
async function cartaoNaAgenda(page: Page, appointmentId: string) {
  await page.goto("/app/agenda");
  await expect(page.getByTestId("tela-agenda")).toBeVisible({ timeout: ESPERA });
  await aguardarGradeHidratada(page);
  await irParaASemanaDoCompromisso(page, INICIO.toISOString());
  const cartao = page.getByTestId(`agendamento-${appointmentId}`);
  await expect(cartao, "a reunião do Calendly não apareceu na grade da Agenda").toBeVisible({ timeout: 30_000 });
  return cartao;
}

test.beforeAll(async () => {
  emailDoDono = `calendly-${SUFIXO}@invariant.test`;
  const { data, error } = await db.auth.admin.createUser({ email: emailDoDono, password: SENHA, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("usuário não nasceu");
  userId = data.user.id;

  orgId = await inserir("organizations", {
    slug: `calendly-${SUFIXO}`,
    legal_name: `Just Mortgage ${SUFIXO}`,
    display_name: `Just Mortgage ${SUFIXO}`,
    timezone: FUSO,
    onboarded_at: new Date().toISOString(),
    // O RECURSO OPCIONAL: desligado por padrão, só `enabled: true` liga.
    settings: { calendly: { enabled: true } },
  });
  const vinculo = await db.from("user_organizations").insert({
    organization_id: orgId,
    user_id: userId,
    role: "admin",
    accepted_at: new Date().toISOString(),
  });
  if (vinculo.error) throw vinculo.error;

  tipoId = await inserir("calendar_event_types", {
    organization_id: orgId,
    name: `Consulta Calendly ${SUFIXO}`,
    slug: `consulta-calendly-${SUFIXO}`,
    duration_minutes: 30,
    minimum_notice_minutes: 0,
    booking_window_days: 90,
    default_owner_user_id: userId,
    is_active: true,
  });

  // A empresa nova já nasce com um funil padrão (e o banco só aceita um):
  // o negócio entra nele, na primeira etapa.
  const funil = await db
    .from("crm_pipelines")
    .select("id")
    .eq("organization_id", orgId)
    .eq("is_default", true)
    .maybeSingle();
  if (funil.error) throw funil.error;
  if (funil.data) {
    funilId = funil.data.id as string;
  } else {
    funilId = await inserir("crm_pipelines", {
      organization_id: orgId,
      name: `Vendas ${SUFIXO}`,
      slug: `vendas-${SUFIXO}`,
      is_default: true,
    });
  }
  const primeira = await db
    .from("crm_stages")
    .select("id")
    .eq("pipeline_id", funilId)
    .order("position", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (primeira.error) throw primeira.error;
  const etapa = primeira.data
    ? (primeira.data.id as string)
    : await inserir("crm_stages", {
        organization_id: orgId,
        pipeline_id: funilId,
        name: "Novo",
        slug: "novo",
        position: 1,
      });
  const contato = await inserir("contacts", {
    organization_id: orgId,
    name: NOME_DO_CONTATO,
    email: EMAIL_DO_CONTATO,
  });
  negocioId = await inserir("crm_leads", {
    organization_id: orgId,
    pipeline_id: funilId,
    stage_id: etapa,
    contact_id: contato,
    title: NOME_DO_CONTATO,
  });

  // A integração: chave de assinatura e token de acesso cifrados PELO BANCO.
  const chaveCifrada = await encryptWebhookSecret(db, CHAVE_DE_ASSINATURA);
  const tokenCifrado = await encryptWebhookSecret(db, `pat-${SUFIXO}`);
  if (!chaveCifrada || !tokenCifrado) {
    throw new Error("fn_encrypt_oauth sem chave (GUC app.nuvemshop_oauth_key) — o ambiente de teste não cifra segredo");
  }
  await inserir("tenant_integrations", {
    organization_id: orgId,
    provider: "calendly",
    status: "healthy",
    webhook_path_token: TOKEN_DO_CAMINHO,
    webhook_secret_encrypted: chaveCifrada,
    oauth_access_token_encrypted: tokenCifrado,
    store_metadata: {
      calendly_user_uri: "https://api.calendly.com/users/U-E2E",
      calendly_org_uri: "https://api.calendly.com/organizations/O-E2E",
      calendly_email: emailDoDono,
      webhook_uri: null,
      event_type_id: tipoId,
      owner_user_id: userId,
      etapa_ao_agendar_id: null,
      etapa_ao_cancelar_id: null,
      importadas: 0,
    },
  });
});

test.afterAll(async () => {
  if (orgId) await db.from("organizations").delete().eq("id", orgId);
  if (userId) await db.auth.admin.deleteUser(userId);
});

test("a reunião marcada no Calendly aparece na Agenda e no negócio, e o cancelamento chega", async ({ page, request }) => {
  await entrar(page);

  // ---- 0. a porta de entrada: assinatura inválida é 401 e não grava nada ----
  await test.step("assinatura inválida → 401, sem reunião", async () => {
    const corpo = aviso("invitee.created");
    const outraRef = ref("invitees-intruso");
    const intruso = corpo.replace(CONVIDADO, outraRef);

    const chaveErrada = await enviar(request, intruso, "chave-que-nao-e-a-da-empresa");
    expect(chaveErrada.status(), "assinatura com a chave errada tem de ser recusada").toBe(401);

    const semCabecalho = await enviar(request, intruso, CHAVE_DE_ASSINATURA, "");
    expect(semCabecalho.status(), "sem o cabeçalho de assinatura tem de ser recusado").toBe(401);

    const velha = await enviar(
      request,
      intruso,
      CHAVE_DE_ASSINATURA,
      assinarComoOCalendly(intruso, CHAVE_DE_ASSINATURA, Math.floor(Date.now() / 1000) - 3_600),
    );
    expect(velha.status(), "assinatura fora da janela de 180 s tem de ser recusada").toBe(401);

    expect(await reunioesDoCalendly(outraRef), "aviso recusado não pode criar reunião").toHaveLength(0);
  });

  // ---- 1. o aviso assinado de verdade ----
  const criado = await enviar(request, aviso("invitee.created"), CHAVE_DE_ASSINATURA);
  expect(criado.status(), await criado.text()).toBe(200);
  const corpoCriado = (await criado.json()) as { data: { accepted: boolean; acao?: string } };
  expect(corpoCriado.data, "o webhook aceitou mas não criou").toMatchObject({ accepted: true, acao: "criada" });

  const linhas = await reunioesDoCalendly(CONVIDADO);
  expect(linhas, "o aviso tinha de gerar UMA reunião de origem calendly").toHaveLength(1);
  const reuniao = linhas[0]!;
  expect(reuniao.status).toBe("confirmed");

  // O Calendly reentrega: a segunda vez não duplica nada.
  const reentrega = await enviar(request, aviso("invitee.created"), CHAVE_DE_ASSINATURA);
  expect(reentrega.status()).toBe(200);
  expect(await reunioesDoCalendly(CONVIDADO), "reentrega do mesmo aviso não pode duplicar").toHaveLength(1);

  // ---- 2. Integrações › Calendly mostra conectado ----
  await test.step("Integrações › Calendly: conectado", async () => {
    await page.goto("/app/integrations/calendly");
    await expect(page.getByRole("heading", { name: "Calendly", exact: true })).toBeVisible({ timeout: ESPERA });
    await expect(page.getByText(/^\s*Conectado/).first(), "a integração healthy não aparece como conectada").toBeVisible();
    await expect(page.getByTestId("calendly-conta")).toContainText(emailDoDono);
    await expect(page.getByTestId("calendly-desconectar")).toBeVisible();
    await page.screenshot({ path: `${EVIDENCIA}/01-integracao-conectada.png`, fullPage: false });
  });

  // ---- 3. a Agenda mostra a reunião no dia e na hora ----
  await test.step("Agenda: a reunião no dia e na hora do cliente", async () => {
    const cartao = await cartaoNaAgenda(page, reuniao.id);
    await expect(cartao).toHaveAttribute("data-origem", "calendly");
    await expect(cartao).toHaveAttribute("data-situacao", "confirmed");
    // O rótulo do cartão leva "HH:mm às HH:mm": 15:00 no fuso da empresa.
    await expect(cartao, "a reunião caiu em outra hora na grade").toHaveAttribute("aria-label", /15:00 .* 15:30/);
    await cartao.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${EVIDENCIA}/02-agenda-reuniao-no-dia.png`, fullPage: false });

    // ---- 4. o detalhe: origem, link, e nada de cancelar ----
    await cartao.click();
    const origem = page.getByTestId("compromisso-veio-do-calendly");
    await expect(origem).toBeVisible({ timeout: ESPERA });
    await expect(origem).toContainText("Veio do Calendly");
    await expect(page.getByTestId("compromisso-horario")).toBeVisible();
    await expect(page.getByText("Agendado", { exact: true })).toBeVisible();

    // O link da videochamada que o cliente recebeu no Calendly.
    await expect(
      page.getByText(URL_DA_VIDEOCHAMADA).first(),
      "o detalhe da reunião não mostra o link da videochamada do Calendly",
    ).toBeVisible();

    // Os controles da mesma seção existem (a prova abaixo não é vazia)...
    await expect(page.getByRole("button", { name: "Lembrar em uma hora" })).toBeVisible();
    // ...e cancelar daqui não existe: cancela-se no Calendly.
    await expect(page.getByRole("button", { name: "Cancelar agendamento" })).toHaveCount(0);
    await expect(page.getByText("Motivo do cancelamento")).toHaveCount(0);
    await page.screenshot({ path: `${EVIDENCIA}/03-detalhe-veio-do-calendly.png`, fullPage: false });
    await page.keyboard.press("Escape");
  });

  // ---- 5. o negócio do contato mostra a reunião na linha do tempo ----
  await test.step("negócio do contato: atividade da reunião", async () => {
    await page.goto(`/app/pipelines/${funilId}?lead=${negocioId}`);
    await expect(
      page.getByText("Agendamento marcado").first(),
      "o negócio aberto do contato não registrou a reunião do Calendly",
    ).toBeVisible({ timeout: ESPERA });
    await page.screenshot({ path: `${EVIDENCIA}/04-negocio-com-a-reuniao.png`, fullPage: false });
  });

  // ---- 6. o cancelamento no Calendly chega ----
  await test.step("invitee.canceled: a reunião aparece cancelada", async () => {
    const cancelado = await enviar(
      request,
      aviso("invitee.canceled", { cancellation: { reason: "Cliente desistiu", canceler_type: "invitee" } }),
      CHAVE_DE_ASSINATURA,
    );
    expect(cancelado.status(), await cancelado.text()).toBe(200);
    expect(((await cancelado.json()) as { data: { acao?: string } }).data.acao).toBe("cancelada");
    expect((await reunioesDoCalendly(CONVIDADO))[0]!.status).toBe("cancelled");

    // A grade mostra só o que está de pé: cancelada, a reunião SAI dela e vai
    // para a aba "Cancelados" do histórico (mesma regra das reuniões do CRM).
    await page.goto("/app/agenda");
    await expect(page.getByTestId("tela-agenda")).toBeVisible({ timeout: ESPERA });
    await aguardarGradeHidratada(page);
    await irParaASemanaDoCompromisso(page, INICIO.toISOString());
    await expect(
      page.getByTestId(`agendamento-${reuniao.id}`),
      "a reunião cancelada no Calendly continua de pé na grade",
    ).toHaveCount(0, { timeout: 30_000 });

    const historico = page.getByTestId("historico-da-agenda");
    await historico.scrollIntoViewIfNeeded();
    await historico.getByTestId("aba-cancelados").click();
    const linha = historico.getByTestId(`linha-${reuniao.id}`);
    await expect(linha, "a reunião cancelada não está na aba Cancelados").toBeVisible({ timeout: ESPERA });
    // Reunião do Calendly se remarca e se cancela no Calendly: sem botões aqui.
    await expect(historico.getByTestId(`cancelar-${reuniao.id}`)).toHaveCount(0);
    await expect(historico.getByTestId(`remarcar-${reuniao.id}`)).toHaveCount(0);
    await linha.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${EVIDENCIA}/05-agenda-reuniao-cancelada.png`, fullPage: false });
  });
});
