---
impacto: capacidade_nova
secao: adicionado
titulo: O agente pode responder citando a mensagem do cliente, e o turno da IA ficou mais robusto
---

O agente agora consegue responder **citando** a mensagem que o cliente mandou (oficial #5826): a ferramenta de envio ganhou o campo opcional `citando`, com o rótulo curto que cada mensagem do histórico passa a trazer. A citação é opcional e nunca condição do envio: sem o campo, a mensagem sai como antes; com um rótulo que não resolve, sai solta. No WhatsApp (WAHA e UAZAPI) e no canal intermediário a resposta sai com o trecho citado; nos canais que não sabem citar (API oficial da Meta, Instagram e Messenger) o agente é avisado e reenvia sem o campo.

Também entram três correções: o clima da conversa lê a última fala da equipe antes de classificar, para não tratar um "não" a uma pergunta do agente como irritação (oficial #5677); uma foto recebida em organização sem credencial de IA falha já na primeira tentativa e avisa a Central, em vez de segurar a resposta por minutos (oficial #5865); e o áudio que só termina de ser transcrito depois da espera passa a ser respondido uma vez (oficial #5488).

Nada a configurar.
