# Link de pagamento da empresa (migration 1266)

Provado com Playwright numa empresa de teste dos EUA, no banco de desenvolvimento, com uma chave de teste falsa da Stripe.

- `admin.png`: aba Plano no painel da plataforma, logo depois de gerar (endereço borrado, com o botão de copiar) e depois de recarregar ("Link ativo desde", sem mostrar o endereço).
- `visitante.png`: quem abre sem login, a 375 px: empresa, plano e valor; a volta quando a Stripe recusa; e o link revogado.

Não provado aqui: a ida ao Checkout real da Stripe e a ativação pelo webhook.
