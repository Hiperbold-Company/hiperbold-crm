---
impacto: capacidade_nova
secao: adicionado
titulo: A regra consegue mover o card para uma etapa de perda informando o motivo, e a aba Atividade mostra a recusa real
---

Em Webhooks e regras antigas, a ação de mover o card ganha o campo "Motivo da perda", pedido só quando a etapa de destino fecha o negócio como perdido. Os motivos são os mesmos da lista de motivos de perda da empresa. Uma regra nova (ou uma regra cujas ações forem regravadas) que aponte para etapa de perda sem motivo é recusada ao salvar. Regras antigas nessa situação continuam sem mover o card, como já acontecia, e a aba Atividade agora diz o porquê em vez de "erro interno".
