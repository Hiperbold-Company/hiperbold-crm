---
impacto: nada_mudou
secao: corrigido
titulo: Checkout da Stripe aberto impede trocar o país sem antes ser encerrado
---

O pagamento da Stripe fica disponível por cerca de 30 a 40 minutos depois que a empresa abre o checkout. Antes, nesse intervalo, dava para voltar, trocar o país para Brasil, pagar o Pix e ainda concluir a Stripe em outra aba, pagando duas vezes. Agora o CRM registra cada checkout da Stripe aberto. Ao trocar o país, ele encerra esse checkout na Stripe antes de seguir. Se não conseguir encerrar (o checkout já foi pago ou a Stripe não respondeu), a troca é recusada com o mesmo aviso de assinatura ativa. Clicar em "Assinar" de novo pela Stripe continua funcionando.
