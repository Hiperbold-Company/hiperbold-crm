"use client";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { useT } from "@/hooks/i18n/useT";
import { AcoesNoCelular, MenuDeAcoes } from "@/components/shell/AcoesNoCelular";
import { FiltrosNoCelular } from "@/components/shell/FiltrosNoCelular";
import { ArrowsClockwise, Columns, DownloadSimple, Plus, MagnifyingGlass, UploadSimple, UsersThree } from "@/lib/ui/icons";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ErroComRetry } from "@/components/empty/ErroComRetry";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useContactList } from "@/hooks/contacts/useContactList";
import { useContactCount } from "@/hooks/contacts/useContactCount";
import { useContactFilterOptions } from "@/hooks/contacts/useContactFilterOptions";
import { useContactTagVocabulary } from "@/hooks/contacts/useContactTagVocabulary";
import { useBulkDeleteContacts } from "@/hooks/contacts/useBulkDeleteContacts";
import { useBuscaNaUrl } from "@/hooks/contacts/useBuscaNaUrl";
import { useBulkContacts, type AcaoEmLoteDeContatos } from "@/hooks/contacts/useBulkContacts";
import { useMarcaDoRedesign } from "@/components/contacts/useMarcaDoRedesign";
import { useRedesign } from "@/lib/redesign/contexto";
import { ContactsTable } from "@/components/contacts/ContactsTable";
import { BarraDeContatosEmLote } from "@/components/contacts/BarraDeContatosEmLote";
import { PontoDaEtiqueta } from "@/components/tags/PontoDaEtiqueta";
import { NewContactDialog } from "@/components/contacts/NewContactDialog";
import { ImportContactsDialog } from "@/components/contacts/ImportContactsDialog";
import { AbaImportacoesDeContatos } from "@/components/contacts/AbaImportacoesDeContatos";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SyncPhoneContactsDialog } from "@/components/contacts/SyncPhoneContactsDialog";
import { TAG_DE_CLIENTE } from "@/lib/contacts/cliente";
import { useActiveOrg, usePermission, useUser } from "@/hooks/auth/AuthProvider";
import { roleAtLeast } from "@/lib/auth/types";
import { FiltrosAvancadosDeContatos } from "@/components/contacts/FiltrosAvancadosDeContatos";
import { ExcluirContatosEmLoteDialog } from "@/components/contacts/ExcluirContatosEmLoteDialog";
import { baixarArquivoDoFiltro, baixarCsvDeContatos } from "@/lib/contacts/baixar-csv";
import { FalhaNoDownload } from "@/lib/http/baixar-arquivo";
import { ORIGENS_DE_CONTATO } from "@/lib/contacts/origens";
import {
  filtrosFromParams,
  filtrosParaCorpo,
  filtrosToParams,
  quantidadeDeFiltros,
  type FiltrosDaTela,
  type MudancaDeFiltros,
} from "@/lib/contacts/filtros-url";
import { queryDaExportacao, type FormatoDeExport } from "@/lib/contacts/exportar";
import { ORIGEM_AGENDA_DO_CELULAR } from "@/lib/leads/origem-do-contato";
import { MergeDialog } from "@/components/contacts/MergeDialog";
import { PersonalizarColunasDialog } from "@/components/contacts/PersonalizarColunasDialog";
import { useColunasDeContatos } from "@/hooks/contacts/useColunasDeContatos";
import { pedeUtm } from "@/lib/contacts/colunas-da-lista";
import { lerEscolhaSalva, preSelecaoDaExportacao, salvarEscolha } from "@/lib/contacts/colunas-da-exportacao";
import { EmptyContacts } from "@/components/empty";
import type { ContactOrderBy } from "@/lib/schemas/contacts";
import { LinkDeAjudaDaTela } from "@/components/ajuda/LinkDeAjudaDaTela";

const SOURCE_OPTIONS: Array<{ value: string | undefined; label: string }> = [
  { value: undefined, label: "Todas as origens" },
  ...ORIGENS_DE_CONTATO,
  { value: ORIGEM_AGENDA_DO_CELULAR, label: "Agenda do celular" },
];

const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;

/**
 * As colunas do v49 (redesign ligado) para quem NUNCA personalizou: Nome,
 * Telefone, E-mail, Tags, Origem, Última atividade. Quem escolheu as suas
 * continua com elas; desligado, o padrão de sempre.
 */
const COLUNAS_DO_V49 = ["nome", "telefone", "email", "tags", "origem", "ultima_atividade", "acoes"];

