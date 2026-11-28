"use client";

import { useT } from "@/hooks/i18n/useT";
import * as React from "react";
import { DragDropContext, Draggable, Droppable, type DropResult } from "@hello-pangea/dnd";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DotsThree, DragHandle, Info, MagnifyingGlass, Plus } from "@/lib/ui/icons";
import type { GrupoDeRespostas, MessageTemplate } from "@/hooks/inbox/useMessageTemplates";
import { lerRespostaRapidaGravada } from "@/lib/inbox/resposta-rapida";
import { secoesDeRespostas } from "@/lib/templates/grupos";
import {
  abaDa,
  atalhoVisivel,
  filtrarRespostas,
  soltarNaSecao,
  type AbaDeRespostas,
  type FiltroDePasta,
} from "@/lib/redesign/respostas";
import { chaveDaSecao } from "./ListaDeRespostas";
import { EditorDeResposta } from "./EditorDeResposta";

type Selecao = { tipo: "nova"; n: number; pasta: string | null } | { tipo: "item"; id: string; semente?: MessageTemplate };

interface Props {
  /** A lista renderizada (com a ordem otimista do arrasto por cima). */
  templates: MessageTemplate[];
  grupos: GrupoDeRespostas[];
  currentUserId: string;
  canShare: boolean;
  canModify: (template: MessageTemplate) => boolean;
  /** `?modelo=<id>`: escolhe o item e a aba dele. */
  idDoModelo: string | null;
  onExcluir: (template: MessageTemplate, depois: () => void) => void;
  aoSoltar: (resultado: DropResult) => void;
  onNovaPasta: () => void;
  onRenomearPasta: (grupo: GrupoDeRespostas) => void;
  onExcluirPasta: (grupo: GrupoDeRespostas) => void;
  onMoverPasta: (grupo: GrupoDeRespostas, direcao: -1 | 1) => void;
}

/**
 * A TELA DAS RESPOSTAS RÁPIDAS NO REDESIGN (onda 7) — duas colunas como o
 * protótipo v49: a lista (abas Minhas / Da equipe, busca, pastas) e o editor
 * inline. Só monta com a chave ligada; desligada, `TemplatesClient` desenha a
 * tela de sempre.
 *
 * Nada de função nova no dado: as mesmas rotas, a mesma régua de permissão
 * (`canModify`), o mesmo arrasto (só dentro de uma pasta, sem busca) e as
 * mesmas ações de pasta (manager+), recolhidas no "Mais ações" da lista.
 */
