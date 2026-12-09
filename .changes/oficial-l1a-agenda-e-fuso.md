---
impacto: nada_mudou
secao: corrigido
titulo: A agenda da IA acerta datas no passado, hora repetida do horário de verão e dia completo nos horários livres
---

Quatro correções na agenda, trazidas do oficial (#5645, #5663, #5890, #5692). Data que já passou (um "09/01" dito em dezembro) deixa de voltar como "agenda cheia": a IA recebe o aviso, a data de hoje e a próxima vez que o dia chega. Na hora repetida do fim do horário de verão, o compromisso importado do Google usa a primeira ocorrência e ocupa o período todo. A trava `horario_sem_fonte` não lê mais duração ("1h30", "8h antes") como horário. Cada horário livre devolvido à IA traz o dia completo em AAAA-MM-DD, e os campos opcionais aceitam ausência com qualquer modelo. Nenhuma ação é necessária na atualização.
