"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { useT } from "@/hooks/i18n/useT";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updatePipelineConfig } from "@/app/actions/settings/updatePipelineConfig";
import type { BloqueioDoBotao } from "@/lib/billing/planos/estado-do-bloqueio";
import type { PipelineConfigPatch } from "@/lib/schemas/settings";
import { camposDoFunil, escopoDoCampo } from "@/lib/leads/campos-do-funil";
import {
  DIAS_MAXIMO_DO_RECORTE,
  DIAS_MINIMO_DO_RECORTE,
  DIAS_PADRAO_DO_RECORTE,
  diasDeRecorte,
} from "@/lib/kanban/recorte-de-encerrados";
import {
  buscarOpcoes,
  exportarOpcoesCsv,
  importarOpcoesCsv,
} from "@/lib/leads/campos-pesquisaveis";
import { atalhosDoFunil, motivoDaRecusaDoModelo, type AtalhoDoCard } from "@/lib/leads/atalhos-do-card";
import { modoDeReabertura } from "@/lib/leads/reabertura";
import { EditorDeAtalhos } from "./_atalhos-do-card";
import {
  customFieldSchema,
  type CustomFieldDef,
} from "@/lib/schemas/settings";
import {
  mostrarQuandoSchema,
  OPERADORES_DE_MOSTRA,
  type OperadorDeMostra,
} from "@/lib/schemas/mostrar-quando";
import { somenteOProprio, type VisibilityMode } from "@/lib/auth/types";
import { irAoDesafioDeMfa } from "@/lib/auth/ir-ao-desafio-de-mfa";
import { CaretDown } from "@/lib/ui/icons";
import { entradaDoInboxDeclarada } from "@/lib/leads/entrada-do-inbox";
import { AgentMappingSection, ancoraDoMapeamento } from "./_mapping";
import { StagesSection, ancoraDasEtapas } from "./_stages";
import { AcordeaoDoFunil, AcordeaoDosFunis } from "./_acordeao-do-funil";
import { EditorDoRedesign } from "./_editor-redesign";
import { FunisDoRedesign } from "./_funis-redesign";
import { useRedesign } from "@/lib/redesign/contexto";
import { LinkDeAjudaDaTela } from "@/components/ajuda/LinkDeAjudaDaTela";
import { CAMINHO_CAMPOS_PERSONALIZADOS } from "@/lib/ajuda/artigos";

export interface PipelineRow {
  id: string;
  name: string;
  slug: string;
  vocabulary: Record<string, string> | null;
  settings: Record<string, unknown> | null;
  /** Opcional só para os testes; a página sempre manda (ver `ehFunilPadrao`). */
  is_default?: boolean;
  /** O funil de clientes (#0262): o servidor também lê `entrada_do_inbox` nele. */
  is_client_pipeline?: boolean;
}

/**
 * Os tipos de campo que esta tela oferece — DERIVADOS do schema, nunca
 * reescritos à mão.
 *
 * Quando a lista era digitada aqui, ela encolheu sem ninguém ver: `multiselect`
 * existia em `customFieldSchema`, era gravado pela API e aparecia no dossiê
 * (`components/contacts/CustomFieldsEditor.tsx`), mas faltava nesta lista. O
 * efeito para quem abria a tela era um campo que parecia corrompido — o
 * `<Select>` recebia `value="multiselect"`, nenhum `SelectItem` casava, e o
 * seletor ficava EM BRANCO. Pior: as opções do campo só apareciam para
 * `select`, então um multiselect ficava sem como ser editado, e a saída óbvia
 * (escolher um tipo para "consertar" o branco) transformava a escolha múltipla
 * em escolha única.
 *
 * Derivar do schema faz a divergência deixar de ser possível: tipo novo lá
 * nasce oferecido aqui.
 */
export const TIPOS_DE_CAMPO = customFieldSchema.shape.type.options;

/** Tipos cujo valor sai de uma lista fechada — são os que mostram o campo de opções. */
export function tipoTemOpcoes(tipo: CustomFieldDef["type"]): boolean {
  return tipo === "select" || tipo === "multiselect" || tipo === "searchable_select";
}

/**
 * Uma etapa do funil, do jeito que o editor de `obrigatorio_em` precisa ler.
 *
 * `is_archived` entra porque a lista É COMPLETA de propósito: descartar a etapa
 * arquivada na leitura apagaria silenciosamente a marca que alguém já fez — o
 * save regrava `fields` inteiro, então o que não aparece na tela some do
 * settings. Arquivada fica visível e marcada; ela não recebe card novo, mas
 * também não é apagada por baixo de quem a marcou.
 */
export interface EtapaDoFunil {
  id: string;
  name: string;
  is_archived: boolean;
  /**
   * Etapa de fechamento. Opcional porque o editor de `obrigatorio_em` (#1536)
   * não distingue fechamento de abertura — ele mostra TODAS as etapas, e a
   * marca que alguém já fez não pode sumir por causa de um filtro. Quem
   * ESCOLHE a etapa de entrada do Inbox (#3011) filtra por eles: card não
   * nasce em "Ganho". A página sempre manda os dois.
   */
  is_won?: boolean;
  is_lost?: boolean;
}

/**
 * O item do seletor da entrada do Inbox que significa "a primeira etapa do
 * funil" — o comportamento de sempre, e o valor que DESLIGA o ajuste (#3011).
 *
 * Radix recusa `value=""` em `<SelectItem>`, e "não quero escolher etapa" precisa
 * ser um item como os outros — não um placeholder que some quando a pessoa
 * escolhe algo.
 */
export const ENTRADA_DO_INBOX_PADRAO = "__primeira_etapa__";

/**
 * As etapas que PODEM receber a conversa nova (#3011): abertas, e nem ganho nem
 * perdido.
 *
 * É a mesma lista que `etapaDeEntrada` consulta no banco antes de aceitar a
 * etapa declarada. Oferecer uma etapa que a gravação recusaria faria a tela
 * prometer uma escolha que o fallback desfaz em silêncio — o defeito que este
 * controle existe para acabar.
 */
export function etapasQueRecebemConversa(etapas: EtapaDoFunil[]): EtapaDoFunil[] {
  return etapas.filter((e) => !e.is_archived && e.is_won !== true && e.is_lost !== true);
}

/**
 * A regra `obrigatorio_em` normalizada — NADA MARCADO É AUSÊNCIA, não `{}`.
 *
 * `undefined` e `{}` significam a mesma coisa para `validaCamposExigidos`, mas
 * só o primeiro deixa o settings do funil idêntico ao de antes do #1536: gravar
 * `{ etapas: [], ao_ganhar: false, ao_perder: false }` encheria todo campo de
 * uma chave morta e faria o critério de aceite nº 3 ("sem `obrigatorio_em` o
 * comportamento é o de antes") depender de olhar para dentro do objeto.
 */
export function normalizaObrigatorioEm(
  regra: CustomFieldDef["obrigatorio_em"],
): CustomFieldDef["obrigatorio_em"] {
  const etapas = regra?.etapas ?? [];
  const aoGanhar = regra?.ao_ganhar === true;
  const aoPerder = regra?.ao_perder === true;
  if (etapas.length === 0 && !aoGanhar && !aoPerder) return undefined;
  return {
    ...(etapas.length > 0 ? { etapas } : {}),
    ...(aoGanhar ? { ao_ganhar: true } : {}),
    ...(aoPerder ? { ao_perder: true } : {}),
  };
}

/** Liga/desliga UMA etapa na regra do campo, sem mexer no resto da marca. */
export function comEtapa(
  regra: CustomFieldDef["obrigatorio_em"],
  etapaId: string,
  marcada: boolean,
): CustomFieldDef["obrigatorio_em"] {
  const etapas = new Set(regra?.etapas ?? []);
  if (marcada) etapas.add(etapaId);
  else etapas.delete(etapaId);
  return normalizaObrigatorioEm({ ...regra, etapas: [...etapas] });
}

