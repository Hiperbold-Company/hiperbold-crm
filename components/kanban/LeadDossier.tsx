"use client";

import { useMarcaDoPipeline } from "@/lib/redesign/pipeline";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useEffect, useRef, useState } from "react";

import { useT } from "@/hooks/i18n/useT";
import { useActiveOrg, useFusoDaOrganizacao, usePermission, useUser } from "@/hooks/auth/AuthProvider";
import { ROLE_RANK } from "@/lib/auth/types";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useLeadTimeline } from "@/hooks/leads/useLeadTimeline";
import { useContatosRelacionados } from "@/hooks/leads/useContatosRelacionados";
import type { Lead } from "@/lib/types/leads";
import type { Stage } from "@/lib/kanban/types";
import { ContatoDoNegocio } from "./ContatoDoNegocio";
import { AnotacoesDoCliente } from "@/components/inbox/AnotacoesDoCliente";
import { AtalhosDoNegocio } from "./AtalhosDoCard";
import { ContextoDoChatFlutuante, useChatFlutuante } from "./chat-flutuante/contexto";
import { ConversaNoDossie } from "./ConversaNoDossie";
import { ConversasDosNumeros } from "./ConversasDosNumeros";
import { LeadFieldsForm, type ControleDosCamposDoNegocio } from "./LeadFieldsForm";
import { RevisaoDoDocumento } from "./RevisaoDoDocumento";
import { ScoreSlot } from "./ScoreSlot";
import { LeadTimeline } from "./LeadTimeline";
import { OrigemDoNegocio } from "./OrigemDoNegocio";
import { RegistrarEvento } from "./RegistrarEvento";
import { PropostasDoNegocio } from "./PropostasDoNegocio";
import { TarefasDoNegocio } from "./TarefasDoNegocio";
import { OwnerBadge } from "./OwnerBadge";
import { EtapaNoDossie } from "./EtapaNoDossie";
import { fechamentoDoNegocio } from "./RegistrarVendaDialog";
import { VendasDoNegocio } from "./VendasDoNegocio";
import { SecaoDoDossie, useSecoesRecolhidas } from "./SecaoDoDossie";
import { resolveLeadOwner } from "@/lib/kanban/owner";
import { formataDataNoFuso, rotuloDeIdade, ultimaMovimentacao } from "@/lib/kanban/datas-do-lead";
import type { AtalhoDoCard } from "@/lib/leads/atalhos-do-card";
import { formatValorDoNegocio, MOEDA_PADRAO } from "@/lib/money";
import type { CustomFieldDef } from "@/components/contacts/CustomFieldsEditor";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  lead: Lead;
  pipelineId: string;
  fieldDefs?: CustomFieldDef[];
  stageName: string;
  ownerNames?: Map<string, string | null>;
  /**
   * As etapas do funil e quem move. Presentes (o quadro passa), o cabeçalho
   * troca o nome da etapa por um seletor — ver `EtapaNoDossie`. Ausentes (o
   * calendário, por enquanto), fica o texto de antes.
   */
  etapas?: Pick<Stage, "id" | "name">[];
  onMudarEtapa?: (stageId: string) => void;
  /**
   * OS ATALHOS DO CARD (#3487): o que está em `crm_pipelines.settings.atalhos`,
   * já lido por `atalhosDoFunil`. Quem monta o dossiê tem o funil em mão — o
   * quadro, a lista e o calendário recebem `pipeline`/`funil` inteiros —, então
   * a lista vem por prop em vez de o dossiê sair buscando por conta própria.
   * Ausente = nenhum botão, que é o comportamento de antes da entrega.
   */
  atalhos?: AtalhoDoCard[];
}

function formatValor(cents: number | null, currency: string | null): string {
  // Mesma régua e mesmo locale do card e do total da coluna (`formatValorDoNegocio`).
  if (cents === null) return "—";
  return formatValorDoNegocio(cents, currency ?? MOEDA_PADRAO, { semCentavos: true });
}