export function RespostasRedesign({
  templates,
  grupos,
  currentUserId,
  canShare,
  canModify,
  idDoModelo,
  onExcluir,
  aoSoltar,
  onNovaPasta,
  onRenomearPasta,
  onExcluirPasta,
  onMoverPasta,
}: Props) {
  const t = useT();
  const [aba, setAba] = React.useState<AbaDeRespostas>("minhas");
  const [pasta, setPasta] = React.useState<FiltroDePasta>("todas");
  const [busca, setBusca] = React.useState("");
  // A escolha só muda por AÇÃO (clicar item, Nova, Apagar, Cancelar, link):
  // filtrar a lista nunca troca a resposta aberta no editor.
  const [selecao, setSelecao] = React.useState<Selecao>(() => {
    const primeira = templates.find((r) => abaDa(r, currentUserId) === "minhas");
    return primeira ? { tipo: "item", id: primeira.id } : { tipo: "nova", n: 0, pasta: null };
  });
  const [abertoPelaUrl, setAbertoPelaUrl] = React.useState(false);
  const [versao, setVersao] = React.useState(0);

  const gruposOrdenados = React.useMemo(
    () => [...grupos].sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0) || a.name.localeCompare(b.name)),
    [grupos],
  );
  const conhecidos = React.useMemo(() => new Set(grupos.map((g) => g.id)), [grupos]);
  const nomeDaPasta = (template: MessageTemplate) =>
    template.grupo_id && conhecidos.has(template.grupo_id)
      ? grupos.find((g) => g.id === template.grupo_id)?.name ?? null
      : null;

  const visiveis = React.useMemo(
    () => filtrarRespostas(templates, { eu: currentUserId, aba, pasta, busca, gruposConhecidos: conhecidos }),
    [templates, currentUserId, aba, pasta, busca, conhecidos],
  );
  const contagem = React.useMemo(() => {
    let minhas = 0;
    for (const r of templates) if (abaDa(r, currentUserId) === "minhas") minhas++;
    return { minhas, equipe: templates.length - minhas };
  }, [templates, currentUserId]);
  const temSemPasta = templates.some((r) => !(r.grupo_id && conhecidos.has(r.grupo_id)));

  // O link `?modelo=` escolhe o item quando a lista o tiver (ela chega depois).
  // Ajuste de estado no render, uma vez só (`abertoPelaUrl`), sem efeito.
  const alvoDoLink = !abertoPelaUrl && idDoModelo ? templates.find((r) => r.id === idDoModelo) : undefined;
  if (alvoDoLink) {
    setAbertoPelaUrl(true);
    setAba(abaDa(alvoDoLink, currentUserId));
    setSelecao({ tipo: "item", id: alvoDoLink.id });
  }

  /** O que o editor mostra: a escolha; se ela sumiu da lista, "nova". */
  const emEdicao: MessageTemplate | null =
    selecao.tipo === "item" ? (templates.find((r) => r.id === selecao.id) ?? selecao.semente ?? null) : null;
  const modoNova = emEdicao === null;
  const chaveDoEditor = modoNova ? `nova-${selecao.tipo === "nova" ? selecao.n : 0}` : `${emEdicao.id}-${versao}`;

  /** A escolha padrão depois de apagar/cancelar: a primeira visível, ou "nova". */
  const padrao = (excluir?: string): Selecao => {
    const primeira = visiveis.find((r) => r.id !== excluir);
    return primeira ? { tipo: "item", id: primeira.id } : { tipo: "nova", n: Date.now(), pasta: null };
  };

  const nova = () => {
    setAba("minhas");
    setSelecao({ tipo: "nova", n: Date.now(), pasta: typeof pasta === "object" ? pasta.grupoId : null });
  };

  /* ── Arrasto: só dentro de UMA pasta (ou na lista plana), sem busca ─────── */
  const secoes = secoesDeRespostas(templates, grupos);
  const pastaDoArrasto: GrupoDeRespostas | null | undefined = !secoes
    ? undefined
    : pasta === "sem"
      ? null
      : typeof pasta === "object"
        ? (grupos.find((g) => g.id === pasta.grupoId) ?? undefined)
        : undefined;
  const podeArrastar = busca.trim() === "" && (!secoes ? pasta === "todas" : pastaDoArrasto !== undefined);
  const chaveDoArrasto = !secoes ? "respostas-rapidas" : pastaDoArrasto !== undefined ? chaveDaSecao(pastaDoArrasto) : "";
  const idsDaSecao = !secoes
    ? templates.map((r) => r.id)
    : (secoes.find((s) => chaveDaSecao(s.grupo) === chaveDoArrasto)?.respostas.map((r) => r.id) ?? []);

  const aoSoltarNoRecorte = (resultado: DropResult) => {
    const traduzido = soltarNaSecao(resultado, visiveis.map((r) => r.id), idsDaSecao);
    if (traduzido) aoSoltar({ ...resultado, ...traduzido } as DropResult);
  };

  const grupoDoFiltro = typeof pasta === "object" ? (gruposOrdenados.find((g) => g.id === pasta.grupoId) ?? null) : null;
  const indiceDoGrupo = grupoDoFiltro ? gruposOrdenados.indexOf(grupoDoFiltro) : -1;

  const filtrando = busca.trim() !== "" || pasta !== "todas";
  const vazioTitulo = filtrando
    ? t("Nada encontrado")
    : aba === "minhas"
      ? t("Você ainda não tem respostas")
      : t("A equipe ainda não compartilhou nada");
  const vazioTexto = filtrando
    ? t("Tente outra palavra ou outra pasta.")
    : aba === "minhas"
      ? t("Clique em Nova resposta para criar a primeira.")
      : t("Quando alguém compartilhar uma resposta, ela aparece aqui.");

  const item = (template: MessageTemplate) => {
    const leitura = lerRespostaRapidaGravada(template);
    const resumo = !leitura.ok
      ? t("Resposta rápida sem conteúdo")
      : leitura.texto.trim() !== ""
        ? leitura.texto.replace(/\s*\n\s*/g, " ")
        : leitura.audios > 0
          ? t("Resposta rápida de áudio")
          : t("Resposta rápida de imagem");
    const nomePasta = nomeDaPasta(template);
    const atalho = atalhoVisivel(template.shortcut);
    return { leitura, resumo, nomePasta, atalho };
  };

  return (
    <div data-rd-respostas="tela">
      <header data-rd-respostas="cabecalho">
        <div>
          <h1>{t("Respostas rápidas")}</h1>
          <p>{t("Scripts salvos para responder mais rápido, seus ou da equipe.")}</p>
        </div>
        <Button type="button" onClick={nova}>
          <Plus /> {t("Nova resposta")}
        </Button>
      </header>

      <div role="note" data-rd-respostas="aviso">
        <Info size={16} aria-hidden />
        <span>
          {t("Na conversa, digite")} <span data-rd-respostas="atalho">/</span>{" "}
          {t("para usar uma resposta rápida.")}
        </span>
      </div>

      <div data-rd-respostas="colunas">
        <section aria-label={t("Lista de respostas")} data-rd-respostas="lista">
          <div data-rd-respostas="abas">
            <button
              type="button"
              data-rd-respostas="aba"
              aria-pressed={aba === "minhas"}
              onClick={() => setAba("minhas")}
            >
              {t("Minhas")}
              <span data-rd-respostas="contagem">{contagem.minhas}</span>
            </button>
            <button
              type="button"
              data-rd-respostas="aba"
              aria-pressed={aba === "equipe"}
              onClick={() => setAba("equipe")}
            >
              {t("Da equipe")}
              <span data-rd-respostas="contagem">{contagem.equipe}</span>
            </button>
            {canShare && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("Mais ações")}
                    title={t("Mais ações")}
                    data-rd-respostas="mais-acoes"
                  >
                    <DotsThree size={18} weight="bold" aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={onNovaPasta}>{t("Nova pasta")}</DropdownMenuItem>
                  {grupoDoFiltro && (
                    <>
                      <DropdownMenuItem onSelect={() => onRenomearPasta(grupoDoFiltro)}>
                        {t("Renomear pasta")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={indiceDoGrupo <= 0}
                        onSelect={() => onMoverPasta(grupoDoFiltro, -1)}
                      >
                        {t("Mover pasta para cima")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={indiceDoGrupo === gruposOrdenados.length - 1}
                        onSelect={() => onMoverPasta(grupoDoFiltro, 1)}
                      >
                        {t("Mover pasta para baixo")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => {
                          onExcluirPasta(grupoDoFiltro);
                          setPasta("todas");
                        }}
                      >
                        {t("Excluir pasta")}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>

          <div data-rd-respostas="filtros">
            <div data-rd-respostas="busca">
              <MagnifyingGlass size={16} aria-hidden />
              <input
                type="search"
                aria-label={t("Buscar resposta")}
                placeholder={t("Buscar por título, atalho ou texto…")}
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
              />
            </div>
            {gruposOrdenados.length > 0 && (
              <div data-rd-respostas="pastas">
                <button
                  type="button"
                  data-rd-respostas="pasta"
                  aria-pressed={pasta === "todas"}
                  onClick={() => setPasta("todas")}
                >
                  {t("Todas")}
                </button>
                {gruposOrdenados.map((grupo) => {
                  const on = typeof pasta === "object" && pasta.grupoId === grupo.id;
                  return (
                    <button
                      key={grupo.id}
                      type="button"
                      data-rd-respostas="pasta"
                      aria-pressed={on}
                      onClick={() => setPasta({ grupoId: grupo.id })}
                    >
                      {grupo.name}
                    </button>
                  );
                })}
                {temSemPasta && (
                  <button
                    type="button"
                    data-rd-respostas="pasta"
                    aria-pressed={pasta === "sem"}
                    onClick={() => setPasta("sem")}
                  >
                    {t("Sem pasta")}
                  </button>
                )}
              </div>
            )}
          </div>

          <div data-rd-respostas="itens">
            {visiveis.length === 0 ? (
              <div data-rd-respostas="vazio">
                <strong>{vazioTitulo}</strong>
                <span>{vazioTexto}</span>
                {filtrando && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setBusca("");
                      setPasta("todas");
                    }}
                  >
                    {t("Limpar busca e pasta")}
                  </Button>
                )}
              </div>
            ) : (
              <DragDropContext onDragEnd={aoSoltarNoRecorte}>
                <Droppable droppableId={chaveDoArrasto || "respostas-rapidas"} isDropDisabled={!podeArrastar}>
                  {(provided) => (
                    <ul ref={provided.innerRef} {...provided.droppableProps}>
                      {visiveis.map((template, indice) => {
                        const { leitura, resumo, nomePasta, atalho } = item(template);
                        const aberto = !modoNova && emEdicao?.id === template.id;
                        const arrastavel = podeArrastar && canModify(template);
                        return (
                          <Draggable
                            key={template.id}
                            draggableId={template.id}
                            index={indice}
                            isDragDisabled={!arrastavel}
                          >
                            {(drag, estado) => (
                              <li
                                ref={drag.innerRef}
                                {...drag.draggableProps}
                                data-rd-respostas="item"
                                data-aberto={aberto ? "true" : undefined}
                                data-arrastando={estado.isDragging ? "true" : undefined}
                              >
                                <button
                                  type="button"
                                  aria-pressed={aberto}
                                  onClick={() => setSelecao({ tipo: "item", id: template.id })}
                                >
                                  <span data-rd-respostas="item-topo">
                                    {atalho && <span data-rd-respostas="atalho">{atalho}</span>}
                                    <span data-rd-respostas="item-titulo">{template.title}</span>
                                    {template.owner_user_id === null && (
                                      <span data-rd-respostas="selo-compartilhada">{t("Compartilhada")}</span>
                                    )}
                                  </span>
                                  <span data-rd-respostas="item-resumo">{resumo}</span>
                                  {(nomePasta || (leitura.ok && (leitura.audios > 0 || leitura.imagens > 0))) && (
                                    <span data-rd-respostas="item-meta">
                                      {nomePasta && <span data-rd-respostas="selo-pasta">{nomePasta}</span>}
                                      {leitura.ok && leitura.audios > 0 && (
                                        <span data-rd-respostas="selo-pasta">{t("Áudio")}</span>
                                      )}
                                      {leitura.ok && leitura.imagens > 0 && (
                                        <span data-rd-respostas="selo-pasta">
                                          {t("Imagens")} {leitura.imagens}
                                        </span>
                                      )}
                                    </span>
                                  )}
                                </button>
                                {arrastavel && (
                                  <span
                                    {...drag.dragHandleProps}
                                    aria-label={t("Arrastar para reordenar")}
                                    data-rd-respostas="alca"
                                  >
                                    <DragHandle size={14} aria-hidden />
                                  </span>
                                )}
                              </li>
                            )}
                          </Draggable>
                        );
                      })}
                      {provided.placeholder}
                    </ul>
                  )}
                </Droppable>
              </DragDropContext>
            )}
          </div>
        </section>

        <EditorDeResposta
          key={chaveDoEditor}
          template={emEdicao}
          podeEditar={emEdicao ? canModify(emEdicao) : true}
          canShare={canShare}
          grupos={gruposOrdenados}
          nomeDaPasta={emEdicao ? nomeDaPasta(emEdicao) : null}
          pastaInicial={selecao.tipo === "nova" ? selecao.pasta : null}
          aoCriar={(criado) => setSelecao({ tipo: "item", id: criado.id, semente: criado })}
          onCancelar={() => {
            if (modoNova) setSelecao(padrao());
            else setVersao((v) => v + 1);
          }}
          onApagar={(template) => onExcluir(template, () => setSelecao(padrao(template.id)))}
        />
      </div>
    </div>
  );
}
