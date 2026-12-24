---
impacto: nada_mudou
secao: corrigido
titulo: Uma falha ao consultar avisos anteriores não repete automações de aniversário, de data e de tempo parado
---

Se a consulta aos avisos já enviados falhar, o sistema tenta mais uma vez. Se falhar de novo, só aquele grupo fica sem aviso na rodada, em vez de receber a mensagem repetida. Vale para aniversário, data de um campo do negócio, tempo sem mensagem e tempo na mesma etapa; nestes dois últimos, o grupo é avaliado de novo na rodada seguinte, e um histórico longo de avisos agora é lido até o fim.
