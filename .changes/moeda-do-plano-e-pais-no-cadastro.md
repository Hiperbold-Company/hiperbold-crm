---
impacto: capacidade_nova
secao: adicionado
titulo: País nas boas-vindas e preço do plano na moeda da cobrança
---

O onboarding pergunta o país da empresa, já marcado com o palpite do cadastro: no
primeiro passo das boas-vindas e, quando a instalação cobra antes de configurar,
no passo de pagamento, antes da escolha do plano. Ele define a moeda da
assinatura: Estados Unidos assina pela Stripe, em dólar; os demais países, pelo
Asaas, em real. No passo de pagamento, trocar o país recarrega os planos no
provedor certo, e quem paga pela Stripe volta ao onboarding com o pagamento em
confirmação. Empresa com assinatura ativa, período pago em vigor ou cobrança em
aberto não troca de país: a tela orienta cancelar a assinatura atual, trocar o
país e assinar de novo na moeda nova.

No painel da plataforma, a aba Plano de cada empresa mostra o preço dos planos na
moeda em que ela é cobrada, com uma linha que diz o motivo e um atalho para os
dados da empresa. Plano sem preço em dólar aparece como "sem preço em dólar".
Editar os dados de uma empresa pelo painel da plataforma passa a respeitar a mesma
trava de troca de país da tela da empresa.
