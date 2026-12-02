---
impacto: nada_mudou
secao: corrigido
titulo: A agenda do celular não recria o contato que pediu para ser apagado
---

"Sincronizar agenda do celular" recriava o contato que tinha pedido para ser apagado (LGPD) quando o número continuava salvo no aparelho, com o número e o nome da agenda. Agora a sincronização confere, antes de gravar, quem pediu para ser apagado, e esses números são pulados e contados como ignorados no resumo. Se a conferência não responder, nada é criado naquela rodada. Contatos excluídos pela equipe sem pedido de apagamento continuam podendo voltar pela agenda. Você não precisa fazer nada.