/** Liga/desliga um dos dois gatilhos de FECHAMENTO (`ao_ganhar`/`ao_perder`). */
export function comGatilho(
  regra: CustomFieldDef["obrigatorio_em"],
  gatilho: "ao_ganhar" | "ao_perder",
  marcado: boolean,
): CustomFieldDef["obrigatorio_em"] {
  return normalizaObrigatorioEm({ ...regra, [gatilho]: marcado });
}

/**
 * Valor do `<Select>` que significa "sem condição" (issue #2728).
 *
 * Radix recusa `value=""` em `<SelectItem>`, e "mostrar sempre" precisa ser um
 * item da lista — não um placeholder que some assim que a pessoa escolhe.
 */
export const SEM_CONDICAO = "__sem_condicao__";

/** O `<Select>` de valor também precisa de item para "ainda não escolhi". */
export const SEM_VALOR_DA_CONDICAO = "__sem_valor_da_condicao__";

/**
 * O operador da condição, resolvendo as DUAS formas que ela pode estar gravada:
 * a da issue (`{campo, contem: "Outro"}`) e a par que o editor escreve
 * (`{campo, operador, valor}`). Sem condição, o padrão é `igual` — é o que o
 * seletor mostra antes de a pessoa montar a regra.
 */
export function operadorDaCondicao(condicao: CustomFieldDef["mostrar_quando"]): OperadorDeMostra {
  if (condicao?.operador) return condicao.operador;
  return OPERADORES_DE_MOSTRA.find((op) => condicao?.[op] !== undefined) ?? "igual";
}

/**
 * O valor da condição como TEXTO: é o que o input devolve, é o que a pessoa
 * digita, e é o que `campoVisivel` compara (`"2"` e `2` casam na régua de
 * número lá).
 */
export function valorDaCondicao(condicao: CustomFieldDef["mostrar_quando"]): string {
  const valor =
    condicao?.operador !== undefined ? condicao?.valor : condicao?.[operadorDaCondicao(condicao)];
  return valor === undefined || valor === null ? "" : String(valor);
}

/**
 * Monta a condição de volta na forma GRAVÁVEL — a que `mostrarQuandoSchema`
 * valida.
 *
 * Sem campo não há condição (a pessoa limpou o seletor, ou escolheu "Sempre
 * mostrar"). Com campo mas sem valor, a condição fica MEIO montada na tela —
 * é o estado de quem está digitando — e `normalizaMostrarQuando` a descarta
 * no save, do mesmo jeito que `obrigatorio_em` sem nenhuma marca é ausência.
 */
export function escreveMostrarQuando(
  condicao: CustomFieldDef["mostrar_quando"],
  mudanca: { campo?: string; operador?: OperadorDeMostra; valor?: string },
): CustomFieldDef["mostrar_quando"] {
  const proximo = {
    campo: mudanca.campo ?? condicao?.campo ?? "",
    operador: mudanca.operador ?? operadorDaCondicao(condicao),
    valor: mudanca.valor ?? valorDaCondicao(condicao),
  };
  const campo = proximo.campo.trim();
  if (campo.length === 0) return undefined;
  // O item "ainda não escolhi" do seletor de valor não é valor: gravá-lo
  // deixava a condição completa casando com nada, e o campo sumia para sempre.
  const valor = proximo.valor === SEM_VALOR_DA_CONDICAO ? "" : proximo.valor.trim();
  return {
    campo,
    operador: proximo.operador,
    ...(valor.length > 0 ? { valor } : {}),
  };
}

/**
 * A condição só grava quando está COMPLETA — o espelho exato de
 * `normalizaObrigatorioEm`: meio montada é ausência, e não um save que
 * recusa a tela inteira com a mensagem de um campo que a pessoa nem terminou
 * de configurar.
 */
export function normalizaMostrarQuando(
  condicao: CustomFieldDef["mostrar_quando"],
): CustomFieldDef["mostrar_quando"] {
  return mostrarQuandoSchema.safeParse(condicao).success ? condicao : undefined;
}


function readWonReasons(settings: Record<string, unknown> | null): string[] {
  const r = (settings as { won_reasons?: unknown } | null)?.won_reasons;
  return Array.isArray(r) ? r.filter((v): v is string => typeof v === "string") : [];
}
export function PipelinesClient({
  pipelines,
  etapas = {},
  podeEditarConfig,
  podeDuplicar = false,
  bloqueioPorFunil,
  comandaDisponivel = false,
  donoAoMover = false,
  visibilidade = "own_and_unassigned",
}: {
  pipelines: PipelineRow[];
  /**
   * As etapas de cada funil por id de funil — o que o editor de `obrigatorio_em`
   * oferece como "exigir ao entrar aqui". Opcional só para os testes que não
   * exercitam esta regra; a página sempre manda.
   */
  etapas?: Record<string, EtapaDoFunil[]>;
  /** Vocabulário/custom fields são admin (a server action recusa o resto). */
  podeEditarConfig: boolean;
  /** `funis.editar` (`papelPode`): os botões de duplicar funil. A rota recusa o resto com 403. */
  podeDuplicar?: boolean;
  /** Fase F3, tarefa 9: um `BloqueioDoBotao` de "etapas_por_funil" por `pipeline.id`. */
  bloqueioPorFunil?: Record<string, BloqueioDoBotao>;
  /**
   * O módulo `financeiro` está instalado (#1907)? Sem ele não existe comanda, e o
   * interruptor "abrir comanda ao ganhar" some. Ausente = desligado (falha
   * fechada); a página sempre manda.
   */
  comandaDisponivel?: boolean;
  /** A empresa ligou "quem move um lead sem responsável assume"? Decide a ajuda da opção sem responsável. */
  donoAoMover?: boolean;
  /** O que o atendente enxerga (`visibility_mode`): decide a ajuda e o alerta da mesma opção. */
  visibilidade?: VisibilityMode;
}) {
  const t = useT();
  const redesign = useRedesign();
  if (pipelines.length === 0) {
    // ⚠️ NÃO PROMETA UM CAMINHO QUE NÃO EXISTE — nem NEGUE um que existe. Este
    // texto dizia que criar funil "é feito por quem instalou o sistema, direto
    // no banco", e isso ficou falso quando a lista de Funis (`/app/kanban`)
    // ganhou o botão "Novo funil" (POST /api/v1/pipelines, que já cria as
    // etapas iniciais). Mandar o dono procurar quem instalou, quando o botão
    // está a um clique, é o mesmo beco sem saída de antes, no sentido inverso.
    // O link NÃO cita o rótulo do botão: com zero funil vivo a lista mostra
    // "Criar meu primeiro funil", não "Novo funil".
    const vazio = (
      <Card className="p-6 text-sm leading-relaxed text-muted-foreground" data-testid="sem-funil-configuracao">
        {t("Você ainda não tem nenhum funil. Enquanto for assim, o agente atende normalmente, mas não tem para onde levar o card de ninguém — não há etapas para onde mover.")}{" "}
        <Link href="/app/kanban" className="font-medium text-foreground underline underline-offset-2" data-testid="link-criar-funil">
          {t("Crie o primeiro na tela Pipeline")}
        </Link>
        {t(": ele já nasce com etapas, e depois aparece aqui para você escolher a etapa de cada passo.")}
      </Card>
    );
    // No redesign a página não tem mais o `p-6` em volta (cabeçalho de ponta a ponta).
    return redesign ? <div className="p-6">{vazio}</div> : vazio;
  }
  const cardDoFunil = (p: PipelineRow) => (
    <CardDoFunil
      pipeline={p}
      etapas={etapas[p.id] ?? []}
      podeEditarConfig={podeEditarConfig}
      comandaDisponivel={comandaDisponivel}
      donoAoMover={donoAoMover}
      visibilidade={visibilidade}
      bloqueio={bloqueioPorFunil?.[p.id]}
      ehFunilPadrao={p.id === (pipelines.find((x) => x.is_default) ?? pipelines[0])?.id}
    />
  );
  if (redesign) {
    // Onda 7: «Seus funis» à esquerda e um funil por vez à direita (`_funis-redesign.tsx`).
    return (
      <FunisDoRedesign
        pipelines={pipelines}
        etapasPorFunil={Object.fromEntries(
          pipelines.map((p) => [p.id, (etapas[p.id] ?? []).filter((e) => !e.is_archived).length]),
        )}
        podeDuplicar={podeDuplicar}
        corpoDoFunil={(f) => cardDoFunil(pipelines.find((p) => p.id === f.id) ?? (f as PipelineRow))}
      />
    );
  }
  return (
    <AcordeaoDosFunis pipelines={pipelines} podeDuplicar={podeDuplicar}>
      {pipelines.map((p) => (
        <AcordeaoDoFunil
          key={p.id}
          pipeline={p}
          numeroDeEtapas={(etapas[p.id] ?? []).filter((e) => !e.is_archived).length}
        >
          {cardDoFunil(p)}
        </AcordeaoDoFunil>
      ))}
    </AcordeaoDosFunis>
  );
}

