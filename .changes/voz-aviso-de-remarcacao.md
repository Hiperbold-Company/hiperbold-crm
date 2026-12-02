---
impacto: capacidade_nova
secao: adicionado
titulo: O cliente recebe um aviso no WhatsApp quando a ligação remarca o compromisso dele
---

Quando o agente de voz remarca um compromisso durante a ligação, o cliente recebe no WhatsApp uma mensagem curta com o tipo de atendimento, o dia e a hora de antes e os novos, no fuso da empresa e no idioma da empresa, e a frase "Se não foi você, fale com a gente por aqui." Na ligação a pessoa é reconhecida só pelo número, e o aviso é o que deixa o dono do horário saber da mudança. O título do compromisso não vai na mensagem. A remarcação não espera pelo aviso e não é desfeita se ele não sair. O aviso sai pelo mesmo número e com as mesmas regras do lembrete do compromisso: não vai para contato bloqueado nem pessoal, respeita a janela de disparo do número e não sai quando a janela de 24 horas da API oficial está fechada, porque não há modelo aprovado para esta mensagem. Cada remarcação gera no máximo um aviso, e o registro de auditoria diz se ele saiu ou por que não saiu, sem o texto e sem o telefone. Remarcações pela tela e pelo atendimento por texto, e marcações novas pela ligação, não mudam. Nada a fazer no servidor.
