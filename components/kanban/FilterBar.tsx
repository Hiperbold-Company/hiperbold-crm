"use client";
import { useMarcaDoPipeline } from "@/lib/redesign/pipeline";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useRedesign } from "@/lib/redesign/contexto";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAbaixoDeMd } from "@/hooks/useAbaixoDeMd";
import { Eye, EyeSlash, FunnelSimple, MagnifyingGlass } from "@/lib/ui/icons";
import { Checkbox } from "@/components/ui/checkbox";
import { useT } from "@/hooks/i18n/useT";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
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
import { PontoDaEtiqueta } from "@/components/tags/PontoDaEtiqueta";
import { FiltrosNoCelular } from "@/components/shell/FiltrosNoCelular";
import { useUser } from "@/hooks/auth/AuthProvider";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { useAssignableAgents } from "@/hooks/kanban/useAssignableAgents";
import type { Lead, OwnerKind } from "@/lib/types/leads";
import { marcadoresDoCard } from "@/lib/kanban/marcadores-do-card";
import { OwnerBadge } from "./OwnerBadge";
import { FiltroDeDataPopover } from "./FiltroDeDataPopover";
import { FiltroDeEventosManuaisPopover } from "./FiltroDeEventosManuaisPopover";
import { diaNoFuso, filtroDeDataAtivo, somaDias } from "@/lib/kanban/datas-do-lead";
import {
  agentOwnerFilter,
  marcadoresDoFiltro,
  parseAgentOwnerFilter,
  type LeadFilters,
} from "@/lib/kanban/filters";
import { categoriaDoMotivo } from "@/lib/leads/motivos-de-perda-do-funil";
import { rotuloDoMotivoDePerda } from "@/lib/schemas/leads";
import { cn } from "@/lib/utils";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

interface FilterBarProps {
  filters: LeadFilters;
  onChange: (next: LeadFilters) => void;
  leads: Lead[];
  /**
   * O `settings` do funil do quadro (issue #1537) — é dele que sai a categoria
   * de cada motivo, que não é coluna do lead nem está no card. Sem isto o filtro
   * de categoria não teria o que oferecer.
   */
  settings?: Record<string, unknown>;
  /**
   * Só com o redesign LIGADO: o atalho "Parados há mais de 7 dias" (o filtro
   * de última movimentação já existente, com a ponta final em hoje − 8 dias).
   * A Lista não lê `movedAt` na consulta, então ela passa `false`.
   */
  comParados?: boolean;
  /** Só com o redesign LIGADO: ações do quadro na ponta direita da linha (Editar cartão). */
  acoes?: ReactNode;
  /** O fuso da organização: "hoje − 8 dias" do atalho Parados conta nele. */
  fuso?: string | null;
  /**
   * Só no QUADRO: o botão que mostra ou esconde as colunas de Ganho e Perdido
   * (`useGanhosEPerdidosNoQuadro`; escondidas por padrão). A Lista não passa,
   * e o botão não aparece nela.
   */
  ganhosEPerdidos?: { exibir: boolean; alternar: () => void };
}

/**
 * "Parados há mais de 7 dias" = última movimentação até hoje − 8 dias, no fuso
 * da organização. É a mesma data do rodapé do cartão (`stage_changed_at`, e a
 * criação quando falta — `ultimaMovimentacao`): o card que diz "8d" entra, o que
 * diz "7d" não.
 */
export function limiteDosParados(agora: Date, tz: string | null | undefined): string | null {
  const hoje = diaNoFuso(agora, tz);
  return hoje ? somaDias(hoje, -8) : null;
}

const STATUS_OPTIONS: Array<{ value: NonNullable<LeadFilters["status"]>; label: string }> = [
  { value: "all", label: "Todos" },
  { value: "open", label: "Abertos" },
  { value: "won", label: "Ganhos" },
  { value: "lost", label: "Perdidos" },
];

