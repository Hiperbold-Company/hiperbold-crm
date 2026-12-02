---
impacto: nada_mudou
secao: corrigido
titulo: O anexo enviado chega ao WhatsApp com o nome original do arquivo
---

Um documento anexado no Inbox chegava ao cliente com um nome interno aleatório (como `out-3f9a2b.pdf`) em vez do nome escolhido por quem enviou. Agora o nome original vai ao WhatsApp e aparece também no balão da conversa e no download. O mesmo vale para o documento encaminhado para outra conversa e para o botão de repetir um envio que falhou. Pela API, o envio aceita o campo opcional `media_filename`, e a rota de upload passa a devolvê-lo. Documentos que o próprio CRM envia por link (como a proposta em PDF) deixam de chegar com o nome `file`. Os anexos recebidos já guardavam o nome original. Não é preciso mudar nada para atualizar.