export function ContactsListClient() {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const rd = useMarcaDoRedesign();
  const ligado = useRedesign();
  const clientesLigado = useActiveOrg()?.cliente_pela_agenda === true;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // Os filtros moram na URL: recarregar, voltar e compartilhar o link mantêm a lista.
  // `toString()` e não o objeto: o hook devolve uma instância nova a cada render.
  const chaveDaUrl = searchParams.toString();
  const filtros = useMemo<FiltrosDaTela>(
    () => filtrosFromParams(new URLSearchParams(chaveDaUrl)),
    [chaveDaUrl],
  );
  const { search, source } = filtros;
  // VÁRIAS etiquetas com E/OU (#1274, upstream) e "só pessoais" (spec 21, etapa 15),
  // morando na URL como os outros filtros (`?tag=a&tag=b&modo=ou&pessoais=true`): a
  // lista, a contagem, a exclusão e a exportação de "todos do filtro" falam o mesmo objeto.
  const tags = useMemo(() => filtros.tag ?? [], [filtros.tag]);
  const tagMode = filtros.modo;
  const soPessoais = filtros.pessoais === true;
  const [orderBy, setOrderBy] = useState<ContactOrderBy>("last_activity_at");
  const [orderDir, setOrderDir] = useState<"asc" | "desc">("desc");
  const [limit, setLimit] = useState<number>(25);
  // Redesign: a lista vira PÁGINAS (Anterior/Próxima) sobre as mesmas páginas do cursor.
  const [pagina, setPagina] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [duplicadosOpen, setDuplicadosOpen] = useState(false);
  const [colunasOpen, setColunasOpen] = useState(false);
  // As colunas que ESTE usuário escolheu (salvas no servidor, `user_preferences`).
  const { colunas, padrao: colunasPadrao } = useColunasDeContatos();

  const podeExcluirEmLote = usePermission("contact.bulk_delete");
  const podeExportar = usePermission("contact.export");
  // Permissões por perfil: o botão segue `POST /api/v1/contacts/import`.
  const podeImportar = usePermission("contatos.importar");
  // Aba "Importações" (novo visual): só quem pode importar a vê, e a rota recusa o resto.
  const [aba, setAba] = useState<"contatos" | "importacoes">("contatos");
  const emImportacoes = ligado && podeImportar && aba === "importacoes";
  const [selecionados, setSelecionados] = useState<ReadonlySet<string>>(new Set());
  const [todosDoFiltro, setTodosDoFiltro] = useState(false);
  const [confirmarExclusao, setConfirmarExclusao] = useState(false);
  const [exportando, setExportando] = useState(false);
  // "Exportar CSV" da barra abre o painel de colunas no modo exportar (a pré-seleção é calculada
  // na abertura: a última escolha deste usuário ou as colunas da tela).
  const [colunasDaExportacao, setColunasDaExportacao] = useState<string[] | null>(null);
  const usuario = useUser();
  const papelDaOrganizacao = useActiveOrg()?.role ?? null;
  // O mesmo piso da rota (`podeVerCpf`): só gerente ou acima vê o CPF, então só a ele a coluna é oferecida.
  const exportaCpf = roleAtLeast(papelDaOrganizacao, "manager");
  const exclusaoEmLote = useBulkDeleteContacts();

  /** Troca parte dos filtros na URL (`undefined` apaga a chave). */
  const mudarFiltros = useCallback(
    (mudanca: MudancaDeFiltros) => {
      const proximo = filtrosToParams({ ...filtros, ...mudanca } as FiltrosDaTela);
      const qs = proximo.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [filtros, pathname, router],
  );

  // A caixa é estado local; a URL a segue sem nunca reescrevê-la no meio da digitação.
  const busca = useBuscaNaUrl(search ?? "", (texto) => mudarFiltros({ search: texto || undefined }));
  const searchInput = busca.texto;

  // Os UTMs vêm dos negócios: só são buscados quando alguma coluna de UTM está na tela.
  const comUtm = pedeUtm(colunas);
  const listFilters = useMemo(
    () => ({ ...filtros, tagMode, order_by: orderBy, order_dir: orderDir, limit, com_utm: comUtm }),
    [filtros, tagMode, orderBy, orderDir, limit, comUtm],
  );
  const q = useContactList(listFilters);
  const contagem = useContactCount(filtros);
  const opcoesDeFiltro = useContactFilterOptions();
  const totalDoFiltro = contagem.data;
  const camposDoContato = useMemo(() => opcoesDeFiltro.data?.campos?.contato ?? [], [opcoesDeFiltro.data]);
  const rotulosDeCampo = useMemo(
    () => new Map(camposDoContato.map((c) => [c.key, c.label] as const)),
    [camposDoContato],
  );
  // Para exportar: os campos da amostra MAIS os definidos pela organização (rótulo da definição vence).
  const camposParaExportar = useMemo(() => {
    const porChave = new Map(camposDoContato.map((c) => [c.key, c] as const));
    for (const d of opcoesDeFiltro.data?.campos?.contato_definidos ?? []) porChave.set(d.key, d);
    return [...porChave.values()].sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
  }, [camposDoContato, opcoesDeFiltro.data]);

  // Outro filtro = outro conjunto: a seleção não atravessa.
  const chaveDosFiltros = filtrosToParams(filtros).toString();
  useEffect(() => {
    setSelecionados(new Set());
    setTodosDoFiltro(false);
    setPagina(0);
  }, [chaveDosFiltros]);

  // LOTE (#2484, fatia F3): a seleção múltipla e a barra de ações dos contatos.
  // O portão de tela é o MESMO piso da edição individual (`contact.update` —
  // agent+); quem só lê nem vê a barra. (A rota ainda valida por conta própria:
  // este portão é de tela, a fonte da regra é a API.)
  const podeAgirEmLote = usePermission("contact.update");
  const podeMudarResponsavel = usePermission("contact.carteira");
  const lote = useBulkContacts();

  // Uma seleção só na tela (a de excluir/exportar, que conhece "todos do
  // filtro"); as ações em lote do upstream usam os ids explícitos dela.
  const rodarLote = useCallback(
    (args: AcaoEmLoteDeContatos) => {
      const ids = Array.from(selecionados);
      if (ids.length === 0) return;
      lote.mutate(
        { ids, ...args },
        {
          // A seleção é limpa depois do lote, aconteça o que acontecer: manter
          // marcados os contatos recusados (de outra organização, inexistentes)
          // deixaria a barra no lugar mensageando um lote que não existe mais.
          onSuccess: () => {
            setSelecionados(new Set());
            setTodosDoFiltro(false);
          },
        },
      );
    },
    [lote, selecionados],
  );

  const allContacts = useMemo(
    () => q.data?.pages.flatMap((p) => p.data) ?? [],
    [q.data],
  );
  // O que a tabela mostra: tudo o que foi carregado (desligado) ou só a página
  // escolhida (ligado). A seleção da página segue o que está na tela.
  const paginasCarregadas = q.data?.pages.length ?? 0;
  const contatosNaTela = useMemo(
    () => (ligado ? (q.data?.pages[Math.min(pagina, Math.max(paginasCarregadas - 1, 0))]?.data ?? []) : allContacts),
    [ligado, q.data, pagina, paginasCarregadas, allContacts],
  );

  // As etiquetas em uso na ORGANIZAÇÃO (a mesma fonte do filtro do Inbox), não
  // só as da página carregada: quando a primeira página não tinha contato com
  // etiqueta, o filtro de Tag ficava desativado (patch 2.10.5).
  const orgIdDoVocabulario = useActiveOrg()?.orgId ?? null;
  const vocabularioDeTags = useContactTagVocabulary(orgIdDoVocabulario);
  const tagOptions = useMemo(() => {
    const set = new Set<string>();
    for (const tag of vocabularioDeTags.data ?? []) set.add(tag);
    for (const c of allContacts) for (const tag of c.tags) set.add(tag);
    // As etiquetas filtradas na URL continuam na lista mesmo que a página carregada não as mostre.
    for (const tag of tags) set.add(tag);
    // `cliente` na lista mesmo que nenhum contato da página carregada a tenha —
    // COM A REGRA LIGADA. As demais opções saem do que já foi paginado — o que
    // basta para etiqueta que a equipe criou e usa em bloco, e falha justamente
    // para esta, que o sistema escreve sozinho e cujo primeiro uso é "filtrar
    // quem já é cliente" numa base grande, onde a primeira página pode não ter
    // nenhum. Desligada, a opção fixa ofereceria um filtro de uma regra que não
    // roda; quem já tem a etiqueta continua aparecendo pela linha de cima.
    if (clientesLigado) set.add(TAG_DE_CLIENTE);
    return Array.from(set).sort();
  }, [allContacts, clientesLigado, tags, vocabularioDeTags.data]);

  const handleSort = useCallback(
    (column: ContactOrderBy) => {
      setPagina(0);
      if (column === orderBy) {
        setOrderDir((d) => (d === "asc" ? "desc" : "asc"));
      } else {
        setOrderBy(column);
        setOrderDir(column === "display_name" ? "asc" : "desc");
      }
    },
    [orderBy],
  );

  // ── Seleção em lote ───────────────────────────────────────────────────────
  const selecaoDisponivel = podeExcluirEmLote || podeExportar || podeAgirEmLote;
  // Contato anonimizado (LGPD) aparece na lista, com o selo, mas não entra no lote nem na exportação.
  const idsCarregados = useMemo(
    () => contatosNaTela.filter((c) => !c.is_anonymized).map((c) => c.id),
    [contatosNaTela],
  );
  const quantidadeSelecionada = todosDoFiltro ? (totalDoFiltro ?? 0) : selecionados.size;
  const selecaoAtiva = selecaoDisponivel && quantidadeSelecionada > 0;
  const paginaInteiraMarcada =
    idsCarregados.length > 0 && idsCarregados.every((id) => selecionados.has(id));
  // A faixa do Gmail: com a página inteira marcada e mais resultados no filtro, oferece "todos".
  const faixaDeTodosDoFiltro =
    selecaoDisponivel &&
    (todosDoFiltro || (paginaInteiraMarcada && (totalDoFiltro ?? 0) > idsCarregados.length));
  // No modo "todos do filtro" as linhas mostradas aparecem marcadas.
  const idsMarcadosNaTabela = useMemo<ReadonlySet<string>>(
    () => (todosDoFiltro ? new Set(idsCarregados) : selecionados),
    [todosDoFiltro, idsCarregados, selecionados],
  );

  const irParaPagina = useCallback(
    (n: number) => {
      setPagina(n);
      if (!todosDoFiltro) setSelecionados(new Set());
    },
    [todosDoFiltro],
  );

  const limparSelecao = useCallback(() => {
    setSelecionados(new Set());
    setTodosDoFiltro(false);
  }, []);

  const alternarContato = useCallback(
    (id: string) => {
      if (todosDoFiltro) {
        // Desmarcar uma linha sai do "todos do filtro": vira seleção explícita do que está carregado.
        setTodosDoFiltro(false);
        setSelecionados(new Set(idsCarregados.filter((x) => x !== id)));
        return;
      }
      setSelecionados((atual) => {
        const proximo = new Set(atual);
        if (proximo.has(id)) proximo.delete(id);
        else proximo.add(id);
        return proximo;
      });
    },
    [todosDoFiltro, idsCarregados],
  );

  const alternarPagina = useCallback(
    (marcar: boolean) => {
      setTodosDoFiltro(false);
      setSelecionados(marcar ? new Set(idsCarregados) : new Set());
    },
    [idsCarregados],
  );

  async function excluirSelecionados() {
    const alvo = todosDoFiltro
      ? { filtro: filtrosParaCorpo(filtros), esperado: totalDoFiltro ?? 0 }
      : { ids: [...selecionados] };
    try {
      const r = await exclusaoEmLote.mutateAsync(alvo);
      toast.success(
        r.excluidos === 1
          ? t("1 contato excluído.")
          : `${r.excluidos.toLocaleString(tagDoIdioma)} ${t("contatos excluídos.")}`,
      );
      if (r.ignorados > 0) {
        toast.warning(
          `${r.ignorados.toLocaleString(tagDoIdioma)} ${t("não foram excluídos: anonimizados ou já mesclados.")}`,
        );
      }
      if (r.bloqueados > 0) {
        toast.warning(
          `${r.bloqueados.toLocaleString(tagDoIdioma)} ${t("não foram excluídos: têm negócio em aberto, compromisso na agenda ou outras fichas unidas.")}`,
        );
      }
      limparSelecao();
    } catch {
      // o hook já mostrou o erro; a lista é recarregada e a seleção fica para nova tentativa
    } finally {
      setConfirmarExclusao(false);
    }
  }

  function abrirExportacao() {
    setColunasDaExportacao(
      preSelecaoDaExportacao({
        salvas: lerEscolhaSalva(usuario.id),
        daTela: colunas,
        comCpf: exportaCpf,
        camposDisponiveis: new Set(camposParaExportar.map((c) => c.key)),
      }),
    );
  }

  async function exportar(colunasEscolhidas: string[]) {
    setExportando(true);
    try {
      salvarEscolha(usuario.id, colunasEscolhidas);
      const r = await baixarCsvDeContatos(
        todosDoFiltro
          ? { filtro: filtrosParaCorpo(filtros), esperado: totalDoFiltro ?? undefined, colunas: colunasEscolhidas }
          : { ids: [...selecionados], colunas: colunasEscolhidas },
      );
      setColunasDaExportacao(null);
      toast.success(
        `${r.linhas.toLocaleString(tagDoIdioma)} ${r.linhas === 1 ? t("contato exportado") : t("contatos exportados")} (${r.arquivo}).`,
      );
    } catch (err) {
      toast.error(t(err instanceof Error ? err.message : "Não foi possível exportar os contatos."));
    } finally {
      setExportando(false);
    }
  }

  /**
   * O arquivo do conjunto filtrado inteiro (CSV ou vCard), sem precisar
   * selecionar: os filtros simples da lista viajam na query (busca, etiquetas em
   * E/OU, origem, pessoais). Com filtro avançado ligado o menu some — a rota não
   * os conhece, e o arquivo sairia maior que a lista; aí vale "selecionar todos
   * do filtro".
   */
  const filtrosAvancadosLigados =
    quantidadeDeFiltros(filtros) - [search, tags.length > 0, source, soPessoais].filter(Boolean).length > 0;
  const exportarArquivo = useCallback(
    (formato: FormatoDeExport) => {
      const qs = queryDaExportacao(formato, {
        search,
        tags,
        tagMode,
        source,
        pessoais: soPessoais,
        order_by: orderBy,
        order_dir: orderDir,
      });
      // Por `fetch`, para a tela LER o aviso de arquivo parcial
      // (`X-Export-Truncado`) — navegar até a rota baixava, mas o aviso ficava
      // só no sufixo do nome — e para a recusa virar toast, não JSON na tela.
      void (async () => {
        try {
          const r = await baixarArquivoDoFiltro(qs, formato === "csv" ? "contatos.csv" : "contatos.vcf");
          if (r.truncado) {
            toast.warning(
              t(
                "A exportação passou do limite e o arquivo saiu parcial. Use os filtros para exportar o restante em partes.",
              ),
            );
          }
        } catch (err) {
          toast.error(
            err instanceof FalhaNoDownload && err.mensagemDoServidor
              ? err.mensagemDoServidor
              : t("Não foi possível exportar os contatos."),
          );
        }
      })();
    },
    [search, tags, tagMode, source, soPessoais, orderBy, orderDir, t],
  );

  /**
   * Salvar na agenda do celular os contatos MARCADOS (#5011).
   *
   * `POST` com os ids no corpo, e não um link com filtros como o export: a
   * seleção passa de 30 UUIDs e não cabe numa URL. A resposta é o `.vcf`, que
   * vira download pelo mesmo gesto do export — o celular, ao abrir o arquivo,
   * oferece salvar na agenda com o nome que o CRM deu ao contato.
   */
  const salvarNaAgendaDoCelular = useCallback(async () => {
    const ids = Array.from(selecionados);
    if (ids.length === 0) return;
    const falhou = t("Não foi possível preparar os contatos para a agenda do celular.");
    try {
      const resposta = await fetch("/api/v1/contacts/para-a-agenda-do-celular", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!resposta.ok) {
        const corpo = (await resposta.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        toast.error(corpo?.error?.message ?? falhou);
        return;
      }
      const arquivo = await resposta.blob();
      const disposicao = resposta.headers.get("Content-Disposition") ?? "";
      const nome = /filename="([^"]+)"/.exec(disposicao)?.[1] ?? "contatos.vcf";
      const url = URL.createObjectURL(arquivo);
      const link = document.createElement("a");
      link.href = url;
      link.download = nome;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      toast.error(falhou);
    }
  }, [selecionados, t]);

  const menuExportar = (
    <>
            {/*
              A porta de VOLTA do mesmo dado: importar sem exportar deixava o CRM
              como saída única (SSH + psql), e o celular nem importa CSV — importa
              vCard. Os dois formatos moram num menu porque são dois arquivos
              diferentes para dois destinos diferentes, e um botão por formato
              dobraria a largura do header numa tela de 390px.
            */}
            {podeExportar && !filtrosAvancadosLigados && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline">
                    <DownloadSimple size={16} weight="bold" aria-hidden />
                    <span>{t("Exportar")}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => exportarArquivo("csv")}>
                    {t("Exportar CSV")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => exportarArquivo("vcf")}>
                    {t("Exportar vCard")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
    </>
  );


  // As peças dos filtros, montadas uma vez: desligado elas saem na ordem de
  // sempre; ligado, Tag e Origem à vista e o resto em "Mais filtros".
  const rotuloDaOrigem = ligado
    ? source
      ? `${t("Origem")}: ${t(SOURCE_OPTIONS.find((s) => s.value === source)?.label ?? "Origem")}`
      : `${t("Origem")}: ${t("todas")}`
    : t(SOURCE_OPTIONS.find((s) => s.value === source)?.label ?? "Origem");
  const filtroDeTag = (
    <>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" disabled={tagOptions.length === 0}>
              {tags[0] ? <PontoDaEtiqueta tag={tags[0]} className="mr-2" /> : null}
              {/* Resumo, e não a lista inteira: o gatilho tem a largura do filtro de
                  origem ao lado. Uma etiqueta mostra o nome; duas mostram a
                  primeira e o resto em contagem. */}
              {tags.length === 0
                ? `${t("Tag")}: ${t("todas")}`
                : tags.length === 1
                  ? `${t("Tag")}: ${tags[0]}`
                  : `${t("Tag")}: ${tags[0]} +${tags.length - 1}`}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel>{t("Tag")}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => mudarFiltros({ tag: undefined, modo: undefined })}>
              {t("Todas")}
            </DropdownMenuItem>
            {/* O E/OU só aparece com DUAS etiquetas: com uma só o parâmetro não
                muda o resultado, e um controle que não muda nada é pior do que
                nenhum. */}
            {tags.length > 1 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup
                  value={tagMode === "ou" ? "ou" : "e"}
                  onValueChange={(modo) => mudarFiltros({ modo: modo === "ou" ? "ou" : undefined })}
                >
                  <DropdownMenuRadioItem value="e">{t("Todas (E)")}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="ou">{t("Qualquer uma (OU)")}</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </>
            )}
            <DropdownMenuSeparator />
            {/* `DropdownMenuCheckboxItem` marca e NÃO fecha o menu (o `onSelect`
                com `preventDefault` trava isso): escolher a segunda etiqueta não
                exige reabrir o menu. */}
            {tagOptions.map((tagOption) => (
              <DropdownMenuCheckboxItem
                key={tagOption}
                checked={tags.includes(tagOption)}
                onCheckedChange={() => {
                  const proximas = tags.includes(tagOption)
                    ? tags.filter((et) => et !== tagOption)
                    : [...tags, tagOption];
                  mudarFiltros({
                    tag: proximas.length > 0 ? proximas : undefined,
                    // O modo só faz sentido com DUAS: com uma, `&modo=ou` seria ruído.
                    modo: proximas.length > 1 ? tagMode : undefined,
                  });
                }}
                onSelect={(e) => e.preventDefault()}
              >
                <PontoDaEtiqueta tag={tagOption} className="mr-2" />
                {tagOption}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
    </>
  );
  const filtroDeOrigem = (
    <>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              {rotuloDaOrigem}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {SOURCE_OPTIONS.map((s) => (
              <DropdownMenuItem key={s.label} onClick={() => mudarFiltros({ source: s.value })}>
                {t(s.label)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
    </>
  );
  const filtroPessoais = (
    <>
        {/* Só pessoais: o filtro que acha quem saiu da operação. O
            `data-testid` é contrato do e2e da spec. */}
        <Button
          variant={soPessoais ? "default" : "outline"}
          size="sm"
          data-testid="filtro-pessoais"
          aria-pressed={soPessoais}
          onClick={() => mudarFiltros({ pessoais: soPessoais ? undefined : true })}
        >
          {t("Pessoais")}
        </Button>
    </>
  );
  const filtrosAvancados = (
    <>
        <FiltrosAvancadosDeContatos
          filtros={filtros}
          opcoes={opcoesDeFiltro.data}
          onChange={mudarFiltros}
        />
    </>
  );
  const filtroPorPagina = (
    <>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              {limit} {t("por página")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel>{t("Itens por página")}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {PAGE_SIZE_OPTIONS.map((n) => (
              <DropdownMenuItem key={n} onClick={() => { setLimit(n); setPagina(0); }}>
                {n}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
    </>
  );
  const soClientes = tags.includes(TAG_DE_CLIENTE);

  return (
    <div className="space-y-4 md:p-6" data-rd-contatos={rd("lista")}>
      <header className="flex flex-wrap items-center justify-between gap-3 sm:gap-4" data-rd-contatos={rd("cabecalho")}>
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight" data-rd-contatos={rd("titulo")}>{t("Contatos")}</h1>
          <p className="text-sm text-muted-foreground" data-rd-contatos={rd("subtitulo")}>
            {ligado
              ? t("Todas as pessoas que já falaram com a sua empresa, de qualquer canal.")
              : t("Busque, filtre e gerencie seus contatos.")}
          </p>
          <LinkDeAjudaDaTela />
        </div>
        {/*
          A estrutura é a da main (o "Importar CSV" do PR #313). Os botões
          QUEBRAM linha em vez de passar da tela: o `whitespace-nowrap` do
          Button impede o rótulo de comprimir, e sem `flex-wrap` a fila
          estourava em 390px (medido: "Novo contato" em 446–585). O `shrink-0`
          do PR #267 saiu por outro motivo: com o header em linha (sm+), ele
          esmagava o título até largura 0. O `flex-wrap` do header faz o mesmo
          um nível acima: quando título e botões não cabem lado a lado, os
          botões descem de linha e o título não é espremido. Onde cabem
          (1280px), nada muda.
        */}
        <div className="flex flex-wrap items-center gap-2">
          {/*
            A porta do recurso de duplicados fica AQUI, na tela que já existe, e
            não num item de menu novo: quem descobre que tem contato repetido
            descobre olhando a lista, e a barra lateral não precisa crescer para
            um trabalho que se faz de vez em quando.
          */}
          <AcoesNoCelular
            acoes={[
              { rotulo: t("Personalizar colunas"), icone: Columns, onSelect: () => setColunasOpen(true) },
              { rotulo: t("Duplicados"), icone: UsersThree, onSelect: () => setDuplicadosOpen(true) },
              ...(podeImportar
                ? [{ rotulo: t("Importar CSV"), icone: UploadSimple, onSelect: () => setImportOpen(true) }]
                : []),
              { rotulo: t("Sincronizar agenda"), icone: ArrowsClockwise, onSelect: () => setSyncOpen(true) },
              ...(podeExportar && !filtrosAvancadosLigados
                ? [
                    { rotulo: t("Exportar CSV"), icone: DownloadSimple, onSelect: () => exportarArquivo("csv") },
                    { rotulo: t("Exportar vCard"), icone: DownloadSimple, onSelect: () => exportarArquivo("vcf") },
                  ]
                : []),
            ]}
          >
          {ligado ? (
            <>
              {/* Onda 3: as ações raras vão para o "⋯"; as do dia a dia ficam à vista.
                  As mesmas ações, que abrem os mesmos diálogos. */}
              <MenuDeAcoes
                acoes={[
                  { rotulo: t("Duplicados"), icone: UsersThree, onSelect: () => setDuplicadosOpen(true) },
                  { rotulo: t("Sincronizar agenda"), icone: ArrowsClockwise, onSelect: () => setSyncOpen(true) },
                ]}
              />
            {podeImportar ? (
              <Button variant="outline" onClick={() => setImportOpen(true)} title={t("Importar CSV")}>
                <span>{t("Importar")}</span>
              </Button>
            ) : null}
              {menuExportar}
            </>
          ) : (
            <>
            <Button variant="outline" onClick={() => setColunasOpen(true)} data-acao="personalizar-colunas">
              <Columns size={16} weight="bold" aria-hidden />
              <span>{t("Personalizar colunas")}</span>
            </Button>
            <Button variant="outline" onClick={() => setDuplicadosOpen(true)}>
              <UsersThree size={16} weight="bold" aria-hidden />
              <span>{t("Duplicados")}</span>
            </Button>
            {podeImportar ? (
              <Button variant="outline" onClick={() => setImportOpen(true)}>
                <UploadSimple size={16} weight="bold" aria-hidden />
                <span>{t("Importar CSV")}</span>
              </Button>
            ) : null}
            {/*
              O lado de cá do mesmo gesto (#2736): a base que a equipe já tem
              mora na agenda do celular pareado, e ela não passa por CSV nenhum.
              Colado ao "Importar CSV" de propósito — os dois são "trazer base de
              fora", e separá-los em cantos diferentes da tela faria cada um
              parecer um recurso que o outro não é.
            */}
            <Button variant="outline" onClick={() => setSyncOpen(true)}>
              <ArrowsClockwise size={16} weight="bold" aria-hidden />
              <span>{t("Sincronizar agenda")}</span>
            </Button>
              {menuExportar}
            </>
          )}
          </AcoesNoCelular>
          <Button onClick={() => setCreateOpen(true)}>
            <Plus size={16} weight="bold" aria-hidden />
            <span>{t("Novo contato")}</span>
          </Button>
        </div>
      </header>

      {ligado && podeImportar && (
        <Tabs value={aba} onValueChange={(v) => setAba(v === "importacoes" ? "importacoes" : "contatos")}>
          <TabsList aria-label={t("Contatos")}>
            <TabsTrigger value="contatos">{t("Contatos")}</TabsTrigger>
            <TabsTrigger value="importacoes">{t("Importações")}</TabsTrigger>
          </TabsList>
        </Tabs>
      )}

      {emImportacoes ? (
        <AbaImportacoesDeContatos />
      ) : (
      <>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2" data-rd-contatos={rd("filtros")}>
        <div className="relative w-full sm:w-72" data-rd-contatos={rd("busca")}>
          <MagnifyingGlass
            size={16}
            className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            placeholder={t("Buscar por nome, email ou telefone…")}
            value={searchInput}
            onChange={(e) => busca.setTexto(e.target.value)}
            className="h-9 w-full pl-8"
          />
        </div>

        {ligado ? (
          <>
            {clientesLigado && (
              <Button
                variant="outline"
                size="sm"
                aria-pressed={soClientes}
                data-rd-filtro="so-clientes"
                onClick={() => {
                  const proximas = soClientes ? tags.filter((et) => et !== TAG_DE_CLIENTE) : [...tags, TAG_DE_CLIENTE];
                  mudarFiltros({
                    tag: proximas.length > 0 ? proximas : undefined,
                    modo: proximas.length > 1 ? tagMode : undefined,
                  });
                }}
              >
                {t("Só clientes")}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              aria-pressed={filtros.nao_lidas === true}
              data-rd-filtro="com-nao-lidas"
              onClick={() => mudarFiltros({ nao_lidas: filtros.nao_lidas ? undefined : true })}
            >
              {t("Com mensagem sem ler")}
            </Button>
            {filtroDeTag}
            {filtroDeOrigem}
            <details className="relative" data-rd-filtro="mais-filtros">
              <summary className="inline-flex h-8 cursor-pointer list-none items-center rounded-full px-3 text-sm text-muted-foreground hover:text-text">
                {t("Mais filtros")}
                {quantidadeDeFiltros(filtros) - [search, tags.length > 0, source, filtros.nao_lidas].filter(Boolean).length > 0
                  ? ` (${quantidadeDeFiltros(filtros) - [search, tags.length > 0, source, filtros.nao_lidas].filter(Boolean).length})`
                  : ""}
              </summary>
              <div className="absolute left-0 z-20 mt-1 flex w-max max-w-[90vw] flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-3 shadow-lg">
                {filtroPessoais}
                {filtrosAvancados}
                {filtroPorPagina}
              </div>
            </details>
          </>
        ) : (
        <FiltrosNoCelular ativos={quantidadeDeFiltros(filtros) - (search ? 1 : 0)}>
        {filtroDeTag}
        {filtroDeOrigem}
        {filtroPessoais}
        {filtrosAvancados}
        {filtroPorPagina}
        </FiltrosNoCelular>
        )}

        {(quantidadeDeFiltros(filtros) > 0 || searchInput.trim() !== "") && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              busca.limpar();
              router.replace(pathname, { scroll: false });
            }}
          >
            {t("Limpar filtros")}
          </Button>
        )}
        {ligado ? (
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => setColunasOpen(true)} data-acao="personalizar-colunas">
            {t("Personalizar colunas")}
          </Button>
        ) : null}
      </div>

      {faixaDeTodosDoFiltro && totalDoFiltro !== undefined && (
        <div
          role="status"
          data-faixa-selecionar-todos
          data-rd-contatos={rd("faixa-todos")}
          className="rounded-lg border border-border bg-surface px-3 py-2 text-sm"
        >
          {todosDoFiltro ? (
            <>
              {t("Todos os")} <strong>{totalDoFiltro.toLocaleString(tagDoIdioma)}</strong>{" "}
              {t("contatos do filtro estão selecionados.")}{" "}
              <button type="button" className="font-medium text-accent underline" onClick={limparSelecao}>
                {t("Limpar seleção")}
              </button>
            </>
          ) : (
            <>
              {idsCarregados.length === limit
                ? `${t("Os")} ${idsCarregados.length} ${t("desta página estão selecionados.")}`
                : `${t("Os")} ${idsCarregados.length} ${t("contatos carregados estão selecionados.")}`}{" "}
              <button
                type="button"
                className="font-medium text-accent underline"
                onClick={() => setTodosDoFiltro(true)}
              >
                {t("Selecionar todos os")} {totalDoFiltro.toLocaleString(tagDoIdioma)} {t("contatos do filtro")}
              </button>
            </>
          )}
        </div>
      )}

      {/* UMA barra por seleção: contagem, Excluir, Exportar CSV, Mais ações (etiqueta,
          responsável e campo, #2484) e Limpar. "Mais ações" pede ids: no modo "todos do
          filtro" e sem `contact.update` ela fica sem esse menu. */}
      {selecaoAtiva && (
        <BarraDeContatosEmLote
          quantidade={quantidadeSelecionada}
          pendente={lote.isPending}
          podeExcluir={podeExcluirEmLote}
          podeExportar={podeExportar}
          exportando={exportando}
          onExcluir={() => setConfirmarExclusao(true)}
          onExportar={abrirExportacao}
          onAdicionarEtiqueta={
            podeAgirEmLote && !todosDoFiltro
              ? (tag) => rodarLote({ action: "tag", op: "add", tag })
              : undefined
          }
          onRemoverEtiqueta={
            podeAgirEmLote && !todosDoFiltro
              ? (tag) => rodarLote({ action: "tag", op: "remove", tag })
              : undefined
          }
          onMudarResponsavel={
            podeAgirEmLote && !todosDoFiltro && podeMudarResponsavel
              ? (donoUserId) =>
                  rodarLote({ action: "carteira", dono_user_id: donoUserId, origem: "manual" })
              : undefined
          }
          onPreencherCampo={
            podeAgirEmLote && !todosDoFiltro
              ? (chave, valor) => rodarLote({ action: "custom-field", chave, valor })
              : undefined
          }
          // O lote é export (até 500 por clique): mesmo piso de "Exportar". Seleção
          // "todos do filtro" não tem lista de ids: fica de fora.
          onSalvarNaAgenda={
            podeExportar && !todosDoFiltro ? () => void salvarNaAgendaDoCelular() : undefined
          }
          onLimpar={limparSelecao}
        />
      )}

      {q.isLoading ? (
        <div className="space-y-2">
          {[1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : q.isError && !q.data ? (
        <Card>
          <ErroComRetry
            titulo={t("Não foi possível carregar os contatos")}
            onRetry={() => q.refetch()}
            tentando={q.isFetching}
          />
        </Card>
      ) : allContacts.length === 0 ? (
        <Card className="p-2">
          <EmptyContacts />
        </Card>
      ) : (
        <>
          {/* Abaixo de `md` a tabela vira cartão e o cabeçalho some, levando a
              caixa "selecionar todas": este botão é a porta que a substitui. */}
          {selecaoDisponivel && (
            <Button
              size="sm"
              variant="outline"
              className="md:hidden"
              onClick={() => alternarPagina(true)}
            >
              {t("Selecionar todos os contatos visíveis")}
            </Button>
          )}
          <Card className="overflow-hidden" data-rd-contatos={rd("tabela")}>
            <ContactsTable
              contacts={contatosNaTela}
              selecao={
                selecaoDisponivel
                  ? { ids: idsMarcadosNaTabela, onToggle: alternarContato, onTogglePagina: alternarPagina }
                  : undefined
              }
              orderBy={orderBy}
              orderDir={orderDir}
              onSort={handleSort}
              colunas={ligado && colunasPadrao !== false ? COLUNAS_DO_V49 : colunas}
              rotulosDeCampo={rotulosDeCampo}
            />
          </Card>
          {ligado ? (
            <nav
              aria-label={t("Paginação")}
              className="flex items-center justify-between gap-2"
              data-rd-contatos={rd("rodape")}
            >
              <Button
                variant="outline"
                size="sm"
                aria-label={t("Página anterior")}
                disabled={pagina === 0}
                onClick={() => irParaPagina(Math.max(0, pagina - 1))}
              >
                ‹ {t("Anterior")}
              </Button>
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {totalDoFiltro !== undefined
                  ? t("Página {n} de {total} · {contatos} contatos")
                      .replace("{n}", String(pagina + 1))
                      .replace("{total}", String(Math.max(1, Math.ceil(totalDoFiltro / limit))))
                      .replace("{contatos}", totalDoFiltro.toLocaleString(tagDoIdioma))
                  : t("Página {n}").replace("{n}", String(pagina + 1))}
              </p>
              <Button
                variant="outline"
                size="sm"
                aria-label={t("Próxima página")}
                disabled={(pagina >= paginasCarregadas - 1 && !q.hasNextPage) || q.isFetchingNextPage}
                onClick={() => {
                  const proxima = pagina + 1;
                  if (pagina >= paginasCarregadas - 1) {
                    // Só avança se a página chegou: falha de rede deixa a pessoa onde estava.
                    void q.fetchNextPage().then((r) => {
                      if (!r.isError) irParaPagina(proxima);
                    });
                  } else {
                    irParaPagina(proxima);
                  }
                }}
              >
                {q.isFetchingNextPage ? t("Carregando…") : <>{t("Próxima")} ›</>}
              </Button>
            </nav>
          ) : (
          <div className="flex flex-col items-center gap-2 sm:flex-row sm:justify-between" data-rd-contatos={rd("rodape")}>
            <p className="text-sm text-muted-foreground">
              {totalDoFiltro !== undefined && totalDoFiltro > allContacts.length
                ? `${allContacts.length.toLocaleString(tagDoIdioma)} ${t("de")} ${totalDoFiltro.toLocaleString(tagDoIdioma)} ${t("contatos")}`
                : `${allContacts.length} ${allContacts.length === 1 ? t("contato") : t("contatos")}`}
              {q.hasNextPage ? ` ${t("carregados — há mais resultados")}` : ""}
            </p>
            {q.hasNextPage && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => q.fetchNextPage()}
                disabled={q.isFetchingNextPage}
              >
                {q.isFetchingNextPage ? t("Carregando…") : t("Carregar mais")}
              </Button>
            )}
          </div>
          )}
        </>
      )}

      </>
      )}

      <NewContactDialog open={createOpen} onOpenChange={setCreateOpen} />
      <ImportContactsDialog open={importOpen} onOpenChange={setImportOpen} />
      <SyncPhoneContactsDialog open={syncOpen} onOpenChange={setSyncOpen} />
      <MergeDialog open={duplicadosOpen} onOpenChange={setDuplicadosOpen} />
      {colunasOpen && (
        <PersonalizarColunasDialog open onOpenChange={setColunasOpen} camposDoContato={camposDoContato} />
      )}
      {colunasDaExportacao && (
        <PersonalizarColunasDialog
          open
          onOpenChange={(aberto) => {
            if (!aberto && !exportando) setColunasDaExportacao(null);
          }}
          camposDoContato={camposParaExportar}
          exportar={{
            colunasIniciais: colunasDaExportacao,
            comCpf: exportaCpf,
            exportando,
            onExportar: (escolhidas) => void exportar(escolhidas),
          }}
        />
      )}
      <ExcluirContatosEmLoteDialog
        open={confirmarExclusao}
        quantidade={quantidadeSelecionada}
        pendente={exclusaoEmLote.isPending}
        onConfirm={() => void excluirSelecionados()}
        onOpenChange={setConfirmarExclusao}
      />
    </div>
  );
}
