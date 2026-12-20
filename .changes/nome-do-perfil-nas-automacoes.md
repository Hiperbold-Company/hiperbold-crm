---
impacto: capacidade_nova
secao: corrigido
titulo: Automações usam o nome do perfil do WhatsApp quando falta o do cadastro
---

Um lead novo costuma chegar sem nome no cadastro, só com o nome do perfil do WhatsApp. O CRM já mostrava esse nome na tela, mas a variável `{{contact.name}}` das automações saía vazia, e o aviso ao atendente chegava sem o nome do lead.

Agora a variável usa o nome do cadastro e, se ele estiver vazio, o nome do perfil. As condições que verificam se o contato tem nome continuam olhando só o cadastro.

Não é preciso mudar nada para atualizar.