/**
 * O dossiê do negócio: cabeçalho vivo → Contato → Linha do tempo → Dados do
 * negócio → Tarefas → Propostas. A Linha do tempo voltou para antes dos campos
 * a pedido do Filipe (09/11/2026); a história abaixo explica a ordem do #3181
 * que o upstream adotou e que este fork desfez.
 *
 * ─── A ORDEM, e por que ela inverteu ────────────────────────────────────────
 *
 * A ordem antiga era Contato → Linha do tempo → Dados do negócio, e o argumento
 * dela era bom: quem abre um lead quer primeiro saber O QUE ACONTECEU. O que ela
 * não previu foi o crescimento da linha do tempo. Com uso real, mensagens,
 * mudanças de etapa, automações e follow-ups empurram os CAMPOS DO FUNIL para
 * baixo de uma parede de rolagem — e os campos são justamente o que se preenche
 * durante o atendimento (destino, datas, passageiros, produtos vendidos). A
 * ordem dos campos já segue a lógica do atendimento; com a linha do tempo no
 * meio, essa lógica se perdia e os campos ficavam vazios.
 *
 * A inversão não joga a linha do tempo fora: ela passa a ser a CONSULTA, depois
 * do que se PREENCHE. E as três seções viraram recolhíveis, com o estado
 * lembrado, para quem quiser o contrário de volta.
 *
 * ─── O estado lembrado é POR NAVEGADOR ──────────────────────────────────────
 *
 * A preferência que já existe (`interface_settings`) é da ORGANIZAÇÃO e exige
 * papel de admin para ser escrita — reclinar uma seção mudaria a tela de todo
 * mundo. O pedido foi "por usuário", então o estado vai para o `localStorage`
 * (ver `SecaoDoDossie.tsx`, que declara o custo). Não nasceu schema novo.
 *
 * Fora deste PR: a sugestão 3 do autor (ordem das seções configurável por
 * funil) — ela pede uma preferência por FUNIL, que hoje não existe em lugar
 * nenhum, e não caberia sem inventar schema.
 *
 * SALVAR NÃO FECHA. Quem edita precisa ver a atividade que acabou de gerar
 * entrar na timeline; fechar esconderia o registro justamente de quem o
 * produziu, e a funcionalidade que prova "sua ação fica registrada" provaria
 * isso para todo mundo menos para o autor.
 */

/** Quantas entradas a linha do tempo mostra com a seção recolhida (#3181). */
const ENTRADAS_COM_A_LINHA_RECOLHIDA = 3;