export function FilterBar({
  filters,
  onChange,
  leads,
  settings,
  comParados = true,
  acoes,
  fuso = null,
  ganhosEPerdidos,
}: FilterBarProps) {
  const t = useT();
  const rd = useMarcaDoPipeline();
  const ligado = useRedesign();
  const celular = useAbaixoDeMd();
  const user = useUser();
  const { data: members } = useAssignableMembers(true);
  const { data: agents } = useAssignableAgents(true);
  const [searchInput, setSearchInput] = useState(filters.search ?? "");

  // Debounce search 250ms
  useEffect(() => {
    const t = setTimeout(() => {
      if ((filters.search ?? "") !== searchInput) {
        onChange({ ...filters, search: searchInput });
      }
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  /**
   * Quem OFERECE lê a MESMA regra de quem FILTRA (`applyFilters`) — ver
   * lib/kanban/marcadores-do-card.ts. Antes eram só `l.tags`, a caixa do
   * negócio: o marcador escrito no CONTATO não aparecia aqui nem casava lá.
   *
   * A varredura alcança o funil inteiro: a rota do quadro devolve todos os
   * cards de uma vez, sem paginar.
   */
  const tagOptions = useMemo(() => {
    const set = new Set<string>();
    for (const l of leads) for (const t of marcadoresDoCard(l)) set.add(t);
    return Array.from(set).sort();
  }, [leads]);

  const filteredAgentId = parseAgentOwnerFilter(filters.owner);

  /**
   * Responsáveis atribuíveis numa lista única — humanos e agentes ordenados
   * juntos. O dono de um lead é UM campo; quem pode ser dono aparece numa lista
   * só. A distinção é geométrica (avatar), nunca posicional.
   */
  const assignees = useMemo(() => {
    type Row = {
      key: string;
      owner: string;
      name: string;
      kind: OwnerKind;
      version: number | null;
    };
    const rows: Row[] = [
      ...(members ?? [])
        .filter((m) => m.user_id !== user.id)
        .map((m) => ({
          key: `u:${m.user_id}`,
          owner: m.user_id,
          name: rotuloDoMembro(m, t),
          kind: "user" as OwnerKind,
          version: null,
        })),
      ...(agents ?? []).map((a) => ({
        key: `a:${a.agent_id}`,
        owner: agentOwnerFilter(a.agent_id),
        name: a.name,
        kind: "ai" as OwnerKind,
        version: a.version_number,
      })),
    ];
    return rows.sort((x, y) => x.name.localeCompare(y.name, "pt-BR"));
  }, [members, agents, user.id, t]);
  const ownerLabel =
    filters.owner === "unassigned"
      ? t("Sem responsável")
      : !filters.owner || filters.owner === "any"
        ? t("Todos")
        : filteredAgentId
          ? (agents?.find((a) => a.agent_id === filteredAgentId)?.name ?? t("Agente"))
          : filters.owner === user.id
            ? t("Eu")
            : (members?.find((m) => m.user_id === filters.owner)?.full_name ??
              t("Responsável"));

  const statusLabel = t(
    STATUS_OPTIONS.find((o) => o.value === (filters.status ?? "all"))?.label ?? "Todos",
  );

  // ⚠️ O RÓTULO DO GATILHO RESUME, E NÃO CORTA O FILTRO (#1274). O nome da
  // primeira etiqueta e o resto viram contagem: o que importa na tela é que há
  // filtro com DUAS etiquetas, e não qual é a segunda — ela está no menu, com a
  // caixa marcada. Uma etiqueta só mostra o nome dela, como sempre.
  const marcadoresEscolhidos = marcadoresDoFiltro(filters.tag);
  const tagLabel =
    marcadoresEscolhidos.length === 0
      ? t("Tag: todas")
      : marcadoresEscolhidos.length === 1
        ? `${t("Tag")}: ${marcadoresEscolhidos[0]}`
        : `${t("Tag")}: ${marcadoresEscolhidos[0]} +${marcadoresEscolhidos.length - 1}`;
  const alternaEtiqueta = (tag: string) => {
    const escolhida = marcadoresEscolhidos.includes(tag);
    const proximas = escolhida
      ? marcadoresEscolhidos.filter((m) => m !== tag)
      : [...marcadoresEscolhidos, tag];
    onChange({
      ...filters,
      tag: proximas.length === 0 ? undefined : proximas,
      // O modo só faz sentido com DUAS: `?tag=vip&modo=ou` é um link que não
      // significa nada, e a chave de cache/url mudaria à toa.
      tagMode: proximas.length > 1 ? filters.tagMode : undefined,
    });
  };

  /**
   * Motivo e categoria da perda (issue #1537). As opções vêm do que ESTÁ no
   * quadro, não do cadastro: um motivo que nenhum card tem nunca acharia nada.
   * A categoria resolve pela MESMA régua de quem filtra (`applyFilters` →
   * `categoriaDoMotivo`), porque filtrar por uma regra e mostrar por outra é o
   * defeito que o filtro de marcador já teve.
   */
  const motivosPerdidos = useMemo(() => {
    const set = new Set<string>();
    for (const l of leads) if (l.status === "lost" && l.lost_reason) set.add(l.lost_reason);
    return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [leads]);
  const categoriasPerdidas = useMemo(() => {
    const set = new Set<string>();
    for (const motivo of motivosPerdidos) {
      const categoria = categoriaDoMotivo(motivo, settings);
      if (categoria) set.add(categoria);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [motivosPerdidos, settings]);
  /** Só com a aba em Perdidos: fora dela os dois filtros esconderiam tudo. */
  const mostraPerda = (filters.status ?? "all") === "lost" && motivosPerdidos.length > 0;
  // Canônico vira o rótulo traduzido; motivo próprio do funil é dado e sai como está.
  const rotuloDoMotivo = (motivo: string) => {
    const rotulo = rotuloDoMotivoDePerda(motivo);
    return rotulo === motivo ? motivo : t(rotulo);
  };
  const motivoLabel = filters.lostReason ? rotuloDoMotivo(filters.lostReason) : t("Todos");
  const categoriaLabel = filters.lostCategory ?? t("Todas");

  // Quantos filtros (fora a busca) divergem do padrão: é o "(N)" do botão do celular.
  const filtrosAtivos = [
    filters.owner && filters.owner !== "any",
    marcadoresEscolhidos.length > 0,
    filters.overdueOnly,
    filters.lostReason,
    filters.lostCategory,
    filters.manualEvents,
    filtroDeDataAtivo(filters.createdAt),
    filtroDeDataAtivo(filters.movedAt),
    filters.status && filters.status !== "all",
  ].filter(Boolean).length;

  const limiteParados = limiteDosParados(new Date(), fuso);
  const paradosLigado = Boolean(
    limiteParados &&
      filters.movedAt?.ate === limiteParados &&
      !filters.movedAt.de &&
      !filters.movedAt.predefinido,
  );
  const botaoDeParados =
    comParados && limiteParados ? (
      <Button
        variant="outline"
        size="sm"
        aria-pressed={paradosLigado}
        data-testid="filtro-parados"
        onClick={() =>
          onChange({ ...filters, movedAt: paradosLigado ? undefined : { ate: limiteParados } })
        }
      >
        {t("Parados há mais de 7 dias")}
      </Button>
    ) : null;
  // Logo depois de "Parados" e antes de "Mais filtros". O texto diz o que o
  // clique FAZ; `aria-pressed` diz o estado (exibindo).
  const botaoDeGanhosEPerdidos = ganhosEPerdidos ? (
    <Button
      variant="outline"
      size="sm"
      aria-pressed={ganhosEPerdidos.exibir}
      data-testid="alternar-ganhos-e-perdidos"
      onClick={ganhosEPerdidos.alternar}
    >
      {ganhosEPerdidos.exibir ? (
        <EyeSlash size={14} aria-hidden className="mr-1.5" />
      ) : (
        <Eye size={14} aria-hidden className="mr-1.5" />
      )}
      {ganhosEPerdidos.exibir ? t("Esconder ganhos e perdidos") : t("Exibir ganhos e perdidos")}
    </Button>
  ) : null;
  // O que "Mais filtros" recolhe (tudo menos responsável e parados).
  const secundariosAtivos = [
    marcadoresEscolhidos.length > 0,
    filters.overdueOnly,
    filters.lostReason,
    filters.lostCategory,
    filters.manualEvents,
    filtroDeDataAtivo(filters.createdAt),
    filtroDeDataAtivo(filters.movedAt) && !paradosLigado,
    filters.status && filters.status !== "all",
  ].filter(Boolean).length;

  const seletorDeResponsavel = (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm">
            {ligado && (!filters.owner || filters.owner === "any")
              ? t("Todos os responsáveis")
              : `${t("Responsável")}: ${ownerLabel}`}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>{t("Responsável")}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => onChange({ ...filters, owner: "any" })}>
            {t("Todos")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onChange({ ...filters, owner: "unassigned" })}>
            {t("Sem responsável")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onChange({ ...filters, owner: user.id })}>
            {t("Eu")}
          </DropdownMenuItem>
          {/*
            Humanos e agentes numa lista SÓ, ordenados juntos por nome. Não existe
            separador entre eles: separador agrupa, e agrupar comunica "as pessoas,
            e depois também os bots" — segregação por posição, que é a mesma ideia
            do badge "AI" colorido que o contrato de UI proíbe. Quem distingue é o
            avatar (disco preenchido = humano, círculo vazado com anel = agente),
            reusando o OwnerBadge do card para os dois não divergirem.
            O separador ACIMA (linha do "Eu") fica: ele divide as opções meta
            (Todos / Sem responsável / Eu) das pessoas, e ali agrupar está certo.
          */}
          {assignees.length > 0 && (
            <>
              <DropdownMenuSeparator />
              {assignees.map((a) => (
                <DropdownMenuItem key={a.key} onClick={() => onChange({ ...filters, owner: a.owner })}>
                  <OwnerBadge
                    ownerKind={a.kind}
                    ownerName={a.name}
                    agentVersion={a.version}
                  />
                </DropdownMenuItem>
              ))}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );

  const filtrosSecundarios = (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm">
            {t("Status")}: {statusLabel}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {STATUS_OPTIONS.map((o) => (
            <DropdownMenuItem
              key={o.value}
              onClick={() => onChange({ ...filters, status: o.value })}
            >
              {t(o.label)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      {mostraPerda ? (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                {t("Motivo")}: {motivoLabel}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => onChange({ ...filters, lostReason: undefined })}>
                {t("Todos")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {motivosPerdidos.map((motivo) => (
                <DropdownMenuItem
                  key={motivo}
                  onClick={() => onChange({ ...filters, lostReason: motivo })}
                >
                  {rotuloDoMotivo(motivo)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {categoriasPerdidas.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm">
                  {t("Categoria")}: {categoriaLabel}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem
                  onClick={() => onChange({ ...filters, lostCategory: undefined })}
                >
                  {t("Todas")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {categoriasPerdidas.map((categoria) => (
                  <DropdownMenuItem
                    key={categoria}
                    onClick={() => onChange({ ...filters, lostCategory: categoria })}
                  >
                    {categoria}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </>
      ) : null}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" disabled={tagOptions.length === 0}>
            {marcadoresEscolhidos[0] ? (
              <PontoDaEtiqueta tag={marcadoresEscolhidos[0]} className="mr-2" />
            ) : null}
            {tagLabel}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem
            onClick={() => onChange({ ...filters, tag: undefined, tagMode: undefined })}
          >
            {t("Todas")}
          </DropdownMenuItem>
          {/* O E/OU só aparece com DUAS etiquetas. Com uma só o parâmetro não
              muda o resultado — e um controle que não muda nada é pior do que
              nenhum. */}
          {marcadoresEscolhidos.length > 1 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuRadioGroup
                value={filters.tagMode === "ou" ? "ou" : "e"}
                onValueChange={(modo) =>
                  onChange({ ...filters, tagMode: modo === "ou" ? "ou" : undefined })
                }
              >
                <DropdownMenuRadioItem value="e">{t("Todas (E)")}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="ou">{t("Qualquer uma (OU)")}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </>
          )}
          <DropdownMenuSeparator />
          {/* Checkbox, e não item comum: `DropdownMenuCheckboxItem` marca e NÃO
              fecha o menu, que é o que permite escolher a segunda etiqueta sem
              reabrir o menu. O `onSelect` com `preventDefault` trava esse
              comportamento, porque o item de checkbox fecha por padrão. */}
          {tagOptions.map((tag) => (
            <DropdownMenuCheckboxItem
              key={tag}
              checked={marcadoresEscolhidos.includes(tag)}
              onCheckedChange={() => alternaEtiqueta(tag)}
              onSelect={(e) => e.preventDefault()}
            >
              <PontoDaEtiqueta tag={tag} className="mr-2" />
              {tag}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <FiltroDeDataPopover
        id="criado"
        titulo={t("Criado em")}
        valor={filters.createdAt}
        onChange={(createdAt) => onChange({ ...filters, createdAt })}
      />
      <FiltroDeDataPopover
        id="movimentacao"
        titulo={t("Última movimentação")}
        valor={filters.movedAt}
        onChange={(movedAt) => onChange({ ...filters, movedAt })}
      />

      <FiltroDeEventosManuaisPopover
        valor={filters.manualEvents}
        onChange={(manualEvents) => onChange({ ...filters, manualEvents })}
      />

      <label
        className={cn(
          "flex cursor-pointer select-none items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm",
          filters.overdueOnly && "border-accent bg-accent/10",
        )}
      >
        <Checkbox
          checked={!!filters.overdueOnly}
          onChange={(e) => onChange({ ...filters, overdueOnly: e.target.checked })}
        />
        {t("Apenas atrasados")}
      </label>
    </>
  );

  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2"
      data-rd-pipeline={rd("filtros")}
    >
      {ligado ? (
        <div className="relative w-full sm:w-64" data-rd-pipeline={rd("busca")}>
          <MagnifyingGlass
            size={16}
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted"
          />
          <Input
            type="search"
            aria-label={t("Buscar negócio ou telefone")}
            placeholder={t("Buscar negócio ou telefone")}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="h-9 w-full pl-9"
          />
        </div>
      ) : (
        <Input
          type="search"
          placeholder={t("Buscar por título…")}
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          className="h-9 w-full sm:w-64"
        />
      )}

      <FiltrosNoCelular ativos={filtrosAtivos}>
      {seletorDeResponsavel}
      {ligado ? (
        <>
          {botaoDeParados}
          {botaoDeGanhosEPerdidos}
          {celular ? (
            filtrosSecundarios
          ) : (
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" data-rd-pipeline={rd("mais-filtros")}>
                  <FunnelSimple size={14} aria-hidden className="mr-1.5" />
                  {secundariosAtivos > 0 ? `${t("Mais filtros")} (${secundariosAtivos})` : t("Mais filtros")}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="flex w-auto max-w-[min(32rem,90vw)] flex-wrap gap-2" data-rd-pipeline={rd("mais-filtros-lista")}>
                {filtrosSecundarios}
              </PopoverContent>
            </Popover>
          )}
        </>
      ) : (
        <>
          {botaoDeGanhosEPerdidos}
          {filtrosSecundarios}
        </>
      )}
      </FiltrosNoCelular>

      {(filters.search ||
        filters.owner ||
        marcadoresEscolhidos.length > 0 ||
        filters.overdueOnly ||
        filters.lostReason ||
        filters.lostCategory ||
        filters.manualEvents ||
        filtroDeDataAtivo(filters.createdAt) ||
        filtroDeDataAtivo(filters.movedAt) ||
        (filters.status && filters.status !== "all")) && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setSearchInput("");
            onChange({ status: "all" });
          }}
        >
          {t("Limpar filtros")}
        </Button>
      )}
      {ligado && acoes ? (
        <div className="ml-auto flex items-center gap-2" data-rd-pipeline={rd("filtros-acoes")}>
          {acoes}
        </div>
      ) : null}
    </div>
  );
}
