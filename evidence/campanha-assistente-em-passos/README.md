# Assistente "Nova campanha" em 5 passos: prova pela tela

Prova de 04/12/2026 na branch `feat/campanha-assistente`, servidor `next dev` no homolog e banco de desenvolvimento.
Conta de teste `campanha-prova-admin@exemplo.test` (administradora da "E2E Test Org", visual novo ligado).
Chromium do homolog dirigido por Playwright, viewport 1440x900 (`prova.mjs`, nesta pasta).

## O que foi feito, como uma pessoa faria

1. `/app/campaigns/new`: a gaveta abre com a largura medida de **720 px** e 5 passos na barra (Tipo, Público, Mensagem, Quando, Revisar): `a01-gaveta-aberta.png`.
2. Passo 1: tipo "API não oficial", nome "Prova assistente 04/12", número escolhido na lista: `a02-passo1-tipo-nome.png`. Continuar.
3. Passo 2: "Uma lista que eu escolho", marcados 2 dos 20 contatos listados; a tela diz "2 contatos escolhidos" e "Cerca de 2 pessoas vão receber.": `a03-passo2-lista-2-contatos.png`.
4. Passo 3: texto com {{primeiro_nome}} e imagem PNG. A prévia "Como a pessoa vai ver" mostra a imagem acima do texto (topo da imagem 248 px, do texto 407 px) e o texto com "Maria"; contador "53 de 1024": `a04-passo3-mensagem-com-imagem.png`. Com 1100 caracteres o contador vai a "1100 de 1024", aparece "Com imagem, o texto vira legenda e vai até 1024 caracteres." e o Continuar não sai do passo 3: `a04b-passo3-1100-caracteres-bloqueado.png`. Voltando ao texto curto o contador volta a 53 e o erro some: `a04c-passo3-texto-curto-de-novo.png`.
5. Passo 4: Agendar, 05/12/2026 às 10:00. A tela mostra "Janela de envio: das 7h às 22h" e a previsão "Cerca de 2 mensagens, no ritmo do número.": `a05-passo4-agendar-amanha-10h.png`.
6. Passo 5 Revisar (resumo com "Agendada para 05/12 às 10:00"): `a06-passo5-revisar.png`. "Preparar e agendar": POST 201, a tela vai ao detalhe, que mostra status "Agendada", "Agendada para 05/12 às 10:00", 2 na lista e a imagem carregada: `a07-detalhe-da-campanha.png`.
7. Celular 375x812, passo 1 ("Passo 1 de 5 · Tipo"), sem rolagem horizontal: `a08-celular-passo1.png`.

## Saída do roteiro

