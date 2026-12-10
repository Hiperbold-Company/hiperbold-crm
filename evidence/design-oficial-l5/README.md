# Design do lote 5 do oficial (WhatsApp e Equipe), sobre oficial/l5a-whatsapp-equipe c4fd2d4658

Conferido em 10/12/2026 na prévia (crm-dev), visual antigo (claro) e v2 (claro e escuro), em 1440, 1024 e 375 px.

## Corrigido nesta branch
- **Proxy de saída (#4916) fora da tela.** O oficial montou `ProxyPadraoDaEmpresa` e `ProxyDoNumero` no
  `ConnectionsClient`, que neste fork só os testes importam. Agora:
  - o proxy do número fica no Gerenciar da conexão por sessão (WAHA), só para administrador;
  - o padrão da empresa é uma seção recolhida no fim de Conexões, só para administrador e só com o WAHA
    da instalação ligado.
  - Os dois levam as marcas `data-rd-dialogos` (avancado, secao-texto, campo, acoes).
  - Teste: `tests/unit/conexoes-proxy-na-tela.test.tsx`.
- **Lista de tarefas do v2 no celular.** A linha numa faixa só deixava o título com largura 0 em 375 px.
  No celular a linha agora quebra: título e lixeira na primeira linha, prioridade, prazo e avatar na
  segunda.
  - `v2-lista-tarefas-antes-375.png` mostra o título sumido.
  - `v2-lista-tarefas-corrigida-375.png` mostra a linha corrigida.
- **Calendário de tarefas:** o título dizia "Dezembro De 2026" (CSS `capitalize`). Agora só a primeira
  letra é maiúscula.

## Conferido sem correção
- Diálogo "Enviar convite pelo WhatsApp": fica certo no v2 sem marcas próprias, como os outros
  diálogos da Equipe.
- Calendário "+N mais" / "Recolher": o botão fica no lugar ao abrir. É de propósito, e o teste do
  oficial fixa que o Tab segue para a primeira tarefa extra.
- Formulário de tarefa com "Repetir", Agenda: sem estouro e sem espanhol.

## Não conferido
- Fonte do feed (formato JSON/XML) em Produtos: o módulo `catalogo_por_feed` não está instalado no
  crm-dev.
- Tabela "Performance por agente de IA" (Métricas › Atendimento): a empresa de teste não tem atendimento
  no período, então a tabela não aparece. A aba abre sem estouro nos dois temas.
- Proxy padrão da empresa na prévia: a prévia roda sem o WAHA configurado, por isso a seção não aparece
  (é o comportamento pedido). Coberto pelo teste.

## Capturas complementares

- [`l5-convite-wa-v2-dark-375.png`](l5-convite-wa-v2-dark-375.png)
- [`l5-convite-wa-v2-light-1440.png`](l5-convite-wa-v2-light-1440.png)
- [`l5fix-gerenciar-v2-light-1024.png`](l5fix-gerenciar-v2-light-1024.png)
- [`l5fix-proxy-numero-v2-dark-375.png`](l5fix-proxy-numero-v2-dark-375.png)
- [`l5fix-proxy-numero-v2-light-1440.png`](l5fix-proxy-numero-v2-light-1440.png)