export function LeadDossier({
  open,
  onOpenChange,
  lead,
  pipelineId,
  fieldDefs = [],
  stageName,
  ownerNames,
  etapas,
  onMudarEtapa,
  atalhos,
}: Props) {
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  const rd = useMarcaDoPipeline();
  // Sem prop, nenhum botão: quem abre o dossiê TEM o funil em mão (o quadro, a
  // lista e o calendário passam `atalhos`) e é de lá que sai o `settings`. Ler
  // o cache do react-query aqui dentro custaria um `QueryClientProvider`
  // obrigatório em todo teste que monta o dossiê — inclusive os que existiam
  // antes desta entrega — para economizar uma prop que o chamador já tem.
  const atalhosDoCard = atalhos ?? [];
  const campos = useRef<HTMLDivElement | null>(null);
  const formulario = useRef<ControleDosCamposDoNegocio | null>(null);
  const timeline = useLeadTimeline(open ? lead.id : null, lead.contact_id);
  // As pessoas relacionadas decidem se a seção dos números existe. O hook é o
  // MESMO que `ContatoDoNegocio` usa (mesma chave de cache): não é consulta a
  // mais. Negócio sem relação não monta a seção — a tela fica como antes.
  const relacionadas = useContatosRelacionados(open ? lead.id : null);
  const temPessoaRelacionada = (relacionadas.data?.data.length ?? 0) > 0;
  const { fechadas, alternar, abrir } = useSecoesRecolhidas();
  const timelineRecolhida = fechadas.has("linha-do-tempo");
  // As três MAIS RECENTES: a rota devolve `performed_at` decrescente, então o
  // corte é no início da lista, não no fim.
  const itensDaTimeline = timelineRecolhida
    ? timeline.itens.slice(0, ENTRADAS_COM_A_LINHA_RECOLHIDA)
    : timeline.itens;
  const temMaisNaTimeline = timeline.itens.length > ENTRADAS_COM_A_LINHA_RECOLHIDA;
  // O atalho do cabeçalho precisa rolar DEPOIS de a seção estar aberta: rolar
  // num mesmo tique mediria a altura de antes, com os campos ainda escondidos.
  const [pedidoDeRolagem, setPedidoDeRolagem] = useState(0);
  useEffect(() => {
    if (pedidoDeRolagem === 0) return;
    campos.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [pedidoDeRolagem]);
  // Mesmo piso da rota (agent): viewer e acompanhamento somente-leitura não
  // veem um botão que só devolveria 403.
  const fuso = useFusoDaOrganizacao();
  const podeRegistrarEvento = usePermission("lead.activity.log");
  // Permissões por perfil (Hiperbold): criar tarefa é `task.create`.
  const podeCriarTarefa = usePermission("task.create");
  // A mesma capacidade da rota (`negocios.registrar`).
  const podeRegistrarVenda = usePermission("lead.items.edit");
  const owner = resolveLeadOwner(lead, ownerNames);
  const score = lead.score ?? null;
  // N1 — o atalho "Nova proposta" é manager+ (mesmo gate do envio, mesma
  // régua do BulkActionBar). O dossiê não tinha nenhuma checagem de papel;
  // esta é a primeira, no padrão já estabelecido do kanban.
  const user = useUser();
  const chat = useChatFlutuante();
  const chatDaFicha = chat && {
    abrir: (id: string) => {
      onOpenChange(false);
      chat.abrir(id);
    },
  };
  const activeOrg = useActiveOrg();
  const registroDeVendaLigado = activeOrg?.registrar_venda === true;
  const podeCriarProposta =
    user.is_platform_admin || (activeOrg && ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager) || false;
  // A MESMA régua do arrasto e do "Mover para…" do card (`KanbanCardActions`).
  const podeMoverCard = usePermission("pipeline.move_card");
  // Tarefas são `agent`+, a mesma régua da tela de Tarefas e da rota — e o
  // suporte temporário só lê, como lá (`requireSupportWrite`).
  const podeEditarTarefas =
    (user.is_platform_admin && !user.support) ||
    (activeOrg ? ROLE_RANK[activeOrg.role] >= ROLE_RANK.agent : false);
  // Confirmar o que o documento disse é EDITAR O CARD: `agent`+, a MESMA régua
  // que a rota de decisão exige (`requireRole("agent")`). Abaixo disso a fila
  // ainda aparece — ler o que a IA leu é informação —, mas sem os botões.
  const podeConfirmarDoDocumento = podeEditarTarefas;

  /**
   * As props da linha do tempo, montadas UMA vez e usadas nos dois estados da
   * seção. Duplicar o bloco seria a maneira mais fácil de os dois divergirem —
   * e o recolhido é justamente o estado menos olhado por quem revisa.
   *
   * São as props, e não o elemento da linha do tempo já montado numa variável
   * lá em cima: `tests/unit/dossie-atalho-conversa` prova que o bloco da
   * conversa aparece ANTES da linha do tempo lendo a posição do primeiro
   * elemento dela no arquivo, e uma variável içada para o topo do componente
   * inverteria essa leitura sem nada ter mudado na tela — o teste passaria a
   * medir a posição de uma variável, e não da seção.
   */
  const propsDaLinhaDoTempo = {
    leadId: lead.id,
    // A paginação da linha do tempo do CONTATO (Hiperbold): "Carregar mais"
    // só com a seção aberta — recolhida, ela mostra só as três mais recentes.
    temMais: !timelineRecolhida && timeline.temMais,
    carregandoMais: timeline.carregandoMais,
    aoCarregarMais: timeline.carregarMais,
    itens: itensDaTimeline,
    chegouAoVivo: timeline.chegouAoVivo,
    isLoading: timeline.isLoading,
    isError: timeline.isError,
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-md"
        // Observável pelo mesmo motivo do board: "a assinatura morreu" e "nada
        // aconteceu" têm a mesma aparência, que é silêncio.
        data-realtime-status={timeline.realtimeStatus.toLowerCase()}
        // Observável como no board: "a entrega morreu" e "nada aconteceu"
        // têm a mesma aparência, e no dossiê a segunda é ainda mais crível —
        // negócio sem novidade é um estado normal.
        data-refetch-divergencias={timeline.seguranca.divergencias}
        data-rd-pipeline={rd("ficha")}
      >
        <SheetHeader className="pb-3">
          <SheetTitle className="text-base leading-6">{lead.title}</SheetTitle>
        </SheetHeader>

        {/* ① cabeçalho vivo */}
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border pb-3 text-xs"
          data-rd-pipeline={rd("ficha-resumo")}
        >
          <span className="font-medium tabular-nums text-text">
            {formatValor(lead.value_cents, lead.currency)}
          </span>
          {etapas && onMudarEtapa ? (
            <EtapaNoDossie
              etapaAtual={lead.stage_id}
              etapas={etapas}
              podeMover={podeMoverCard}
              onMudar={onMudarEtapa}
            />
          ) : (
            <span className="text-text-muted">{stageName}</span>
          )}
          <OwnerBadge
            ownerKind={owner.kind}
            ownerName={owner.name}
            agentVersion={owner.agentVersion}
          />
          {score && (
            // O MESMO componente do card, não uma cópia do medidor.
            // "Superfície nova herda as decisões da antiga" só vale como
            // mecanismo: herdar por cópia é como as duas listas do evidence —
            // funciona hoje e diverge no mês em que alguém mudar um dos dois.
            // De brinde, o rótulo honesto da âncora ("registro que sustenta",
            // nunca "momento da conversa") vem junto, sem eu reescrever nada.
            <ScoreSlot
              probability={score.probability}
              band={score.band}
              reason={score.reason}
              factors={score.factors.slice(0, 3)}
            />
          )}

          <button
            type="button"
            onClick={() => {
              // Se os campos estiverem recolhidos, o clique também os abre:
              // rolar até um título fechado entregaria um destino vazio.
              abrir("dados-do-negocio");
              setPedidoDeRolagem((n) => n + 1);
            }}
            className="ml-auto text-text-muted underline-offset-2 hover:text-text hover:underline"
          >
            {t("Editar campos")}
          </button>
        </div>

        {/* As duas datas do negócio, perto da etapa: quando nasceu e quando
            entrou na etapa de agora (se faltar o carimbo, vale a criação). */}
        <p className="pt-2 text-2xs text-text-muted" data-datas-do-negocio>
          {t("Criado em")} {formataDataNoFuso(lead.created_at, fuso, tagDoIdioma, true)}
          {" · "}
          {t("Última movimentação")}{" "}
          {formataDataNoFuso(ultimaMovimentacao(lead), fuso, tagDoIdioma, true)}
          {(() => {
            const rel = rotuloDeIdade(ultimaMovimentacao(lead), new Date(), fuso, t);
            return rel ? ` (${rel})` : "";
          })()}
        </p>

        {/* O score NÃO aparece na timeline: recálculo é telemetria e não emite
            atividade (silêncio para telemetria, pulso para mudança de estado).
            Sem esta linha, quem visse o número mudando no cabeçalho e nunca na
            timeline concluiria que a timeline está incompleta. */}
        {score?.at && (
          <p className="pt-2 text-2xs text-text-muted">
            {t("Probabilidade recalculada automaticamente")} ·{" "}
            {new Date(score.at).toLocaleString(tagDoIdioma)}
          </p>
        )}

        {/*
          AS ANOTAÇÕES DO CLIENTE (oficial #5760) — no TOPO do negócio, logo
          abaixo do cabeçalho vivo e antes de tudo que rola, e não numa seção no
          meio. Quem abre o card quer ler a anotação antes de decidir qual
          conversa retomar, sem rolar.

          O componente é o MESMO do Inbox (`AnotacoesDoCliente`): mesma fonte
          (`custom_fields`), mesma gravação com a checagem do `anterior`, mesmas
          regras de permissão (`agent`+, fora do suporte só-leitura — a mesma
          régua das tarefas). Um segundo editor aqui divergiria na primeira
          mudança de regra. Negócio sem contato vinculado não monta nada; contato
          anonimizado, o bloco some (o próprio componente lê a ficha).
        */}
        {lead.contact_id ? (
          <AnotacoesDoCliente
            key={lead.contact_id}
            contactId={lead.contact_id}
            podeEditar={podeEditarTarefas && user.support?.access_mode !== "support_readonly"}
            contexto="pipeline"
          />
        ) : null}

        {/* OS ATALHOS DO CARD (#3487) — logo abaixo do cabeçalho, ANTES de
            tudo que rola. A entrega inteira existe para o atendente não sair do
            card: um botão que exige rolar até o fim é o mesmo que copiar o
            telefone e colar no softphone. Sem atalho configurado, nada é
            desenhado — nem separador, nem faixa vazia. */}
        <AtalhosDoNegocio
          atalhos={atalhosDoCard}
          lead={lead}
          contactId={lead.contact_id}
        />

        {/* No funil a conversa abre por cima do quadro, e esta ficha é uma gaveta
            que cobre tudo: ela fecha para a conversa ficar ao alcance. */}
        <ContextoDoChatFlutuante.Provider value={chatDaFicha}>
          <ConversaNoDossie
            conversa={lead.conversa}
            contactId={lead.contact_id}
            phone={lead.contact_phone}
            leadId={lead.id}
          />
        </ContextoDoChatFlutuante.Provider>

        {/* ① Contato — os dados do CLIENTE: telefone e e-mail numa aba, links
            (Instagram, site, Google Meu Negócio…) na outra. Vêm do contato, não
            do lead. Primeira porque é o contexto de quem está falando. */}
        <SecaoDoDossie
          id="contato"
          titulo={t("Contato")}
          recolhida={fechadas.has("contato")}
          aoAlternar={alternar}
        >
          <ContatoDoNegocio
            contactId={lead.contact_id}
            pipelineId={pipelineId}
            leadId={lead.id}
            camposDoNegocio={lead.custom_fields}
            // "Editar contato": a régua da ficha do contato (fora do suporte só-leitura; o anonimizado
            // o próprio componente barra) e papel `agent`+, como o PATCH do contato.
            podeEditarContato={
              user.support?.access_mode !== "support_readonly" &&
              Boolean(activeOrg && ROLE_RANK[activeOrg.role] >= ROLE_RANK.agent)
            }
          />
        </SecaoDoDossie>

        {/* Os OUTROS NÚMEROS DO CLIENTE: as conversas (e, com telefonia em uso,
            as ligações) das "Pessoas relacionadas". Só existe quando há
            relacionado — negócio de um número só fica idêntico ao de antes. */}
        {temPessoaRelacionada && (
          <SecaoDoDossie
            id="numeros-do-negocio"
            titulo={t("Conversas e ligações dos números")}
            recolhida={fechadas.has("numeros-do-negocio")}
            aoAlternar={alternar}
          >
            <ConversasDosNumeros leadId={open ? lead.id : null} />
          </SecaoDoDossie>
        )}

        {/* ② Linha do tempo — logo depois do Contato, ANTES de "Dados do
            negócio" (pedido do Filipe, 09/11/2026: quem abre o card quer ver o
            que aconteceu antes dos campos). O #3181 do upstream a tinha posto
            por último; o recolhimento lembrado continua valendo para quem
            preferir a seção fechada. Recolhida, mostra as três entradas mais
            recentes e o "ver tudo". */}
        <SecaoDoDossie
          id="linha-do-tempo"
          titulo={t("Histórico")}
          recolhida={timelineRecolhida}
          aoAlternar={alternar}
          conteudoRecolhido={
            <>
              <LeadTimeline {...propsDaLinhaDoTempo} />
              {/* Só quando há o que ver: "ver tudo" numa lista de três seria um
                  botão que não leva a lugar nenhum. */}
              {temMaisNaTimeline && (
                <button
                  type="button"
                  onClick={() => alternar("linha-do-tempo")}
                  className="mt-2 text-xs text-text-muted underline-offset-2 hover:text-text hover:underline"
                >
                  {t("Ver tudo")}
                </button>
              )}
            </>
          }
        >
          {podeRegistrarEvento && (
            <RegistrarEvento leadId={lead.id} onRegistrado={timeline.revelarEvento} />
          )}
          <LeadTimeline {...propsDaLinhaDoTempo} />
        </SecaoDoDossie>

        {/* A ORIGEM — de onde veio ESTE negócio (anúncio, UTMs, clique), só
            leitura. Antes dos campos: é contexto de quem atende, e o bloco
            "Rastreamento" dos campos continua sendo o lugar de EDITAR. Pedida à
            parte (`useOrigemDoNegocio`) só com o dossiê aberto. */}
        <SecaoDoDossie
          id="origem"
          titulo={t("Origem")}
          recolhida={fechadas.has("origem")}
          aoAlternar={alternar}
        >
          <OrigemDoNegocio leadId={open ? lead.id : null} />
        </SecaoDoDossie>

        {/* As VENDAS registradas, antes dos campos: enquanto houver venda, o Valor do negócio é a soma delas.
            Função opcional da empresa: desligada, a seção só fica no negócio que já tem venda, sem o botão de
            registrar — as vendas continuam contando e precisam poder ser vistas e excluídas. */}
        {(registroDeVendaLigado || lead.valor_pelas_vendas === true) && (
          <SecaoDoDossie
            id="vendas"
            titulo={t("Vendas")}
            recolhida={fechadas.has("vendas")}
            aoAlternar={alternar}
          >
            <VendasDoNegocio
              leadId={lead.id}
              titulo={lead.title}
              moeda={lead.currency}
              podeRegistrar={podeRegistrarVenda}
              registroLigado={registroDeVendaLigado}
              fechamento={fechamentoDoNegocio(lead)}
              aberto={open}
            />
          </SecaoDoDossie>
        )}

        {/* ③ Dados do negócio — o que se PREENCHE. */}
        <SecaoDoDossie
          id="dados-do-negocio"
          titulo={t("Dados do negócio")}
          recolhida={fechadas.has("dados-do-negocio")}
          aoAlternar={alternar}
        >
          <div ref={campos}>
            {/* ⚠️ A REVISÃO FICA AQUI, dentro do card, e é esta linha que o
                mantenedor cobrou no #3415: a fila existia como API e não tinha
                consumidor na tela — o mesmo que não existir. Acima do
                formulário porque é o histórico do que o documento disse, e o
                formulário é o destino do que for confirmado. */}
            <RevisaoDoDocumento
              leadId={lead.id}
              podeDecidir={podeConfirmarDoDocumento}
              aoDecidir={(confirmado) => formulario.current?.confirmarCampo(confirmado)}
            />
            <LeadFieldsForm lead={lead} pipelineId={pipelineId} fieldDefs={fieldDefs} controle={formulario} />
          </div>
        </SecaoDoDossie>

        {/* As tarefas, depois dos campos: são trabalho em curso, não consulta,
            e por isso não entram no recolhimento das seções. */}
        <TarefasDoNegocio
          leadId={lead.id}
          contactId={lead.contact_id}
          podeEditar={podeEditarTarefas && podeCriarTarefa}
          aberto={open}
        />

        {/* N1 — seção "Propostas", depois da linha do tempo. Some sozinha
            (null) quando a capacidade está desligada — ver PropostasDoNegocio. */}
        <PropostasDoNegocio
          leadId={lead.id}
          pipelineId={pipelineId}
          podeCriar={podeCriarProposta}
        />
      </SheetContent>
    </Sheet>
  );
}
