---
impacto: nada_mudou
secao: corrigido
titulo: Checkout da Stripe aberto impede trocar o país e assinar pelo Asaas ao mesmo tempo
---

O pagamento da Stripe fica disponível por cerca de 30 a 40 minutos depois que a empresa abre o checkout. Antes, nesse intervalo, dava para voltar, trocar o país para Brasil, pagar o Pix e ainda concluir a Stripe em outra aba, pagando duas vezes. Agora o CRM registra cada checkout da Stripe aberto. Ao trocar o país, ele encerra esse checkout na Stripe antes de seguir. Se a Stripe não responder, a troca espera e aparece o aviso "Há um pagamento aberto pela Stripe. Tente de novo em alguns minutos."; se o checkout já foi pago, a troca é recusada como assinatura ativa. Enquanto houver checkout da Stripe aberto, a assinatura pelo Asaas também espera. Clicar em "Assinar" de novo pela Stripe continua funcionando.
