// Prova pela tela do assistente "Nova campanha" em 5 passos.
import { abrir, BASE, fechar } from "./pw.mjs";
import { mkdirSync } from "node:fs";
const EV = "/Users/filipeoliveira/projects/hiperbold-crm/.claude/worktrees/campanha-assistente/evidence/campanha-assistente-em-passos/";
mkdirSync(EV, { recursive: true });
const out = { observacoes: [] };
const obs = (s) => { out.observacoes.push(s); };
const shot = async (page, nome) => { await page.screenshot({ path: `${EV}${nome}.png`, fullPage: false }); console.error("print:", nome); };
const { page } = await abrir();
const erros = [];
page.on("pageerror", (e) => erros.push("pageerror: " + String(e)));
page.on("console", (m) => { if (m.type() === "error") erros.push("console: " + m.text().slice(0, 300)); });
const passoVisivel = (n) => page.locator(`section[data-passo="${n}"]:not([hidden])`);
const continuar = async () => {
  const b = page.getByRole("button", { name: /^Continuar$/ });
  await b.click();
};

// 1) gaveta
await page.goto(`${BASE}/app/campaigns/new`, { waitUntil: "domcontentloaded" });
const gaveta = page.locator('[data-rd-campanha*="assistente"]').first();
await page.getByText("Nova campanha").first().waitFor({ timeout: 120000 });
await page.waitForTimeout(1500);
const dlg = page.getByRole("dialog").first();
await dlg.waitFor();
out.larguraDaGaveta = await dlg.evaluate((e) => e.getBoundingClientRect().width);
out.passos = await page.locator('ol[aria-label="Passos da campanha"] > li').count();
out.nomesDosPassos = await page.locator('ol[aria-label="Passos da campanha"] > li').allInnerTexts();
await shot(page, "a01-gaveta-aberta");

// 2) passo 1
const cartoes = page.locator('[role="radiogroup"][aria-label="Por onde enviar"] [role="radio"]');
out.cartoesDeTipo = await cartoes.allInnerTexts();
await cartoes.filter({ hasText: "API não oficial" }).click();
await page.locator("#nome").fill("Prova assistente 04/12");
const canal = page.locator("#canal");
if (await canal.count()) {
  const opts = await canal.locator("option").allInnerTexts();
  out.opcoesDeNumero = opts;
  if (await canal.evaluate((e) => !e.value)) await canal.selectOption({ index: 1 });
  out.numeroEscolhido = await canal.evaluate((e) => e.selectedOptions[0]?.textContent);
} else obs("Seletor de número (#canal) não aparece: só há um número do tipo; ele entra sozinho.");
await shot(page, "a02-passo1-tipo-nome");
await continuar();
await passoVisivel(2).waitFor();

// 3) passo 2 lista
await page.getByRole("radio", { name: "Uma lista que eu escolho" }).click();
await page.locator("#busca-contato").waitFor();
const itens = page.getByRole("list", { name: "Contatos encontrados" }).locator("li");
await itens.first().waitFor({ timeout: 60000 }).catch(() => {});
out.contatosListados = await itens.count();
if (out.contatosListados >= 2) {
  await itens.nth(0).locator("label").click();
  await itens.nth(1).locator("label").click();
} else obs("Menos de 2 contatos listados na busca.");
await page.waitForFunction(() => /Cerca de \d+ pessoas? vão? receber|Cerca de 1 pessoa/.test(document.body.innerText), null, { timeout: 60000 }).catch(() => {});
out.escolhidos = await page.getByTestId("contagem-dos-escolhidos").innerText().catch(() => null);
out.contagem = await page.locator('[data-rd-campanha="publico-contagem"], [data-rd-campanha*="publico-contagem"]').first().innerText().catch(() => null);
await shot(page, "a03-passo2-lista-2-contatos");
const botaoContinuar = page.getByRole("button", { name: /Continuar|Contando/ });
await page.getByRole("button", { name: /^Continuar$/ }).waitFor({ timeout: 30000 });
await continuar();
await passoVisivel(3).waitFor();

