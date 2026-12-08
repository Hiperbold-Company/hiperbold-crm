---
impacto: capacidade_nova
secao: alterado
titulo: Etiquetas passam a ficar no contato
---

Etiquetas passam a ficar no contato: o negócio mostra as do contato (somadas às
que ele já tinha) e toda etiqueta posta a partir de um negócio com contato vai para
o contato — pela tela do funil (quadro, lista e dossiê), pelo lote, pelas automações
e regras, pelo agente de IA, pelo recadastro por webhook e pelo produto apresentado
pelo assistente. Limite de 20 etiquetas por contato; o que não couber é avisado, não
some. Negócio sem contato continua com as próprias etiquetas, como antes. Uma mesma
etiqueta não inicia a mesma automação duas vezes, e etiqueta vinda de planilha
importada não dispara automação nem regra. Contato anonimizado não recebe etiqueta.
Na automação, "Alterar campo" em Negócio › Tags num negócio com contato só
acrescenta: "Substituir" acrescenta as etiquetas listadas e "Limpar" limpa só as
etiquetas próprias do negócio, sem tirar as do contato. O agente de IA só tira
etiquetas marcadas "IA aplica sozinha"; as demais ele não remove.
