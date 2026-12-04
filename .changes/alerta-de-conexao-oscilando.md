---
impacto: nada_mudou
secao: corrigido
titulo: Aviso de WhatsApp desconectado não dispara mais quando a conexão só oscila
---

Quando o servidor de WhatsApp alternava uma conexão entre "conectando" e "conectado", cada troca virava um aviso de "WhatsApp desconectado" e logo depois um de "WhatsApp voltou", por e-mail e na Central. Agora o estado "conectando" só vira queda quando continua na leitura seguinte do vigia (cerca de 10 minutos), e o aviso de volta só sai se o de queda tiver saído. Desconexão de verdade, conexão parada e chave recusada continuam avisando na hora. Não é preciso mudar nada à mão.