// 4) passo 3 mensagem
const texto = page.getByLabel("Texto da mensagem");
await texto.fill("Olá {{primeiro_nome}}, prova do assistente em passos.");
await page.getByLabel("Escolher imagem").setInputFiles("imagem-teste.png");
const img = page.getByTestId("previa-imagem");
await img.waitFor({ timeout: 60000 });
await page.waitForTimeout(800);
const previa = await page.getByTestId("previa-da-mensagem").boundingBox();
const ti = await img.boundingBox();
const tt = await page.getByTestId("previa-texto").boundingBox();
out.imagemAcimaDoTexto = !!(ti && tt && ti.y < tt.y);
out.topImagemETexto = { imagem: ti?.y, texto: tt?.y };
out.textoDaPrevia = await page.getByTestId("previa-texto").innerText();
out.contador = await page.getByTestId("contador-da-legenda").innerText().catch(() => null);
await shot(page, "a04-passo3-mensagem-com-imagem");
// 1100 caracteres
await texto.fill("x".repeat(1100));
await page.waitForTimeout(500);
out.contadorCom1100 = await page.getByTestId("contador-da-legenda").innerText().catch(() => null);
out.erroCom1100 = await page.locator("#legenda-erro").innerText().catch(() => null);
await continuar();
await page.waitForTimeout(800);
out.bloqueioCom1100 = await passoVisivel(3).count() === 1;
out.erroAposContinuar = await page.locator('[data-erro-do-passo], [role="alert"]').allInnerTexts();
await shot(page, "a04b-passo3-1100-caracteres-bloqueado");
await texto.fill("Olá {{primeiro_nome}}, prova do assistente em passos.");
await page.waitForTimeout(500);
out.contadorDepoisDeVoltar = await page.getByTestId("contador-da-legenda").innerText().catch(() => null);
await shot(page, "a04c-passo3-texto-curto-de-novo");
await continuar();
await passoVisivel(4).waitFor();

// 5) passo 4 agendar
await page.getByRole("radio", { name: "Agendar" }).click();
const amanha = new Date(Date.now() + 86400000);
const iso = `${amanha.getFullYear()}-${String(amanha.getMonth() + 1).padStart(2, "0")}-${String(amanha.getDate()).padStart(2, "0")}`;
await page.locator("#quando-data").fill(iso);
await page.locator("#quando-hora").fill("10:00");
await page.waitForTimeout(1500);
out.dataAgendada = iso;
out.passo4Texto = (await passoVisivel(4).innerText()).replace(/\n+/g, " | ");
out.avisoDaJanela = await passoVisivel(4).locator('[data-rd-campanha="janela"]').innerText().catch(() => null);
out.previsao = await passoVisivel(4).locator('[data-rd-campanha="previsao"]').first().innerText().catch(() => null);
await shot(page, "a05-passo4-agendar-amanha-10h");
await continuar();
await passoVisivel(5).waitFor();

// 6) revisar
await page.waitForTimeout(800);
out.revisao = (await passoVisivel(5).innerText()).replace(/\n+/g, " | ");
await shot(page, "a06-passo5-revisar");
const resp = page.waitForResponse((r) => /\/api\/v1\/campaigns$/.test(new URL(r.url()).pathname) && r.request().method() === "POST", { timeout: 90000 }).catch(() => null);
await page.getByRole("button", { name: "Preparar e agendar" }).click();
const r = await resp; out.post = r ? r.status() : null;
await page.waitForURL((u) => /\/app\/campaigns\/[0-9a-f-]{36}/.test(u.pathname), { timeout: 150000 }).catch(() => obs("Não foi ao detalhe em 150s; url: " + page.url()));
await page.waitForLoadState("networkidle").catch(() => {});
await page.waitForTimeout(3000);
out.urlDepois = new URL(page.url()).pathname;
const corpo = await page.locator("main").innerText().catch(() => page.innerText("body"));
out.detalheTexto = corpo.replace(/\n+/g, " | ").slice(0, 900);
out.agendadaPara = (corpo.match(/Agendada para[^\n]*/) || [null])[0];
out.statusNoDetalhe = (corpo.match(/\b(Agendada|Rascunho|Preparando|Em andamento|Pausada)\b/) || [null])[0];
out.imagemNoDetalhe = await page.locator("img").evaluateAll((imgs) => imgs.filter((i) => i.naturalWidth > 0 && /campaign|storage|blob|sign/i.test(i.src)).length);
await shot(page, "a07-detalhe-da-campanha");

// 7) celular
await page.setViewportSize({ width: 375, height: 812 });
await page.goto(`${BASE}/app/campaigns/new`, { waitUntil: "domcontentloaded" });
await page.getByRole("dialog").first().waitFor({ timeout: 120000 });
await page.waitForTimeout(2000);
out.celular = await page.getByRole("dialog").first().evaluate((e) => ({ largura: e.getBoundingClientRect().width, rolagemHorizontal: document.documentElement.scrollWidth > innerWidth }));
await shot(page, "a08-celular-passo1");

out.erros = erros;
console.log(JSON.stringify(out, null, 2));
await fechar();
