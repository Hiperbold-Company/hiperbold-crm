---
impacto: capacidade_nova
secao: adicionado
titulo: Automações e follow-up ganham dono da carteira, hora e dia da semana, mídia da Resposta rápida e vídeo
---
Trazido do projeto oficial (PRs #5749, #5664, #5839, #5540, #5764, #5822, #5897 e #5688):

- A ação "Criar tarefa" pode atribuir a tarefa ao dono da carteira do contato. Contato sem dono: a tarefa não é criada e a execução mostra "sem dono".
- O gatilho de tempo pode ter hora e dias da semana: o aviso sai nos dias marcados a partir daquela hora, no fuso da empresa (se a rodada daquela hora falhar, a seguinte no mesmo dia recupera, sem aviso repetido). Sem hora, nada muda.
- O passo do follow-up que usa uma Resposta rápida envia também a imagem, o vídeo ou o áudio dela, e não só o texto. O áudio sai como mensagem de voz, com o texto numa mensagem antes.
- A Resposta rápida aceita um vídeo MP4 de até 16 MB.
- Quando o servidor de e-mail (SMTP) recusa, a execução da automação diz se a recusa foi do destinatário ou do remetente.
- O passo do follow-up aceita um arquivo enviado pela própria tela (imagem, vídeo, áudio ou documento), além do link. O arquivo fica guardado de forma privada e o link é gerado só na hora do envio.
- A fila de follow-ups passa a ter páginas numeradas (20, 50 ou 100 por página), ordenação por clique valendo para a fila inteira e abre em "Em andamento".
- A automação ganha a ação "Arquivar a conversa do cliente": as conversas do cliente vão para Arquivadas e saem da Fila (a aba Todas continua mostrando tudo); a etapa do negócio não muda. Conversa que alguém da equipe está atendendo e conversa de grupo nunca são arquivadas. Se o cliente escrever de novo, a conversa volta.
