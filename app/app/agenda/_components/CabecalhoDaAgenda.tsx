"use client";

import { LinkDeAjudaDaTela } from "@/components/ajuda/LinkDeAjudaDaTela";
import type { Pessoa, VisaoDaAgenda } from "@/components/agenda/tipos";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDaAgenda } from "@/lib/redesign/agenda";
import { CaretLeft, CaretRight, DotsThree, Plus } from "@/lib/ui/icons";

/** O que o segmentado do protótipo oferece. "Mês" segue alcançável em "Mais opções". */
export type VisaoDoCabecalho = "dia" | "semana" | "lista";

const SEGMENTOS: ReadonlyArray<{ id: VisaoDoCabecalho; rotulo: string }> = [
  { id: "dia", rotulo: "Dia" },
  { id: "semana", rotulo: "Semana" },
  { id: "lista", rotulo: "Lista" },
];

/**
 * Cabeçalho e barra da Agenda com a chave do redesign LIGADA (protótipo v49).
 *
 * Só monta com a chave ligada — desligada, `_client.tsx` desenha o cabeçalho
 * de antes, intocado. Os `data-testid` são os mesmos do cabeçalho antigo
 * (`novo-agendamento`, `periodo-*`, `periodo`, `alternador-de-visao`,
 * `visao-*`), para as specs que os acham seguirem valendo nas duas chaves.
 *
 * Linha 1: título, subtítulo, "N agendamentos pela frente" e "Novo
 * agendamento". Linha 2: ‹ Hoje ›, período, "Toda a equipe", Dia/Semana/Lista
 * e "Mais opções" (com "Mês", que o protótipo não mostra e a tela já tinha).
 */
export function CabecalhoDaAgenda({
  titulo,
  pelaFrente,
  podeMarcar,
  temTipo,
  onNovo,
  onHoje,
  onAnterior,
  onSeguinte,
  periodo,
  pessoas,
  isolada,
  onIsolar,
  visao,
  emLista,
  onVisao,
}: {
  titulo: string;
  /**
   * Mesma régua da aba "Próximos" do histórico, contada a partir de agora (não da
   * semana na tela). `null` enquanto a consulta não respondeu: sem número.
   */
  pelaFrente: number | null;
  podeMarcar: boolean;
  temTipo: boolean;
  onNovo: () => void;
  onHoje: () => void;
  onAnterior: () => void;
  onSeguinte: () => void;
  periodo: string;
  pessoas: Pessoa[];
  isolada: string | null;
  onIsolar: (id: string | null) => void;
  visao: VisaoDaAgenda;
  emLista: boolean;
  onVisao: (v: VisaoDaAgenda | "lista") => void;
}) {
  const t = useT();
  const rd = useMarcaDaAgenda();
  const ativo: VisaoDoCabecalho | "mes" = emLista ? "lista" : visao;
  const resumo =
    pelaFrente === null
      ? null
      : pelaFrente === 1
      ? t("1 agendamento pela frente")
      : t("{n} agendamentos pela frente").replace("{n}", String(pelaFrente));

  return (
    // No celular quem aparece é `AgendaNoCelular`; este topo é do desktop.
    <header data-rd-agenda={rd("topo")} data-testid="cabecalho-da-agenda" className="max-md:hidden">
      <div data-rd-agenda={rd("cabecalho")} className="flex flex-wrap items-center gap-3.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1>{titulo}</h1>
          <p>{t("O que está marcado, com quem, e quem atende — seu e da equipe.")}</p>
          <LinkDeAjudaDaTela />
        </div>
        <div className="flex-1" />
        {resumo !== null && (
          <span data-testid="agendamentos-pela-frente" data-rd-agenda={rd("resumo")}>
            {resumo}
          </span>
        )}
        {podeMarcar && !temTipo && (
          <span data-testid="motivo-novo-agendamento" data-rd-agenda={rd("resumo")} className="hidden sm:inline">
            {t("Cadastre um tipo de agendamento para começar")}
          </span>
        )}
        {podeMarcar && (
          <button
            type="button"
            data-testid="novo-agendamento"
            data-rd-agenda={rd("botao-primario")}
            disabled={!temTipo}
            title={temTipo ? undefined : t("Cadastre um tipo de agendamento para começar")}
            onClick={onNovo}
          >
            <Plus size={14} weight="bold" aria-hidden />
            <span>{t("Novo agendamento")}</span>
          </button>
        )}
      </div>

      <div data-rd-agenda={rd("barra")} className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-rd-agenda={rd("botao-icone")}
          aria-label={t("Período anterior")}
          data-testid="periodo-anterior"
          onClick={onAnterior}
        >
          <CaretLeft size={16} weight="bold" aria-hidden />
        </button>
        <button type="button" data-rd-agenda={rd("botao")} data-testid="ir-para-hoje" onClick={onHoje}>
          {t("Hoje")}
        </button>
        <button
          type="button"
          data-rd-agenda={rd("botao-icone")}
          aria-label={t("Próximo período")}
          data-testid="periodo-seguinte"
          onClick={onSeguinte}
        >
          <CaretRight size={16} weight="bold" aria-hidden />
        </button>
        <span data-testid="periodo" data-rd-agenda={rd("periodo")} className="first-letter:uppercase">
          {periodo}
        </span>
        <div className="flex-1" />
        {pessoas.length >= 2 && (
          <select
            data-testid="filtro-de-pessoas"
            data-rd-agenda={rd("campo")}
            aria-label={t("Filtrar por pessoa")}
            value={isolada ?? ""}
            onChange={(e) => onIsolar(e.target.value === "" ? null : e.target.value)}
          >
            <option value="">{t("Toda a equipe")}</option>
            {pessoas.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nome}
              </option>
            ))}
          </select>
        )}
        <div
          role="tablist"
          aria-label={t("Visão")}
          data-testid="alternador-de-visao"
          data-rd-agenda={rd("visoes")}
          className="flex items-center"
        >
          {SEGMENTOS.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              data-testid={`visao-${s.id}`}
              aria-selected={ativo === s.id}
              onClick={() => onVisao(s.id)}
            >
              {t(s.rotulo)}
            </button>
          ))}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-rd-agenda={rd("botao-icone")}
              data-testid="agenda-mais-opcoes"
              aria-label={t("Mais opções")}
            >
              <DotsThree size={18} weight="bold" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem data-testid="visao-mes" onSelect={() => onVisao("mes")}>
              {t("Ver o mês")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
