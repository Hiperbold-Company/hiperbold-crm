---
impacto: capacidade_nova
secao: adicionado
titulo: Cadências de e-mail, módulo opcional
---

Novo módulo opcional "Cadências de e-mail": uma sequência de e-mails e tarefas para cada negócio, com esperas em dias úteis, janela de envio (dias, horários e fuso) e ramos conforme a abertura do e-mail. O módulo nasce desinstalado e nada muda em quem não o usa. Quem administra o servidor instala "Cadências de e-mail" em Módulos; depois, o administrador de cada empresa liga o uso em Configurações › Configurar cadências. Com as duas decisões tomadas, a tela "Cadências de e-mail" aparece no CRM para gestores e administradores, que montam a sequência e inscrevem cada negócio. Os e-mails saem pelo e-mail já configurado no servidor.

Todo e-mail traz descadastro em um clique, inclusive pelo botão de descadastro do próprio leitor de e-mail; quem se descadastra não recebe mais nenhuma cadência daquela empresa, mesmo que seja inscrito de novo. Há um limite diário de envios por empresa, de 60 e-mails por padrão, ajustável na variável CADENCIA_LIMITE_EMAILS_POR_DIA; ao atingi-lo, a fila espera e continua no dia seguinte. O rastreio de abertura vem desligado: só é contado quando a inscrição registra que o destinatário autorizou.
