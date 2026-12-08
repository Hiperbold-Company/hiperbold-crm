# Campanha com imagem (2.10.3): a imagem volta ao reabrir

Prova pela tela de 04/12/2026, contra a `main` em `571907050f` (merge da 2.10.3), servidor
`next dev` no homolog e banco de desenvolvimento atualizado pelo `baseline.sql` da mesma main.
Conta de teste `campanha-prova-admin@exemplo.test`, administradora da organização de teste
"E2E Test Org". Navegador Chromium do homolog dirigido por Playwright (`prova.mjs`, nesta pasta).

## O que foi feito, como uma pessoa faria

1. Nova campanha pelo número não oficial: nome, número, base legal "Consentimento", público
   "Com negócio no funil: Pedidos", texto com `{{primeiro_nome}}` e uma imagem PNG.
   A prévia "Como a pessoa vai ver" mostra a imagem e o texto com o nome de exemplo:
   `p01-nova-com-imagem-e-previa.png`.
2. "Salvar rascunho": o POST cria a campanha (201), a imagem sobe e o PATCH a liga (200).
   A tela vai para o detalhe, sem o aviso de imagem que falhou, e o detalhe mostra a imagem
   na prévia: `p02-detalhe-depois-de-salvar.png`.
3. Reabrir a edição: a imagem está na caixa e na prévia, carregada:
   `p03-edicao-reaberta-com-imagem.png`.
4. Recarregar a página da edição: a imagem continua: `p04-edicao-recarregada.png`.

## Saída do roteiro

```json
{
  "previaNaCriacao": 1,
  "post": 201,
  "patch": 200,
  "erroImagemNaUrl": false,
  "imagemNoDetalhe": 2,
  "previaAoReabrir": 1,
  "imagemCarregadaAoReabrir": true,
  "previaDepoisDeRecarregar": 1,
  "erros": []
}
```

## O que esta prova não cobre

- Envio real da campanha com imagem a um WhatsApp (nada sai do banco de desenvolvimento).
- Campanha pelo número oficial com modelo de cabeçalho de imagem: o banco de desenvolvimento
  não tem número oficial conectado.