/**
 * O CARD DE UM FUNIL — e o editor dele SÓ MONTA QUANDO EXPANDIDO (issue #3176).
 *
 * ─── O defeito, medido ────────────────────────────────────────────────────
 *
 * A tela montava o editor de TODOS os funis na abertura: vocabulário, motivos,
 * e o editor de campos com as opções de cada campo de lista — num caso real
 * (agência de viagens) 3 funis × listas de 13 a 756 opções, tudo de uma vez. O
 * autor da issue mediu o `Runtime.evaluate` da página passando de 45 s sem
 * resposta, logo depois de carregar.
 *
 * O que muda aqui: o corpo do card (etapas e mapeamento, que o gestor abre a
 * tela para ver) continua visível, e o EDITOR do funil — que é onde as listas
 * longas moram — passa a montar sob demanda, um funil por vez. A contagem de
 * nós do DOM da tela inteira, com o caso de controle da issue, está na
 * evidência do PR: recolhido × expandido.
 */
function CardDoFunil({
  pipeline,
  etapas,
  podeEditarConfig,
  comandaDisponivel,
  donoAoMover,
  visibilidade,
  ehFunilPadrao,
  bloqueio,
}: {
  pipeline: PipelineRow;
  etapas: EtapaDoFunil[];
  podeEditarConfig: boolean;
  comandaDisponivel: boolean;
  donoAoMover: boolean;
  visibilidade: VisibilityMode;
  ehFunilPadrao: boolean;
  /** Fase F3, tarefa 9: o `BloqueioDoBotao` de "etapas_por_funil" deste funil. */
  bloqueio?: BloqueioDoBotao;
}) {
  const t = useT();
  const redesign = useRedesign();
  const [editorAberto, setEditorAberto] = useState(false);
  // Monta na primeira vez que abre e fica montado: recolher só ESCONDE. Desmontar
  // apagaria em silêncio o que foi editado e ainda não salvo.
  const [editorMontado, setEditorMontado] = useState(false);
  if (redesign) {
    // Onda 7: os cartões do protótipo, na ordem dele — Etapas, depois Vocabulário
    // (e «Mais opções do funil», recolhido). O editor monta com o corpo do funil,
    // que só monta quando o funil é escolhido; as listas longas, só ao abrir as
    // mais opções (#3176). O mapeamento do assistente não está no protótipo, mas
    // é o que traz o gerente a esta tela: fica num cartão próprio, à mostra, para
    // os links «Mudar isso» das etapas chegarem a ele.
    return (
      <>
        <StagesSection
          pipelineId={pipeline.id}
          ancoraMapeamento={ancoraDoMapeamento(pipeline.id)}
          bloqueio={bloqueio}
        />
        {podeEditarConfig && (
          <PipelineEditor
            pipeline={pipeline}
            etapas={etapas}
            comandaDisponivel={comandaDisponivel}
            donoAoMover={donoAoMover}
            visibilidade={visibilidade}
            ehFunilPadrao={ehFunilPadrao}
          />
        )}
        <section
          data-rd-etapas="cartao"
          className="flex flex-col gap-3.5 rounded-xl border border-border bg-surface p-5"
        >
          <AgentMappingSection pipelineId={pipeline.id} ancoraEtapas={ancoraDasEtapas(pipeline.id)} />
        </section>
      </>
    );
  }
  return (
    // O Card e o cabeçalho (nome, selo, etapas) são do AcordeaoDoFunil que envolve este corpo.
    <div className="space-y-6">
      {/* As ETAPAS vêm primeiro, e a ordem é a do raciocínio de quem
          configura: primeiro o quadro existe do jeito da sua operação,
          depois se decide o que o assistente faz com ele. Invertido, a
          primeira coisa que o dono da clínica vê é um mapeamento sobre
          colunas de e-commerce que ele nem sabia que dava para trocar. */}
      <StagesSection
        pipelineId={pipeline.id}
        ancoraMapeamento={ancoraDoMapeamento(pipeline.id)}
        bloqueio={bloqueio}
      />
      <div className="border-t border-border pt-6">
        <AgentMappingSection pipelineId={pipeline.id} ancoraEtapas={ancoraDasEtapas(pipeline.id)} />
      </div>
      {podeEditarConfig && (
        <div className="space-y-4 border-t border-border pt-6">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={editorAberto}
            data-testid={`abrir-editor-${pipeline.id}`}
            onClick={() => {
              setEditorMontado(true);
              setEditorAberto((aberto) => !aberto);
            }}
          >
            <CaretDown
              size={14}
              aria-hidden
              className={editorAberto ? "mr-1 rotate-180" : "mr-1"}
            />
            {editorAberto
              ? t("Recolher")
              : t("Editar vocabulário e campos deste funil")}
          </Button>
          {editorMontado && (
            <div hidden={!editorAberto} data-testid={`area-do-editor-${pipeline.id}`}>
              <PipelineEditor
                pipeline={pipeline}
                etapas={etapas}
                comandaDisponivel={comandaDisponivel}
                donoAoMover={donoAoMover}
                visibilidade={visibilidade}
                ehFunilPadrao={ehFunilPadrao}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Quantas opções a lista aberta monta de cada vez (issue #3176). */
export const OPCOES_POR_PAGINA = 20;

/**
 * Baixa um texto como arquivo `.csv`.
 *
 * `URL.createObjectURL` não existe em todo ambiente (o jsdom dos testes, por
 * exemplo) — e um botão de download não pode derrubar a tela por causa disso.
 * Sem ele o arquivo sai por uma URL `data:`, que carrega o mesmo texto.
 */
function baixarCsv(nome: string, texto: string): void {
  const href =
    typeof URL.createObjectURL === "function"
      ? URL.createObjectURL(new Blob([texto], { type: "text/csv;charset=utf-8" }))
      : `data:text/csv;charset=utf-8,${encodeURIComponent(texto)}`;
  const ancora = document.createElement("a");
  ancora.href = href;
  ancora.download = nome;
  ancora.click();
  if (href.startsWith("blob:")) URL.revokeObjectURL(href);
}

/**
 * AS OPÇÕES DE UM CAMPO DE LISTA — RECOLHIDAS ATÉ ALGUÉM PEDIR (issue #3176).
 *
 * ─── O defeito que este componente fecha ──────────────────────────────────
 *
 * O editor de Configurações › Funis montava, para CADA campo de lista de CADA
 * funil, o input de opções com a lista INTEIRA no `value` (`"Destino 0, Destino
 * 1, …"` — 756 destinos, apelidos inclusos), a caixa de importação CSV e o
 * botão de importar, tudo de uma vez e para todos os funis na abertura da tela.
 * Numa agência de viagens isso são milhares de linhas de formulário, e o
 * navegador travava (§ o número medido está na evidência do PR).
 *
 * Aqui isso vira: um RESUMO com a contagem (`756 opções · Importar CSV ·
 * Exportar CSV`) e um botão. A busca, a lista paginada, a edição e a importação
 * existem SÓ enquanto a pessoa está olhando aquele campo — e nunca para os
 * outros campos ao mesmo tempo.
 *
 * ─── O que NÃO muda ───────────────────────────────────────────────────────
 *
 * - o input de opções continua o MESMO (rótulos separados por vírgula) e
 *   continua preservando o `value` canônico e os apelidos de todo rótulo que já
 *   existia — é o que impede uma tecla de trocar `maceio-al` por `Maceió (AL)`
 *   e apagar os apelidos de negócios já gravados;
 * - a importação CSV é a MESMA função (`importarOpcoesCsv`) e o MESMO formato
 *   `value,label,apelidos`, sem duplicar o que já existe;
 * - a lista ABERTA mostra as opções por página (`OPCOES_POR_PAGINA`) e só as
 *   que a busca alcança: abrir não é montar as 756 de uma vez.
 */
export function OpcoesDaLista({
  campo,
  indice,
  csv,
  aoMudarCsv,
  aoMudarOpcoes,
}: {
  campo: CustomFieldDef;
  /** Posição do campo no funil (1-based) — é o que distingue os campos nos testes. */
  indice: number;
  /** O texto CSV colado para ESTE campo; "Importar" o transforma em opções e o limpa. */
  csv: string;
  aoMudarCsv: (texto: string) => void;
  aoMudarOpcoes: (options: CustomFieldDef["options"]) => void;
}) {
  const t = useT();
  const [aberta, setAberta] = useState(false);
  const [termo, setTermo] = useState("");
  const [pagina, setPagina] = useState(1);
  const opcoes = campo.options ?? [];
  const apelidos = opcoes.reduce((soma, o) => soma + (o.aliases?.length ?? 0), 0);
  const pesquisavel = campo.type === "searchable_select";
  // A MESMA busca do autocompletar da ficha (`buscarOpcoes`): prefixo primeiro,
  // depois trecho, sem caixa, acento nem espaço a mais. Termo vazio devolve a
  // lista inteira — é o que a pessoa quer ver quando abre — e quem corta o que
  // é MONTADO é a página logo abaixo.
  const encontradas = aberta ? buscarOpcoes(opcoes, termo, opcoes.length) : [];
  const visiveis = encontradas.slice(0, pagina * OPCOES_POR_PAGINA);

  function importar() {
    if (csv.trim() === "") return;
    const r = importarOpcoesCsv(opcoes, csv);
    aoMudarOpcoes(r.opcoes);
    aoMudarCsv("");
    if (r.adicionadas.length > 0) {
      toast.success(
        `${r.adicionadas.length} ${t("opções importadas.")}` +
          (r.ignoradas.length > 0 ? ` ${r.ignoradas.length} ${t("já existiam.")}` : ""),
      );
    } else {
      toast.info(t("Nenhuma opção nova para importar."));
    }
  }

  return (
    <div className="space-y-2 lg:col-span-4" data-testid={`opcoes-campo-${indice + 1}`}>
      <div className="flex flex-wrap items-center gap-2">
        {/* O RESUMO é o que a tela mostra no lugar das opções — e a contagem é
            o número que quem configura precisa ver de relance. */}
        <span className="text-xs text-muted-foreground" data-testid={`resumo-opcoes-${indice + 1}`}>
          {`${opcoes.length} ${t("opções")}`}
          {apelidos > 0 ? ` · ${apelidos} ${t("apelidos")}` : ""}
          {pesquisavel ? ` · ${t("Importar CSV")} · ${t("Exportar CSV")}` : ""}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={aberta}
          aria-label={`${
            aberta ? t("Recolher a lista do campo") : t("Ver e editar a lista do campo")
          } ${indice + 1}`}
          data-testid={`abrir-opcoes-${indice + 1}`}
          onClick={() => setAberta((v) => !v)}
        >
          {aberta ? t("Recolher") : t("Ver opções")}
        </Button>
      </div>
      {aberta && (
        <div
          className="space-y-2 rounded-md border border-border p-2"
          data-testid={`lista-opcoes-${indice + 1}`}
        >
          <Input
            type="search"
            className="h-8 text-xs"
            aria-label={`${t("Buscar opções")} ${indice + 1}`}
            placeholder={t("Buscar")}
            value={termo}
            onChange={(e) => {
              setTermo(e.target.value);
              // Busca nova é lista nova: voltar para a primeira página é o que
              // mantém o resultado da busca à vista, e não no fim da anterior.
              setPagina(1);
            }}
          />
          <ul
            className="flex flex-col divide-y divide-border text-xs"
            data-testid={`opcoes-${indice + 1}`}
          >
            {visiveis.map((o) => (
              <li key={o.value} className="flex flex-wrap items-center gap-x-2 py-1">
                <span>{o.label}</span>
                <span className="text-muted-foreground">{o.value}</span>
                {o.aliases && o.aliases.length > 0 && (
                  <span className="text-muted-foreground">{o.aliases.join(" · ")}</span>
                )}
              </li>
            ))}
          </ul>
          {encontradas.length === 0 && (
            <p className="text-xs text-muted-foreground">{t("Nenhuma opção casa com a busca.")}</p>
          )}
          {encontradas.length > visiveis.length && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid={`mais-opcoes-${indice + 1}`}
              onClick={() => setPagina((p) => p + 1)}
            >
              {t("Mostrar mais opções")}
            </Button>
          )}
          <Input
            className="h-8 text-xs"
            aria-label={`${t("Opções do campo")} ${indice + 1}`}
            placeholder={t("Opções, separadas por vírgula")}
            value={opcoes.map((o) => o.label).join(", ")}
            onChange={(e) => {
              // SEM `.filter(Boolean)` aqui, de propósito. O item vazio do
              // fim é o que a vírgula acabou de criar, e ele precisa
              // sobreviver até a pessoa digitar a palavra seguinte.
              // Descartá-lo no mesmo instante apaga o separador da tela —
              // digitar "Dor," some com a vírgula — e a tecla seguinte cola
              // na palavra anterior ("Dor" + "O" vira "DorO"). Com o item
              // vazio preservado, o `join(", ")` reescreve "Dor, " e o
              // cursor continua onde a pessoa parou. O vazio só é descartado
              // no `handleSave`, quando deixa de ser útil. Pelo mesmo
              // motivo só o INÍCIO é aparado (o espaço que o `join(", ")`
              // põe): aparar o fim apagaria o espaço recém-digitado, e
              // "Clareamento" + " " + "D" viraria "ClareamentoD".
              //
              // O input só mostra RÓTULOS, mas a opção é mais que isso: o
              // `value` canônico e os apelidos que a importação CSV trouxe
              // (#2521). Reconstruir tudo como `{ value: label }` faria uma
              // tecla qualquer trocar `maceio-al` por `Maceió (AL)` e apagar
              // os apelidos — e os negócios já gravados com `maceio-al`
              // deixariam de casar com a lista. Por isso o rótulo que JÁ
              // existia (comparado aparado) mantém a opção dele; só o rótulo
              // sem par vira opção nova. O limite: renomear um rótulo
              // importado gera opção nova, porque o texto do meio da edição
              // não casa com nada.
              const options = e.target.value
                .split(",")
                .map((s) => s.trimStart())
                .map((label) => {
                  const existente = opcoes.find(
                    (o) => label.trim() !== "" && o.label.trim() === label.trim(),
                  );
                  return existente ? { ...existente, label } : { value: label, label };
                });
              aoMudarOpcoes(options);
            }}
          />
          {pesquisavel && (
            /* A IMPORTAÇÃO (#2521) — o CSV que a agência já tem (municípios do
               IBGE, destinos, IATA): `value,label,apelidos` por linha, apelidos
               separados por `;`. O que já existe não duplica, e o que foi
               importado fica junto das opções digitadas à mão. O EXPORTAR ao
               lado (#3176) escreve o MESMO dialeto, para a lista poder ser
               editada fora do CRM e reimportada. */
            <div className="flex items-start gap-2">
              <textarea
                aria-label={`${t("Importar opções (CSV)")} ${indice + 1}`}
                className="min-h-16 w-full rounded-md border border-border bg-transparent p-2 text-xs"
                placeholder={t("value,label,apelidos — uma opção por linha")}
                value={csv}
                onChange={(e) => aoMudarCsv(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`${t("Importar opções do campo")} ${indice + 1}`}
                onClick={importar}
              >
                {t("Importar")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid={`exportar-opcoes-${indice + 1}`}
                onClick={() => baixarCsv(`${campo.key}.csv`, exportarOpcoesCsv(opcoes))}
              >
                {t("Exportar CSV")}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PipelineEditor({
  pipeline,
  etapas,
  comandaDisponivel,
  donoAoMover,
  visibilidade,
  ehFunilPadrao: _ehFunilPadrao,
}: {
  pipeline: PipelineRow;
  etapas: EtapaDoFunil[];
  comandaDisponivel: boolean;
  donoAoMover: boolean;
  visibilidade: VisibilityMode;
  /**
   * A ficha do contato lê as definições SÓ do funil padrão — a mesma régua de
   * `/api/v1/pipelines/default`: `is_default`, senão o primeiro não arquivado por
   * `position` (a página entrega a lista nessa ordem). Num funil secundário,
   * marcar "Contato" tiraria o campo do card sem pô-lo na ficha: some de toda tela.
   */
  ehFunilPadrao: boolean;
}) {
  const t = useT();
  const redesign = useRedesign();
  const v = pipeline.vocabulary ?? {};
  const [lead, setLead] = useState(v.lead ?? "Contato");
  const [deal, setDeal] = useState(v.deal ?? "Negócio");
  const [won, setWon] = useState(v.won ?? "Ganho");
  const [lost, setLost] = useState(v.lost ?? "Perdido");
  const [wonReasonsText, setWonReasonsText] = useState(readWonReasons(pipeline.settings).join(", "));
  const [wonRequired, setWonRequired] = useState(
    (pipeline.settings as { won_reason_required?: unknown } | null)?.won_reason_required === true,
  );
  // A comanda do ganho (#1477): opt-in, e o PADRÃO é a chave ausente — só o
  // `true` explícito liga. Ausência aqui renderiza desmarcado, que é o mesmo
  // que o consumidor de `lead.won` lê no banco.
  const [comandaNoGanho, setComandaNoGanho] = useState(
    (pipeline.settings as { comanda_no_ganho?: unknown } | null)?.comanda_no_ganho === true,
  );
  // Só o `true` explícito liga, a mesma régua do gatilho do banco (1326).
  const [semResponsavel, setSemResponsavel] = useState(
    (pipeline.settings as { nasce_sem_responsavel?: unknown } | null)?.nasce_sem_responsavel === true,
  );
  const soOProprio = somenteOProprio(visibilidade);
  const [retomaComoNovo, setRetomaComoNovo] = useState(
    modoDeReabertura(pipeline.settings) === "novo_negocio",
  );
  // O recorte de encerrados antigos do quadro (#2995): opção POR FUNIL em
  // `settings.ocultar_encerrados_dias`, desligada por padrão. O número relido é
  // o que está gravado (`null` = desligado) e é ele que preenche o campo de
  // dias, para ligar/desligar não exigir digitação; o campo já nasce com a
  // sugestão de 30 dias, que NÃO é gravada enquanto ninguém ligar a opção.
  const diasRelidos = diasDeRecorte(pipeline.settings);
  const [ocultarEncerrados, setOcultarEncerrados] = useState(diasRelidos !== null);
  const [diasDosEncerrados, setDiasDosEncerrados] = useState(
    diasRelidos !== null ? String(diasRelidos) : String(DIAS_PADRAO_DO_RECORTE),
  );
  /**
   * A ENTRADA DAS CONVERSAS DO INBOX (#3011) — quantas fatias da tela o ajuste
   * tem.
   *
   * O ajuste nasceu no banco, com leitura e fallback provados, e sem lugar
   * nenhum para ser ligado: a doutrina (`docs/doctrine/sistema-vivo.md`,
   * invariante 6) pede tela para ver, tela para mudar e aviso visível quando
   * falha. São DOIS estados porque o ajuste tem duas decisões: se ele vale
   * (`ativa`) e QUAL etapa foi escolhida (`stage_id`). Desligar NÃO apaga a
   * etapa — quem desliga e depois religa não escolhe de novo, e é por isso que
   * o valor lembrado é guardado mesmo com o seletor na primeira etapa.
   */
  const entradaInicial = entradaDoInboxDeclarada(pipeline.settings);
  const [entradaAtiva, setEntradaAtiva] = useState(entradaInicial.ativa);
  const [entradaEtapaId, setEntradaEtapaId] = useState<string | null>(entradaInicial.stage_id);
  // 1015: os campos vêm da organização (projeção em `settings.fields`); daqui só sai a regra.
  const camposDoNegocio = camposDoFunil(pipeline.settings).filter((f) => escopoDoCampo(f) === "negocio");
  // Quais campos do NEGÓCIO este funil mostra (decisão de 24/11/2026). Sem lista gravada = todos.
  const [visiveis, setVisiveis] = useState<Set<string>>(() => {
    const gravada = (pipeline.settings as { campos_visiveis?: unknown } | null)?.campos_visiveis;
    return new Set(
      Array.isArray(gravada)
        ? gravada.filter((k): k is string => typeof k === "string")
        : camposDoNegocio.map((f) => f.key),
    );
  });
  const [obrigatorios, setObrigatorios] = useState<Record<string, CustomFieldDef["obrigatorio_em"]>>(() => {
    const inicial: Record<string, CustomFieldDef["obrigatorio_em"]> = {};
    for (const f of camposDoFunil(pipeline.settings)) {
      const regra = normalizaObrigatorioEm(f.obrigatorio_em);
      if (regra) inicial[f.key] = regra;
    }
    return inicial;
  });
  /**
   * OS ATALHOS DO CARD (#3487) — os botões que abrem outro sistema com o dado
   * do cliente. O estado nasce do que está GRAVADO (não de uma lista vazia):
   * quem abre a tela para trocar um rótulo não pode apagar os outros cinco sem
   * perceber. Item cujo modelo é inválido volta para cá de propósito
   * (`atalhosDoFunil` não julga o esquema) — é assim que ele aparece em vermelho
   * e pode ser consertado.
   */
  const atalhosIniciais = atalhosDoFunil(pipeline.settings);
  const [atalhos, setAtalhos] = useState<AtalhoDoCard[]>(atalhosIniciais);
  const [isPending, startTransition] = useTransition();

  function handleSave() {
    const camposObrigatorios = Object.fromEntries(
      Object.entries(obrigatorios).flatMap(([chave, regra]) => {
        const normal = normalizaObrigatorioEm(regra);
        return normal ? [[chave, normal]] : [];
      }),
    );
    const wonReasons = wonReasonsText
      .split(",")
      .map((s2) => s2.trim())
      .filter((s2) => s2.length > 0);

    // #2995 — o recorte de encerrados antigos do quadro: os dias vêm de um
    // campo de texto, e um número fora da faixa faria o schema recusar o save
    // inteiro com a mensagem genérica de validação. Barrar aqui diz o que está
    // errado — a mesma técnica dos campos logo acima. O `0` é o DESLIGADO, e
    // vai explícito no patch: a action faz merge com o settings do banco, então
    // omitir a chave deixaria o número antigo e a pessoa desligaria a opção
    // para continuar vendo os cards sumirem. (O texto repete a faixa de
    // `DIAS_MINIMO_DO_RECORTE`/`DIAS_MAXIMO_DO_RECORTE`, como o resto da tela
    // repete os limites dos campos: a chave de tradução é o texto renderizado.)
    const diasDigitados = Number(diasDosEncerrados.trim());
    if (
      ocultarEncerrados &&
      (!Number.isInteger(diasDigitados) ||
        diasDigitados < DIAS_MINIMO_DO_RECORTE ||
        diasDigitados > DIAS_MAXIMO_DO_RECORTE)
    ) {
      toast.error(t("Escolha de 1 a 3650 dias para esconder os negócios encerrados do quadro."));
      return;
    }

    // OS ATALHOS DO CARD (#3487). A régua é a MESMA da gravação
    // (`modeloAceito`, via `motivoDaRecusaDoModelo`) e é aplicada aqui por dois
    // motivos: a linha já mostra o motivo enquanto se digita (no editor), e o
    // `javascript:` não pode nem sair do formulário — o schema recusaria depois,
    // mas com uma mensagem que não nomeia o campo.
    const semNome = atalhos.filter((a) => a.rotulo.trim() === "");
    if (semNome.length > 0) {
      toast.error(t("Dê um nome a cada atalho do card antes de salvar."));
      return;
    }
    const comModeloRuim = atalhos.filter((a) => motivoDaRecusaDoModelo(a.url) !== null);
    if (comModeloRuim.length > 0) {
      toast.error(
        t("Corrija o endereço dos atalhos do card: só tel:, http:// e https:// são aceitos."),
      );
      return;
    }

    const patch: PipelineConfigPatch = {
      vocabulary: { lead, deal, won, lost },
      // 1015: `fields` não sai mais daqui (é projeção do banco); a regra do funil sim.
      campos_obrigatorios: camposObrigatorios,
      // Todas marcadas = `null` (mostra todos, inclusive o campo criado depois); senão, a lista.
      ...(camposDoNegocio.length > 0
        ? {
            campos_visiveis: camposDoNegocio.every((f) => visiveis.has(f.key))
              ? null
              : camposDoNegocio.filter((f) => visiveis.has(f.key)).map((f) => f.key),
          }
        : {}),
      won_reasons: wonReasons,
      won_reason_required: wonRequired,
      comanda_no_ganho: comandaNoGanho,
      nasce_sem_responsavel: semResponsavel,
      reabertura: retomaComoNovo ? "novo_negocio" : "mesmo_registro",
      // A ENTRADA DAS CONVERSAS DO INBOX (#3011) vai no MESMO patch, pela
      // MESMA porta de escrita do settings — a gravação no banco já existe
      // (`updatePipelineConfig`), e a tela só passa a mandar a chave.
      //
      // A chave SÓ entra quando há o que dizer: um funil que nunca declarou
      // etapa nenhuma continua idêntico ao de antes deste ajuste, em vez de
      // ganhar `{ ativa: false }` morto em toda gravação. Quem JÁ declarou e
      // desliga manda a escolha junto (`stage_id` preservado), porque o
      // desligado é uma decisão com memória: religar não obriga a escolher de
      // novo.
      ...(entradaLigada || entradaInicial.ativa || entradaInicial.stage_id
        ? {
            entrada_do_inbox: {
              ativa: entradaLigada,
              ...(entradaEtapaId ? { stage_id: entradaEtapaId } : {}),
            },
          }
        : {}),
      ocultar_encerrados_dias: ocultarEncerrados ? diasDigitados : 0,
      // OS ATALHOS DO CARD (#3487) vão no MESMO patch, pela MESMA porta de
      // escrita do settings. A chave só entra quando há o que dizer — um funil
      // que nunca declarou atalho continua idêntico ao de antes —, mas quem JÁ
      // tinha e apagou todos manda `[]`: é o único jeito de o botão sumir do
      // card depois de removido.
      ...(atalhos.length > 0 || atalhosIniciais.length > 0 ? { atalhos } : {}),
    };
    startTransition(async () => {
      const r = await updatePipelineConfig(pipeline.id, patch);
      if (r.ok) toast.success(`${pipeline.name} ${t("atualizado.")}`);
      else if (r.error === "mfa_required") irAoDesafioDeMfa();
      else toast.error(`${t("Erro:")} ${r.error}`);
    });
  }


  // ─── A ENTRADA DAS CONVERSAS DO INBOX (#3011) ──────────────────────────
  // Quem pode ser escolhido, o que está escolhido hoje, e o que fazer quando a
  // escolha deixou de valer. A escolha inválida CONTINUA à mostra no seletor
  // (marcada como indisponível) e o aviso diz para onde as conversas estão indo
  // — é o "aviso visível quando falha" que a doutrina pede, e é o que impede a
  // queda para a primeira etapa de virar silêncio.
  const etapasDeEntrada = etapasQueRecebemConversa(etapas);
  // "Ligado" é terceiro estado: sem etapa escolhida não há o que declarar —
  // um ajuste ligado apontando para lugar nenhum cairia na primeira etapa de
  // qualquer forma, e o seletor diz isso mostrando o item padrão.
  const entradaLigada = entradaAtiva && entradaEtapaId !== null;
  const etapaDeclarada = entradaInicial.stage_id;
  const declaradaVale = etapaDeclarada !== null && etapasDeEntrada.some((e) => e.id === etapaDeclarada);
  const escolhaPerdida = entradaInicial.ativa && !declaradaVale;
  const etapaForaDaLista = etapaDeclarada !== null && !declaradaVale;
  const nomeDaEtapaPerdida = etapaForaDaLista
    ? `${etapas.find((e) => e.id === etapaDeclarada)?.name ?? t("Etapa removida")} (${t("indisponível")})`
    : "";

  // O resto do editor, numa função: a tela de sempre o desenha inteiro; o
  // redesign (onda 7) só o monta quando «Mais opções do funil» abre (#3176).
  const restoDoEditor = () => (
    <>
      {/*
        1021 (decisão de 24/11/2026): os motivos de perda são da EMPRESA, iguais em todos os funis.
        O campo saiu daqui; a lista se edita em Configurações › Motivos de perda.
      */}
      <p className="text-xs text-muted-foreground" data-testid="motivos-de-perda-sao-da-empresa">
        {t("Os motivos de perda são da empresa toda.")}{" "}
        <Link href="/app/settings/motivos-de-perda" className="font-medium text-foreground underline underline-offset-2">
          {t("Editar os motivos de perda")}
        </Link>
      </p>

      <div className="space-y-1">
        <Label className="text-xs">{t("Motivos de ganho (separados por vírgula)")}</Label>
        <Input value={wonReasonsText} onChange={(e) => setWonReasonsText(e.target.value)} />
        <p className="text-xs text-muted-foreground">
          {t(
            "Sem motivos cadastrados o motivo de ganho é texto livre. Com a lista, só o que está nela é aceito.",
          )}
        </p>
        <label className="flex items-center gap-2 text-xs">
          <Checkbox
            checked={wonRequired}
            onChange={(e) => setWonRequired(e.target.checked)}
          />
          {t("Exigir motivo de ganho ao fechar como ganho")}
        </label>
      </div>

      <div className="space-y-1">
        <label className="flex items-center gap-2 text-xs">
          <Checkbox
            checked={retomaComoNovo}
            onChange={(e) => setRetomaComoNovo(e.target.checked)}
          />
          {t("Negócio encerrado que volta abre um negócio novo")}
        </label>
        <p className="text-xs text-muted-foreground">
          {t(
            "Desligado, arrastar um negócio perdido ou ganho para uma etapa aberta reabre o mesmo negócio. Ligado, o encerrado fica como está e o quadro oferece criar uma nova tentativa com o mesmo contato.",
          )}
        </p>
      </div>

      <div className="space-y-1">
        <label className="flex items-center gap-2 text-xs">
          <Checkbox
            checked={semResponsavel}
            onChange={(e) => setSemResponsavel(e.target.checked)}
          />
          {t("Negócio novo entra sem responsável")}
        </label>
        <p className="text-xs text-muted-foreground">
          {t(
            "Mesmo que o cliente já tenha um responsável, o negócio novo deste funil entra sem responsável. O responsável do cliente não muda.",
          )}
          {/* No "Só os seus" quem move não enxerga o negócio sem dono: prometer que assume seria falso. */}
          {!soOProprio && (
            <>
              {" "}
              {donoAoMover ? (
                t("Quem mudar o negócio de etapa vira o responsável.")
              ) : (
                <>
                  {t(
                    "Para quem mover o negócio virar o responsável, ligue «Quem move um lead sem responsável passa a ser o responsável» em",
                  )}{" "}
                  <Link
                    href="/app/settings/atendimento"
                    className="font-medium text-foreground underline underline-offset-2"
                  >
                    {t("Configurações › Distribuição de atendimento")}
                  </Link>
                  .
                </>
              )}
            </>
          )}
        </p>
        <p className="text-xs text-text-subtle">
          {visibilidade === "own_and_unassigned" && (
            <>{t("Até alguém assumir, todos os atendentes veem o negócio.")} </>
          )}
          {t("Sem responsável, avisos e tarefas para ele não têm destinatário: escolha pessoas.")}{" "}
          {t("Negócio clonado para este funil mantém o responsável da origem.")}{" "}
          {t(
            "Definir a carteira do cliente, à mão ou pela integração, dá responsável aos negócios abertos dele, inclusive os deste funil.",
          )}
        </p>
        {semResponsavel && soOProprio && (
          <p
            data-testid="aviso-sem-responsavel-so-os-seus"
            className="rounded-md border border-warning/30 bg-warning-bg p-3 text-xs"
          >
            {t(
              "Na visibilidade «Só os seus», negócio sem responsável só aparece para gerentes e administradores: nenhum atendente consegue assumir.",
            )}
          </p>
        )}
      </div>

      {/* ─── A ENTRADA DAS CONVERSAS DO INBOX (#3011) ─────────────────────
          O ajuste existia só no BANCO: a etapa declarada já valia, o fallback
          já era provado — e ninguém conseguia ligar, porque nenhum ponto da
          interface mandava a chave. A doutrina
          (`docs/doctrine/sistema-vivo.md`, invariante 6) pede tela para ver,
          tela para mudar e aviso visível quando falha; a issue #3011 pede a
          escolha na edição do funil.

          A escolha sai daqui no patch de `updatePipelineConfig` — a MESMA porta
          de escrita do resto do settings. A gravação no banco não é reescrita
          aqui: a tela só passa a mandar `entrada_do_inbox`.

          SÓ NO FUNIL QUE O SERVIDOR LÊ: `funilDeEntrada`
          (`lib/leads/nascimento-do-lead.ts`) consulta a chave apenas no funil
          `is_default` e no `is_client_pipeline`. Num funil secundário a escolha
          seria salva e nunca usada, e o aviso diria que as conversas caem numa
          etapa dele, onde elas não entram. Não é `ehFunilPadrao`: ele cai em
          `pipelines[0]` sem padrão, e o servidor ali devolve
          `sem_funil_de_entrada`. */}
      {(pipeline.is_default === true || pipeline.is_client_pipeline === true) && (
      <div className="space-y-1">
        <Label className="text-xs">{t("Novas conversas do Inbox entram em…")}</Label>
        <Select
          value={entradaLigada && entradaEtapaId ? entradaEtapaId : ENTRADA_DO_INBOX_PADRAO}
          onValueChange={(valor) => {
            if (valor === ENTRADA_DO_INBOX_PADRAO) {
              // DESLIGAR NÃO ESQUECE A ETAPA: o identificador fica no estado (e
              // vai no patch), então religar é um clique — não uma escolha nova.
              setEntradaAtiva(false);
              return;
            }
            setEntradaAtiva(true);
            setEntradaEtapaId(valor);
          }}
        >
          <SelectTrigger
            aria-label={t("Etapa de entrada das conversas do Inbox")}
            className="h-8 w-72 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ENTRADA_DO_INBOX_PADRAO}>
              {t("Primeira etapa do funil (padrão)")}
            </SelectItem>
            {/* A etapa declarada que DEIXOU DE VALER continua na lista, marcada.
                Tirá-la da tela apagaria a escolha por baixo de quem a fez — e o
                admin não teria como ver onde ela apontava. Ela some no dia em
                que outra etapa é escolhida. */}
            {etapaForaDaLista && (
              <SelectItem value={etapaDeclarada!}>{nomeDaEtapaPerdida}</SelectItem>
            )}
            {etapasDeEntrada.map((e) => (
              <SelectItem key={e.id} value={e.id}>
                {e.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {t(
            "A conversa nova do Inbox vira card nesta etapa. Sem escolha, ela nasce na primeira etapa do funil — o comportamento de sempre.",
          )}
        </p>
        {/* O AVISO VISÍVEL QUANDO FALHA: a etapa gravada deixou de valer e as
            conversas estão caindo na primeira etapa. O fallback do servidor
            já decide isso (e loga `logger.warn`); o que faltava era quem
            configurou FICAR SABENDO. */}
        {escolhaPerdida && (
          <p role="alert" className="text-xs font-medium text-warning-fg">
            {etapaDeclarada === null
              ? t(
                  "Nenhuma etapa escolhida: as conversas novas estão entrando na primeira etapa do funil.",
                )
              : t(
                  "A etapa escolhida não está mais disponível (arquivada, apagada ou fechada): as conversas novas estão entrando na primeira etapa do funil. Escolha outra para voltar a decidir.",
                )}
          </p>
        )}
      </div>
      )}

      {/* ─── O RECORTE DE ENCERRADOS ANTIGOS (#2995) ──────────────────────
          O quadro traz TODO negócio não arquivado — ganhos e perdas de meses
          atrás inclusive — e num funil com histórico longo ele fica ilegível.
          A opção é POR FUNIL e vem DESLIGADA: quem não ligar continua vendo
          exatamente o que via. O corte é por DATA DE ENCERRAMENTO, e não por
          status: negócio aberto nunca sai (por antigo que seja) e encerrado sem
          data de encerramento fica — a data não existe, e inventá-la tiraria do
          quadro um negócio que ninguém sabe quando fechou. Vale só para o que a
          TELA mostra: nenhum negócio é apagado ou arquivado. */}
      <div className="space-y-1">
        <label className="flex flex-wrap items-center gap-2 text-xs">
          <Checkbox
            checked={ocultarEncerrados}
            onChange={(e) => setOcultarEncerrados(e.target.checked)}
          />
          {t("Esconder do quadro os negócios encerrados há mais de")}
          <Input
            type="number"
            min={DIAS_MINIMO_DO_RECORTE}
            max={DIAS_MAXIMO_DO_RECORTE}
            aria-label={t("Dias de encerrado para esconder do quadro")}
            className="h-8 w-20 text-xs"
            disabled={!ocultarEncerrados}
            value={diasDosEncerrados}
            onChange={(e) => setDiasDosEncerrados(e.target.value)}
          />
          {t("dias")}
        </label>
        <p className="text-xs text-muted-foreground">
          {t(
            "Negócios abertos nunca são escondidos, e negócios encerrados sem data de encerramento ficam no quadro. Nada é apagado ou arquivado: desligar a opção traz todos de volta.",
          )}
        </p>
      </div>

      {/* ─── A COMANDA DO GANHO (#1477) ───────────────────────────────
          Porta do consumidor de `lead.won`. Desligada por padrão, pela régua
          de `docs/doctrine/extensoes.md`: quem não ativar continua com a
          operação inteira, e em loja com checkout o valor do negócio não é
          conta a receber. Sem o módulo `financeiro` instalado (#1907) não
          há comanda, e o interruptor some; o valor salvo no funil fica como
          está, e o consumidor também confere o módulo. */}
      {comandaDisponivel && (
        <div className="space-y-1">
          <label className="flex items-center gap-2 text-xs">
            <Checkbox
              checked={comandaNoGanho}
              onChange={(e) => setComandaNoGanho(e.target.checked)}
            />
            {t("Abrir comanda ao ganhar um negócio neste funil")}
          </label>
          <p className="text-xs text-muted-foreground">
            {t(
              "Desligado, ganhar não mexe no financeiro: loja com checkout, infoproduto e imobiliária não vivem de conta a receber. Ligado, o arrasto para a etapa de ganho e o botão Ganhar abrem uma comanda com o valor e o contato do negócio.",
            )}
          </p>
        </div>
      )}

      {/* ─── OS ATALHOS DO CARD (#3487) ───────────────────────────────
          Botões que abrem outro sistema com o dado do cliente: `tel:` para o
          softphone do PABX (o caso que o telefone como texto não resolve), e
          `https://…?cliente={{erp_id}}` para o app de pedidos. A configuração
          mora no `settings` do funil, como os motivos de perda e os campos —
          nada de tabela nova. O esquema é validado ao salvar (`refine` no
          `pipelineConfigPatchSchema`) e de novo ao renderizar no card. */}
      <EditorDeAtalhos valor={atalhos} onChange={setAtalhos} />

      {/* ─── OS CAMPOS DESTE FUNIL (migration 1015) ───────────────────
          Desde a 1015 os campos são da ORGANIZAÇÃO e se criam em Configurações › Campos
          Personalizados. Aqui fica só a regra do funil: em quais etapas (e ao ganhar/perder)
          cada campo do NEGÓCIO passa a ser exigido. Grava em `settings.campos_obrigatorios`, e o
          banco a junta à definição — o `obrigatorio_em` que `campos-exigidos` lê não mudou. */}
      <div className="space-y-2" data-testid={`obrigatoriedade-${pipeline.id}`}>
        <Label className="text-xs">{t("Campos do negócio neste funil")}</Label>
        <p className="text-xs text-muted-foreground">
          {t("Esconder um campo não apaga o valor: ele continua no negócio e na API. Campo obrigatório fica sempre visível.")}
        </p>
        <p className="text-xs text-muted-foreground">
          {t("Marque em quais etapas cada campo do negócio precisa estar preenchido. Criar, renomear ou excluir campos é em Configurações › Campos Personalizados.")}{" "}
          <Link href="/app/settings/campos-personalizados" className="underline">
            {t("Gerenciar campos em Configurações › Campos Personalizados")}
          </Link>
        </p>
        {camposDoNegocio.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("A empresa ainda não tem campos de negócio.")}</p>
        ) : (
          camposDoNegocio.map((f) => {
            const regra = obrigatorios[f.key];
            const visivel = visiveis.has(f.key);
            const mudar = (proxima: CustomFieldDef["obrigatorio_em"]) => {
              setObrigatorios((atuais) => {
                const copia = { ...atuais };
                if (proxima) copia[f.key] = proxima;
                else delete copia[f.key];
                return copia;
              });
              // Campo obrigatório é sempre visível: exigir um campo o mostra neste funil.
              if (proxima) setVisiveis((atuais) => new Set(atuais).add(f.key));
            };
            const mostrar = (marcado: boolean) => {
              setVisiveis((atuais) => {
                const proximo = new Set(atuais);
                if (marcado) proximo.add(f.key);
                else proximo.delete(f.key);
                return proximo;
              });
              // Esconder tira a obrigatoriedade (o valor gravado no negócio não é apagado).
              if (!marcado) {
                setObrigatorios((atuais) => {
                  const copia = { ...atuais };
                  delete copia[f.key];
                  return copia;
                });
              }
            };
            return (
              <fieldset key={f.key} className="rounded-md border border-border p-2" data-testid={`obrigatorio-${f.key}`}>
                <legend className="px-1 text-xs font-medium">{f.label}</legend>
                <label className="mb-1 flex items-center gap-1 text-xs" data-testid={`visivel-${f.key}`}>
                  <Checkbox
                    aria-label={`${t("Mostrar neste funil")} — ${f.label}`}
                    checked={visivel}
                    onChange={(e) => mostrar(e.target.checked)}
                  />
                  {t("Mostrar neste funil")}
                </label>
                <div className={`flex flex-wrap gap-3 text-xs ${visivel ? "" : "opacity-50"}`}>
                  {etapas.map((etapa) => (
                    <label key={etapa.id} className="flex items-center gap-1">
                      <Checkbox
                        aria-label={`${t("Exigir em")} ${etapa.name} — ${f.label}`}
                        checked={regra?.etapas?.includes(etapa.id) ?? false}
                        onChange={(e) => mudar(comEtapa(regra, etapa.id, e.target.checked))}
                      />
                      {etapa.name}
                      {etapa.is_archived ? ` (${t("arquivada")})` : ""}
                    </label>
                  ))}
                  <label className="flex items-center gap-1">
                    <Checkbox
                      aria-label={`${t("Ao ganhar")} — ${f.label}`}
                      checked={regra?.ao_ganhar === true}
                      onChange={(e) => mudar(comGatilho(regra, "ao_ganhar", e.target.checked))}
                    />
                    {t("Ao ganhar")}
                  </label>
                  <label className="flex items-center gap-1">
                    <Checkbox
                      aria-label={`${t("Ao perder")} — ${f.label}`}
                      checked={regra?.ao_perder === true}
                      onChange={(e) => mudar(comGatilho(regra, "ao_perder", e.target.checked))}
                    />
                    {t("Ao perder")}
                  </label>
                </div>
              </fieldset>
            );
          })
        )}
      </div>

    </>
  );

  const botaoSalvar = (
    <div className="flex sm:justify-end">
      <Button onClick={handleSave} disabled={isPending} className="w-full sm:w-auto">
        {isPending ? t("Salvando…") : t("Salvar vocabulário e campos")}
      </Button>
    </div>
  );

  if (redesign) {
    return (
      <EditorDoRedesign
        pipelineId={pipeline.id}
        deal={deal}
        won={won}
        lost={lost}
        lead={lead}
        setDeal={setDeal}
        setWon={setWon}
        setLost={setLost}
        setLead={setLead}
        botaoSalvar={botaoSalvar}
        restoDoEditor={restoDoEditor}
      />
    );
  }

  return (
    <div className="space-y-4" data-testid={`editor-${pipeline.id}`}>
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{t("Vocabulário e campos")}</h3>
        <LinkDeAjudaDaTela
          caminho={CAMINHO_CAMPOS_PERSONALIZADOS}
          rotulo={t("Como criar campos personalizados")}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {t("Como este funil chama o card nas telas (o Negócio). Ex.: numa loja, o Negócio pode se chamar Pedido.")}
      </p>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="space-y-1">
          <Label className="text-xs">{t("Contato")}</Label>
          <Input value={lead} onChange={(e) => setLead(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">{t("Negócio")}</Label>
          <Input value={deal} onChange={(e) => setDeal(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">{t("Ganho")}</Label>
          <Input value={won} onChange={(e) => setWon(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">{t("Perdido")}</Label>
          <Input value={lost} onChange={(e) => setLost(e.target.value)} />
        </div>
      </div>

      {restoDoEditor()}

      {botaoSalvar}
    </div>
  );
}
