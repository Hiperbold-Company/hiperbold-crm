---
impacto: capacidade_nova
secao: adicionado
titulo: Proxy de saída por número, convite de equipe pelo WhatsApp, ganho do agente de IA no desempenho e correções
---

Cada número conectado por QR pode sair por um proxy próprio (`http`, `https` ou `socks5`, com usuário e senha opcionais) ou herdar o proxy padrão da empresa, em **Conexões**; o botão **Testar proxy** prova a saída e mostra a cidade do IP. A senha fica cifrada e nunca volta para a tela. Sem proxy configurado, nada muda (portado do DeskcommCRM #5829, #5860 e #5864).

O convite de equipe também sai pelo WhatsApp de um número conectado (#5772). Em **Desempenho**, o ganho do agente de IA aparece separado do ganho do atendente, com a coluna "Com agente de IA" e o quadro por agente (#5833).

O aviso de canal mudo diz se o bloqueio é o agente pausado, a falta de agente ou o roteador inativo (#5824). "Limpar dados de teste" também apaga tarefas, capturas de webhook e ligações (#5881 e #5885). O link de convite já aceito leva direto ao app (#5877). O catálogo aceita feed XML no padrão Google Merchant (#5810). A reserva de serviço recusada diz o motivo (#5679). O calendário de tarefas abre as tarefas adicionais do dia (#5708), a edição de tarefa preserva a regra da série quando ela não é tocada (#5710) e o detalhe da auditoria traduz o título "Quem fez" (#5651).
