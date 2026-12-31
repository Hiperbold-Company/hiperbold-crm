---
impacto: capacidade_nova
secao: adicionado
titulo: Integração muda o responsável sem passar por cima de quem já assumiu
---

Um sistema ligado ao CRM por chave de acesso agora pode dizer quem ele espera encontrar como responsável antes de trocar o responsável de uma conversa ou de um negócio. Se outra pessoa assumiu nesse meio-tempo, o CRM recusa o pedido e não grava nada. Na conversa o campo é `expected_assigned_to_user_id` (ferramenta `crm_assign_conversation`); no negócio, `expected_owner_user_id` (`PATCH /api/v1/leads/{id}` e ferramenta `crm_update_lead`).

A listagem de negócios para integrações (`crm_list_leads`) também ganhou o filtro por contato (`contact_id`). Os campos são opcionais: quem não os envia continua com o comportamento de antes, e não é preciso mudar nada para atualizar.
