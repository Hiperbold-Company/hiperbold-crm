---
impacto: capacidade_nova
secao: adicionado
titulo: Nos fluxos de follow-up, a condição pode perguntar se a tarefa que o próprio fluxo criou já foi concluída
---

O passo «Criar tarefa» cria uma tarefa para alguém da equipe, como «Ligar para o cliente», mas o fluxo não tinha como saber se ela tinha sido feita. Por isso a mensagem do dia 6 saía mesmo para quem já tinha recebido a ligação no dia 3.

Agora a condição tem o campo «Tarefa criada neste fluxo», com «foi concluída» ou «não foi concluída». No painel, você escolhe qual passo «Criar tarefa» ela consulta, entre os que vêm antes da condição. A resposta é conferida de novo logo antes do envio, então concluir a tarefa durante a espera já segura a mensagem. Se não há nenhum passo «Criar tarefa» antes da condição, o painel avisa que é preciso pôr um. A publicação recusa a regra que não aponta para um passo de tarefa anterior do próprio fluxo. Tarefa cancelada conta como «não foi concluída».

Quando não há tarefa para consultar (o negócio não tinha responsável e a tarefa não foi criada, ou a tarefa ou a execução foi apagada), a regra não se cumpre nem com «foi concluída» nem com «não foi concluída», e a condição segue a saída «Não». Se a saída «Não» leva a uma mensagem, ela sai mesmo sem tarefa; a publicação avisa quando o fluxo está desenhado assim. Tarefas antigas e tarefas criadas à mão não têm vínculo com fluxo nenhum.

Contribuição de @webtecnica no projeto original.
