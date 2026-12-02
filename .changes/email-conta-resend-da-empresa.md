---
impacto: capacidade_nova
secao: adicionado
titulo: Conta de e-mail da empresa (Resend) e conferência do domínio de envio
---
Em Configurações › Organização, quem administra a empresa pode conectar a própria conta Resend com um endereço do domínio verificado nela. Com a conta conectada, a ação de automação "Enviar e-mail" passa a sair pelo domínio da empresa; sem conta, continua saindo pelo e-mail do sistema, como antes. A chave fica guardada cifrada e nunca volta à tela, que mostra só os quatro últimos caracteres.

O cartão "Domínio de envio" consulta na conta conectada os registros que a Resend espera (inclusive Return-Path personalizado e CNAME) e compara com o DNS publicado, apontando o que está ausente, diferente ou precisa de atenção, além do DMARC. Os e-mails do sistema (convites, recuperação de senha, LGPD) e as cadências de e-mail continuam pelo e-mail da instalação.
