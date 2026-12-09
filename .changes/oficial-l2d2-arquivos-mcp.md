---
impacto: capacidade_nova
secao: adicionado
titulo: Quem opera o CRM pelo MCP sobe o próprio arquivo para a conversa
---

O MCP ganha a ferramenta `crm_upload_conversation_media`: ela recebe a conversa, o nome do arquivo, o tipo (PDF, PNG ou JPG) e o conteúdo em base64 — o tipo é conferido pelo próprio conteúdo do arquivo, e SVG, HTML ou arquivo com tipo trocado são recusados —, guarda o arquivo no mesmo lugar do upload do CRM e devolve o `storage_path` que o envio de mídia já aceita. Assim o assistente manda um documento que ele mesmo gerou sem precisar de link público — o arquivo deixa de ir para a internet. O limite do MCP é de 10 MB por arquivo (a rota multipart continua aceitando até 50 MB); o servidor MCP passa a aceitar corpos de até ~14 MB para comportar esse arquivo em base64, em vez dos 4 MB de antes. `crm_send_whatsapp_message` passa a aceitar `media_storage_path` e `media_filename` para enviar esse arquivo. O nome e o conteúdo do arquivo não entram no log de auditoria. Nenhuma ação necessária na VPS.

Porte do oficial: PRs #5866 e #5034 (contribuição de webtecnica).

Nova tela **Configurações › Arquivos para enviar** (gerente ou acima): a empresa cadastra o PDF, a imagem ou o vídeo MP4/3GP/MOV (vídeo até 16 MB, demais até 50 MB) que a IA pode enviar na conversa, com nome, "quando enviar" e os agentes que podem enviá-lo. Os arquivos ficam num bucket privado, separados por empresa, e cada cadastro fica registrado na auditoria. Porte do oficial: PRs #5815 e #5486 (com o schema da #4129).
