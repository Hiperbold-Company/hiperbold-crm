---
impacto: capacidade_nova
secao: adicionado
titulo: Automações e follow-up ganham dono da carteira, hora e dia da semana, mídia da Resposta rápida e vídeo
---
Trazido do projeto oficial (PRs #5749, #5664, #5839, #5540 e #5764):

- A ação "Criar tarefa" pode atribuir a tarefa ao dono da carteira do contato. Contato sem dono: a tarefa não é criada e a execução mostra "sem dono".
- O gatilho de tempo pode ter hora e dias da semana: o aviso sai só naquela hora e nos dias marcados, no fuso da empresa. Sem hora, nada muda.
- O passo do follow-up que usa uma Resposta rápida envia também a imagem, o vídeo ou o áudio dela, e não só o texto. O áudio sai como mensagem de voz, com o texto numa mensagem antes.
- A Resposta rápida aceita um vídeo MP4 de até 16 MB.
- Quando o servidor de e-mail (SMTP) recusa, a execução da automação diz se a recusa foi do destinatário ou do remetente.