```json
{
  "observacoes": [],
  "larguraDaGaveta": 720,
  "passos": 5,
  "nomesDosPassos": [
    "1\nTipo",
    "2\nPúblico",
    "3\nMensagem",
    "4\nQuando",
    "5\nRevisar"
  ],
  "cartoesDeTipo": [
    "API Oficial\n\nModelos aprovados pela Meta. Envio rápido ou gradual.\n\nNenhum número conectado Conectar\n\nREGRAS\n\nSó modelos aprovados pela Meta\nEnvio rápido, em lote\nLimite diário do número",
    "API não oficial\n\nTexto livre pelo número conectado por QR Code. Envio gradual, com intervalo.\n\nNenhum número conectado Conectar\n\nREGRAS\n\nTexto livre e imagem\nUma mensagem por vez, com intervalo\nJanela das 7h às 22h"
  ],
  "opcoesDeNumero": [
    "Escolha um número",
    "e2e-escalacao-1792517921877",
    "Número Follow-up Agent E2E",
    "Número Nascimento E2E",
    "Canal QA L12",
    "Canal QA L12",
    "Canal QA L12"
  ],
  "numeroEscolhido": "e2e-escalacao-1792517921877",
  "contatosListados": 20,
  "escolhidos": "2 contatos escolhidos",
  "contagem": "Cerca de 2 pessoas vão receber.",
  "imagemAcimaDoTexto": true,
  "topImagemETexto": {
    "imagem": 248,
    "texto": 407.1875
  },
  "textoDaPrevia": "Olá Maria, prova do assistente em passos.",
  "contador": "53 de 1024",
  "contadorCom1100": "1100 de 1024",
  "erroCom1100": "Com imagem, o texto vira legenda e vai até 1024 caracteres.",
  "bloqueioCom1100": true,
  "erroAposContinuar": [
    ""
  ],
  "contadorDepoisDeVoltar": "53 de 1024",
  "dataAgendada": "2026-12-05",
  "passo4Texto": "Quando enviar? | Agora | Agendar | Data | Hora | No fuso do número (America/Sao_Paulo). | Janela de envio: das 7h às 22h | Fora dela, o envio espera a próxima abertura. A janela do número fica em Conexões › Proteção de envio. | Ajustar só para esta campanha | Intervalo entre mensagens: de | a | minutos | Cada mensagem espera um tempo sorteado nessa faixa. Mínimo de 1 minuto. | Cerca de 2 mensagens, no ritmo do número.",
  "avisoDaJanela": "Janela de envio: das 7h às 22h\n\nFora dela, o envio espera a próxima abertura. A janela do número fica em Conexões › Proteção de envio.\n\nAjustar só para esta campanha",
  "previsao": "Cerca de 2 mensagens, no ritmo do número.",
  "revisao": "Revisar | Confira antes de começar. Depois que começa, você ainda pode pausar. | Tipo | API não oficial | Alterar | Nome | Prova assistente 04/12 | Alterar | Número que envia | e2e-escalacao-1792517921877 | Alterar | Público | 2 contatos escolhidos · Cerca de 2 pessoas | Alterar | Base legal | Consentimento | Alterar | Mensagem | Olá {{primeiro_nome}}, prova do assistente em passos. | Alterar | Quando | Agendada para 05/12 às 10:00 | Alterar | Ritmo | No ritmo do número | Alterar | Depois que responderem | Padrão: funil do número, agente publicado | Alterar",
  "post": 201,
  "urlDepois": "/app/campaigns/a7a7f7d7-8bb6-4895-b209-03464e1f907c",
  "detalheTexto": "Campanhas | Prova assistente 04/12 | Agendada | Agendada para 05/12 às 10:00 | Pausar | Cancelar campanha | Duplicar | Na lista | 2 | Enviadas | 0 | Entregues | 0 | Responderam | 0 | Progresso | 0% | 2 ainda não enviadas · 0 falharam · 0 pediram para parar | Por onde enviar | API Oficial | Modelos aprovados pela Meta. Envio rápido ou gradual. | Nenhum número conectado Conectar | API não oficial | Texto livre pelo número conectado por QR Code. Envio gradual, com intervalo. | 6 números | O tipo não muda depois que a campanha sai do rascunho. | Ritmo desta campanha | Em branco, vale o ritmo do número (Conexões › Proteção de envio). O que você puser aqui só pode deixar mais devagar. | Número por QR envia uma mensagem por minuto: é a proteção contra banimento. O envio rápido é do número oficial. | Intervalo entre mensagens: de | a | minutos | Cada mensagem espera um tempo sorteado nessa faixa",
  "agendadaPara": "Agendada para 05/12 às 10:00",
  "statusNoDetalhe": "Agendada",
  "imagemNoDetalhe": 1,
  "celular": {
    "largura": 375,
    "rolagemHorizontal": false
  },
  "erros": [
    "74x console error: \"Encountered two children with the same key ... Canal QA L12\" (React, lista de Conexões do passo 1; 3 canais de teste com o mesmo nome)"
  ]
}
```

## Divergências e observações

- Console: 74 avisos do React "two children with the same key ... Canal QA L12". Vêm da lista "Conexões" do cartão do passo 1 (`<li key={nome}>` em `AssistenteDaCampanha.tsx`): o banco de teste tem 3 canais com o mesmo nome. Não é erro de página (`pageerror` vazio), mas dois números com o mesmo nome na vida real repetiriam a chave.
- No detalhe da campanha o cartão "Por onde enviar" mostra o tipo oficial com "Nenhum número conectado Conectar" (banco de teste sem número oficial); a campanha é não oficial.
- O selo "Issues" do Next dev cobre parte do rodapé nos prints (só ambiente de desenvolvimento).
- O banner "Confirme seu e-mail" no topo é da conta de teste.

## O que esta prova não cobre

- Envio real (nada sai do banco de desenvolvimento; a campanha só ficou agendada).
- Número oficial com modelo: o banco de desenvolvimento não tem número oficial conectado.
