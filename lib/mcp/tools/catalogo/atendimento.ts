/**
 * Capacidades de ATENDIMENTO — cliente, conversa, mensagem.
 *
 * ESTE ARQUIVO FALA COM O HUMANO que configura o agente — `rotulo`,
 * `explicacao` e `oQueToca`. O texto que vai ao MODELO é a `description` do
 * HANDLER (`lib/mcp/tools/<dominio>.ts`), e ela NÃO tem cópia aqui: até
 * 2026-08-07 tinha, ninguém lia essa cópia, e 48 das 51 divergiam do que o
 * modelo realmente recebia. O campo foi removido em vez de sincronizado —
 * duplicata que ninguém lê não é documentação, é armadilha: um script de
 * medição de vazamento chegou a montar o prompt com o texto errado, sob um
 * comentário dizendo "a ferramenta como o modelo a vê".
 * Ver `docs/handoffs/BRIEFING-ia-360.md` §4.
 */
import { declararTools } from "./tipos";

export const TOOLS_ATENDIMENTO = declararTools([
  // ── `risco` DESTAS DUAS REAVALIADO (#2158) ────────────────────────────────
  //
  // Medido contra a convenção que JÁ EXISTE, em `RISCOS`
  // (`lib/mcp/tools/pacotes.ts`) — nenhum rótulo novo inventado:
  //
  //   "seguro"   = "Só consulta. O agente apenas lê a informação. Nada muda
  //                no sistema."
  //   "atencao"  = "Altera dados. O agente muda alguma coisa no sistema…"
  //   "critico"  = "Efeito que não dá para desfazer…" — e ainda por cima sai
  //                do pacote (`entraPorPacote`), exigindo marcação humana.
  //
  // As duas são leituras puras: mudá-las para "atencao" seria mentira no outro
  // sentido ("altera dados" — não altera), e "critico" as tiraria do pacote
  // Atender, que existe justamente para o agente saber com quem está falando.
  // O que a issue apontava — o rótulo prometia mais do que o runtime entregava
  // — passou a ser verdade DO LADO DO RUNTIME: em conversa, o escopo do contato
  // do turno alcança a leitura também (#2158, `lib/mcp/tools/contacts.ts`).
  //
  // Fica registrado o limite da convenção: `risco` é POR FERRAMENTA, não por
  // pacote, então não existe "seguro no vender / atencao no atender" para
  // declarar — e a taxa de exposição de dado pessoal (leitura que devolve
  // telefone/e-mail) não tem slot em `RISCOS`. Se um dia tiver, esta dupla é a
  // primeira candidata.
  {
    name: "crm_search_contacts",
    category: "read",
    rotulo: "Procurar cliente",
    explicacao:
      "Encontra um cliente pelo nome, telefone ou e-mail, para o agente saber com quem está falando antes de responder.",
    oQueToca: "Cadastro de clientes",
    risco: "seguro",
    pacotes: ["atender", "vender"],
  },
  {
    name: "crm_get_contact",
    category: "read",
    rotulo: "Ver ficha do cliente",
    explicacao:
      "Abre a ficha completa de um cliente: dados de contato, histórico e por onde ele chegou até a empresa.",
    oQueToca: "Cadastro de clientes",
    // Ver o bloco acima: mesma leitura, mesma conclusão (#2158).
    risco: "seguro",
    pacotes: ["atender", "vender"],
  },
  {
    name: "crm_propose_contact_field",
    category: "write",
    // SEM `description` aqui, e não por esquecimento: o catálogo perdeu esse
    // campo no `02d9acea` (eram 51 cópias que ninguém lia). Quem serve a
    // descrição ao cliente MCP é `catalogo-servido.ts:58`, e ele lê
    // `handler.description` — a de `lib/mcp/tools/contacts.ts:135`, que existe e
    // continua valendo. O catálogo responde outra pergunta: o que o HUMANO lê na
    // tela (`rotulo`, `explicacao`, `oQueToca`).
    //
    // Esta linha é o encontro de dois trabalhos que não se viram: a remoção do
    // campo veio pela branch do Índice de Atrito e a ferramenta veio pelo #194.
    // Nenhum dos dois gerou conflito de texto — o `tsc` é que reprovou no merge.
    rotulo: "Anotar dado que o cliente informou",
    explicacao:
      "Guarda o dado informado para revisão humana. A empresa pode permitir, em Configurações › Distribuição " +
      "de atendimento, preencher telefone vazio ou nome vazio. Nome exige mensagem real do próprio contato " +
      "neste atendimento; nome preexistente diferente e e-mail continuam aguardando confirmação.",
    oQueToca: "Cadastro de clientes",
    // `atencao`, não `critico`: nada sai para o cliente, e os ÚNICOS dados que
    // entram na ficha por conta desta ferramenta são o telefone de um cadastro
    // SEM número (#2593) e o nome de um cadastro SEM nome (#3784) — sozinhos,
    // sem sobrescrever nada, com auditoria e rastro na linha do tempo, E SÓ COM
    // A OPÇÃO DA ORGANIZAÇÃO LIGADA (as duas vêm desligadas). O resto continua
    // esperando a confirmação humana, que é onde o peso mora. Marcar `critico`
    // aqui faria a tela pedir cerimônia para uma anotação.
    risco: "atencao",
    // ⚠️ FORA de "atender", e a razão é o TETO — não o valor da capacidade.
    //
    // O pacote "Atender" exige 18 vagas, quase o teto inteiro por agente.
    // Acrescentar esta capacidade ali empurraria para 19 um pacote que já é o
    // maior — e, somado ao que um agente costuma trazer ligado, é ele que
    // encosta no teto primeiro.
    //
    // ⚠️ A ARITMÉTICA DESTE PARÁGRAFO MUDOU e a decisão não. Ele dizia
    // "18 + 3 = 21 num teto de 20: ligá-lo já era impossível". O teto foi para
    // 25 quando o dono do produto ficou sem como ligar as capacidades de agenda,
    // então 21 hoje CABE — o argumento de impossibilidade venceu. O que sustenta
    // a escolha agora é folga, não bloqueio, e por isso a linha continua sendo
    // candidata a voltar numa revisão dos pacotes.
    //
    // Fica em "vender", que tem folga, e continua alcançável em qualquer jornada
    // pelo modo avançado. Quando o teto ou o tamanho do pacote for revisto, esta
    // linha é candidata natural a voltar.
    pacotes: ["vender"],
  },
  {
    name: "crm_create_contact",
    category: "write",
    rotulo: "Cadastrar um cliente novo",
    explicacao:
      "Cria a ficha de um cliente novo a partir do nome e do telefone ou e-mail, sem enviar " +
      "mensagem, sem abrir conversa e sem criar negócio. Se o telefone ou o e-mail já existir " +
      "na empresa, devolve o cadastro que já estava lá em vez de duplicar.",
    oQueToca: "Cadastro de clientes",
    // `atencao`: grava dado pessoal de terceiro num cadastro novo, sem o titular
    // presente — é o poder que a integração precisa para copiar clientes de outro
    // sistema. Nada sai para o cliente e o cadastro é reversível pela tela.
    risco: "atencao",
    // Só para integração por chave de API: está em `FERRAMENTAS_DO_HARNESS`
    // (`soDaIntegracao`), então a tela não a deixa marcar nem a liga por pacote.
    // "organizar", e não "vender" como no oficial: "vender" é o pacote com que o
    // agente do onboarding nasce (`capacidades-padrao.ts`), que lê o catálogo cru.
    pacotes: ["organizar"],
  },
  {
    name: "crm_set_custom_field",
    category: "write",
    rotulo: "Preencher campo personalizado",
    explicacao:
      "Grava a resposta que o cliente desta conversa deu nos campos personalizados criados pela empresa (por " +
      "exemplo, a opção escolhida numa pergunta com botões). Campo do contato vai para a ficha do cliente; campo " +
      "do negócio vai para o negócio aberto dele, só nos funis liberados para o agente. Só os campos visíveis à " +
      "equipe; o valor é conferido pelo tipo do campo e as outras informações não mudam.",
    oQueToca: "Cadastro de clientes e negócios",
    // `atencao`: muda a ficha (dado que a equipe vê e que pode disparar
    // automação de "contato atualizado"), mas só do cliente da conversa, com
    // auditoria e sem sobrescrever nada além da chave pedida.
    //
    // Em "organizar", e não em "vender"/"atender": "vender" é o pacote que todo
    // agente novo ganha no onboarding (`PACOTE_PADRAO_DO_ONBOARDING`), e uma vaga
    // a mais ali deixa o agente recém-nascido sem NENHUMA segunda jornada que
    // caiba no teto (`tests/unit/pacote-reserva-vaga-da-critica.test.ts`, defeito
    // D3). "atender" já encosta no teto. Ligar é escolha do dono: pacote
    // "Organizar a operação" ou modo avançado.
    risco: "atencao",
    pacotes: ["organizar"],
  },
  {
    name: "crm_update_contact",
    category: "write",
    rotulo: "Corrigir os dados do cliente",
    explicacao:
      "Corrige a ficha do cliente desta conversa com o que ele mesmo informou: nome, e-mail e os campos " +
      "personalizados do contato que a IA pode ler. Telefone, documento, bloqueio, etiquetas, responsável e " +
      "consentimento nunca mudam por aqui.",
    oQueToca: "Cadastro de clientes",
    // `atencao`: grava por cima na ficha, mas só do cliente da conversa, com auditoria e
    // reversível pela tela. "organizar" pela mesma aritmética de `crm_set_custom_field`.
    risco: "atencao",
    pacotes: ["organizar"],
  },
  {
    name: "crm_close_conversation",
    category: "write",
    rotulo: "Encerrar a conversa resolvida",
    explicacao:
      "Encerra a conversa quando o assunto do cliente foi resolvido, igual ao botão Encerrar da tela. Não " +
      "encerra conversa que uma pessoa da equipe está cuidando nem a que tem caso aberto. Se o cliente " +
      "voltar a escrever, a conversa reabre sozinha.",
    oQueToca: "Atendimento",
    // `atencao`: encerra o atendimento (libera a fila), mas a próxima mensagem do cliente
    // reabre. Fora de "atender", que está no teto (`pacote-reserva-vaga-da-critica`).
    risco: "atencao",
    pacotes: ["organizar"],
  },
  {
    name: "crm_list_conversations",
    category: "read",
    rotulo: "Listar conversas",
    explicacao:
      "Mostra as conversas em andamento, quem está cuidando de cada uma e a posição de cada cliente na fila de espera.",
    oQueToca: "Atendimento",
    risco: "seguro",
    pacotes: ["atender", "escalar"],
  },
  {
    name: "crm_count_conversations",
    category: "read",
    rotulo: "Contar conversas",
    explicacao:
      "Conta quantas conversas existem, no total e por situação (abertas, pendentes, com a IA, encerradas), sem abrir nenhuma delas: devolve só números.",
    oQueToca: "Atendimento",
    risco: "seguro",
    pacotes: ["escalar"],
  },
  {
    name: "crm_get_conversation",
    category: "read",
    rotulo: "Ver uma conversa",
    explicacao:
      "Abre os detalhes de uma conversa: quem está atendendo, marcadores aplicados e há quanto tempo o cliente espera.",
    oQueToca: "Atendimento",
    risco: "seguro",
    pacotes: ["atender", "escalar"],
  },
  {
    name: "crm_get_conversation_history",
    category: "read",
    rotulo: "Ler o histórico da conversa",
    explicacao:
      "Lê as mensagens já trocadas com o cliente, para o agente responder sem pedir que ele repita o que já contou.",
    oQueToca: "Atendimento",
    risco: "seguro",
    pacotes: ["atender"],
  },
  {
    name: "crm_send_whatsapp_message",
    category: "write",
    rotulo: "Enviar mensagem no WhatsApp",
    explicacao:
      "Envia uma mensagem de WhatsApp para o cliente. Ele recebe de verdade, no celular dele, e não dá para desfazer.",
    oQueToca: "Atendimento",
    risco: "critico",
    pacotes: ["atender"],
  },
  {
    name: "crm_upload_conversation_media",
    category: "write",
    rotulo: "Guardar um arquivo na conversa",
    explicacao:
      "Guarda um arquivo (PDF, foto) na conversa para poder ser enviado ao cliente em seguida. " +
      "Nada sai para o cliente por conta desta ação: o arquivo fica pronto no sistema e o envio " +
      "é outro passo.",
    oQueToca: "Atendimento",
    // `critico` por dois motivos que se somam: o arquivo é gravado no storage
    // com a credencial de serviço e não há como apagá-lo pela tela (não volta
    // atrás), e é o PRIMEIRO passo de um envio — marcar à mão é o que impede o
    // dono de dar ao assistente uma ferramenta que ele não tem como usar
    // (o assistente não gera arquivo; quem gera é quem integra por fora).
    risco: "critico",
    // `vender`, não `atender`: a jornada de "atender" está exatamente no teto
    // (31 de 31 em `vagasExigidasPeloPacote`, medido em 07/12 com
    // `TETO_TOOLS_POR_AGENTE = 31`), e uma vaga a mais ali estoura o teto por
    // agente e o caso de recusa da e2e (`teto-do-atender-bate-com-a-recusa-da-spec`).
    // `vender` é a jornada do material que se leva ao cliente — a mesma de
    // `crm_start_conversation_and_send`.
    pacotes: ["vender"],
  },
  {
    name: "crm_start_conversation_and_send",
    category: "write",
    rotulo: "Iniciar conversa com cliente novo e enviar mensagem",
    explicacao:
      "Cria o cadastro do cliente se ele ainda não existir, abre uma conversa nova no número de " +
      "WhatsApp escolhido e manda a primeira mensagem para ele — de verdade, no celular dele.",
    oQueToca: "Atendimento",
    risco: "critico",
    // Nasce para automação externa (ex.: prospecção que acabou de captar um
    // cliente novo), não para o agente conversacional em turno — por isso
    // `apenasHumano` abaixo e o papel mínimo ficam acima do que o agente
    // publicado alcança (ver tests/unit/capacidade-alcancavel-pelo-agente.test.ts).
    pacotes: ["vender"],
    apenasHumano: true,
  },
  {
    name: "crm_create_conversation_draft",
    category: "write",
    rotulo: "Deixar texto sugerido para a pessoa revisar",
    explicacao:
      "Guarda um texto vindo de outro sistema (ERP, formulário) na conversa, para a pessoa que atende revisar e enviar. " +
      "Nada sai para o cliente por conta desta ação: o texto aparece no campo de resposta com o aviso de origem, " +
      "e só o clique de quem atende manda a mensagem.",
    oQueToca: "Atendimento",
    // `atencao`, não `critico`: a ação em si não alcança o cliente — ela prepara
    // uma sugestão que uma pessoa precisa confirmar. O peso do envio continua
    // sendo do `crm_send_whatsapp_message`, que segue `critico`.
    risco: "atencao",
    // "escalar", não "atender": o texto é deixado para uma PESSOA revisar e
    // enviar, que é a jornada "Passar para um humano". E "atender" é o pacote
    // que encosta no teto por agente: cada capacidade a mais ali é uma vaga que
    // o dono precisa liberar para ligar a jornada — o mesmo motivo que tirou
    // `crm_propose_contact_field` daqui. A conta que isso quebra está no e2e
    // `capacidades-do-agente.spec.ts` (comentário de `TOOLS_DO_SEED`).
    pacotes: ["escalar"],
  },
]);
