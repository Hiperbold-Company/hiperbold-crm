---
impacto: capacidade_nova
secao: adicionado
titulo: Integrações com chave de API agora cadastram cliente sem enviar mensagem nem criar negócio
---

A conexão por chave de API (MCP) ganha a ferramenta `crm_create_contact`: cadastra um cliente novo com nome e telefone ou e-mail, sem enviar mensagem, sem abrir conversa e sem criar negócio. Serve para rotinas que copiam clientes de outro sistema para o CRM.

Se o telefone (em qualquer grafia, com ou sem o nono dígito) ou o e-mail já pertence a um contato da empresa, nada é criado e a ferramenta devolve o cadastro que já existia. Se esse contato está marcado como pessoal, a resposta diz só que ele já existe, sem devolver a ficha.

A ferramenta só grava quando a chave tem a permissão "Criar e editar contatos" marcada. O agente de IA não a recebe: cadastrar alguém a partir de uma conversa seria cadastrar outra pessoa com o que ele ouviu.
