---
impacto: capacidade_nova
secao: adicionado
titulo: Link fixo de pagamento da empresa, sem login
---

Na aba Plano do painel da plataforma, o botão "Gerar link de pagamento" cria um endereço fixo do CRM (`/pagar/<código>`) ligado àquela empresa. Quem abre o link (a secretária, o atendente) vê a empresa, o plano e o valor, aceita os Termos e vai ao pagamento seguro da Stripe, sem entrar no CRM; a assinatura ativa pelo mesmo webhook do "Assinar". O link não vence: o checkout é criado na hora do clique. O endereço aparece uma vez só, com botão de copiar; depois a tela mostra "link ativo desde" e as opções "Gerar novo" (o anterior deixa de valer) e "Revogar". Empresa já em dia vê "Assinatura em dia". A página fala o idioma do país da empresa (inglês para os EUA). Por enquanto vale só para empresas cobradas pela Stripe; as do Asaas seguem assinando em Meu plano.
