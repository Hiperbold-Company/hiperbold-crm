// Prova pela tela da 2.10.3: criar com imagem → salvar → reabrir → a imagem continua (item 11).
import { abrir, print, fechar, BASE } from "./pw.mjs";
const out = {};
const { page } = await abrir();
const erros = [];
page.on("pageerror", (e) => erros.push(String(e)));

// 1) Nova campanha com imagem
await page.goto(`${BASE}/app/campaigns/new`, { waitUntil: "networkidle" });
await page.getByTestId("formulario-da-campanha").waitFor();
const nome = `Prova 2.10.3 imagem ${Date.now()}`;
await page.locator("#nome").fill(nome);
await page.locator("#canal").selectOption({ index: 2 });
await page.getByLabel(/Consentimento/).check();
await page.locator("#pub-funil").selectOption({ label: "Pedidos" });
await page.getByLabel("Texto da mensagem").fill("Olá {{primeiro_nome}}, prova da campanha com imagem.");
await page.getByLabel("Escolher imagem").setInputFiles("imagem-teste.png");
await page.getByTestId("previa-imagem").waitFor();
out.previaNaCriacao = await page.getByTestId("previa-imagem").count();
await print(page, "p01-nova-com-imagem-e-previa");

const respPost = page.waitForResponse((r) => /\/api\/v1\/campaigns$/.test(new URL(r.url()).pathname) && r.request().method() === "POST");
const respPatch = page.waitForResponse((r) => /\/api\/v1\/campaigns\/[^/]+$/.test(new URL(r.url()).pathname) && r.request().method() === "PATCH", { timeout: 90000 }).catch(() => null);
await page.getByRole("button", { name: "Salvar rascunho" }).click();
out.post = (await respPost).status();
const p = await respPatch; out.patch = p ? p.status() : null;
await page.waitForURL((u) => /\/app\/campaigns\/[0-9a-f-]{36}/.test(u.pathname), { timeout: 90000 });
await page.waitForLoadState("networkidle");
out.urlDepois = new URL(page.url()).pathname;
const id = out.urlDepois.match(/[0-9a-f-]{36}/)[0];
out.erroImagemNaUrl = page.url().includes("erro_imagem");
await page.waitForTimeout(1500);
out.imagemNoDetalhe = await page.locator("img").evaluateAll((imgs) => imgs.filter((i) => i.naturalWidth > 0 && /campaign|storage|blob|sign/i.test(i.src)).length);
await print(page, "p02-detalhe-depois-de-salvar");

// 2) Reabrir a edição: a imagem tem de estar lá
await page.goto(`${BASE}/app/campaigns/${id}/edit`, { waitUntil: "networkidle" });
await page.getByTestId("formulario-da-campanha").waitFor();
await page.getByTestId("previa-imagem").waitFor({ timeout: 30000 }).catch(() => {});
out.previaAoReabrir = await page.getByTestId("previa-imagem").count();
out.imagemCarregadaAoReabrir = await page.getByTestId("previa-imagem").evaluate((i) => i.complete && i.naturalWidth > 0).catch(() => false);
await print(page, "p03-edicao-reaberta-com-imagem");

// 3) Recarregar de novo (sessão nova da página)
await page.reload({ waitUntil: "networkidle" });
await page.getByTestId("previa-imagem").waitFor({ timeout: 30000 }).catch(() => {});
out.previaDepoisDeRecarregar = await page.getByTestId("previa-imagem").count();
await print(page, "p04-edicao-recarregada");
out.id = id; out.erros = erros;
console.log(JSON.stringify(out, null, 2));
await fechar();
