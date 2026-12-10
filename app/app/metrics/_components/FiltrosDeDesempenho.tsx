"use client";

/**
 * Barra de filtros global de Desempenho: período, funil, atendente e tag do
 * negócio. O estado
 * mora na URL (`lib/metrics/desempenho.ts` lê e escreve), então o link copiado
 * abre a mesma visão e o voltar do navegador volta o filtro.
 *
 * O seletor de atendente só aparece para gerente e admin: o atendente já vê só
 * os próprios números (a RLS escopa), e escolher outra pessoa não lhe mostraria
 * nada.
 *
 * A tag é a do NEGÓCIO (`crm_leads.tags`) e só a aba Negócios a aplica (cartões,
 * série, ranking e lista, no SQL — migration 1057). Nas outras abas o seletor
 * fica desabilitado e, com uma tag escolhida, a tela diz que ela não vale ali.
 */
import type { ReactNode } from "react";

import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";
import { useTeamMembers } from "@/hooks/team/useTeamMembers";
import { useMarcaDasMetricas } from "@/lib/redesign/metricas";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  type Atalho,
  type FiltrosDaTela,
  janelaDosFiltros,
  paraDiaLocal,
} from "@/lib/metrics/desempenho";

import { CampoDePeriodo } from "./CampoDePeriodo";

const TODOS = "__todos__";

/** Uma tag em uso nos negócios (saída `tags` de `fn_desempenho_negocios`). */
export interface TagDoFiltro {
  chave: string;
  rotulo: string;
  quantidade: number;
}

export interface FunilDoFiltro {
  id: string;
  name: string;
}

/** O período do atalho "Personalizado" num campo só, com calendário (`ate` inclusivo). */
function CamposDeDatas({
  filtros,
  onChange,
}: {
  filtros: FiltrosDaTela;
  onChange: (f: FiltrosDaTela) => void;
}) {
  if (!filtros.de || !filtros.ate) return null;
  return (
    <CampoDePeriodo
      periodo={{ de: filtros.de, ate: filtros.ate }}
      aoMudar={(p) => onChange({ ...filtros, atalho: "personalizado", de: p.de, ate: p.ate })}
    />
  );
}

/**
 * Seletor segmentado de período do redesign (Metricas.dc.html, `.seg`). Mesma
 * regra do `SeletorDePeriodo` (mesmo `onChange`, mesmos atalhos); só o desenho
 * muda. Vive só com a chave ligada.
 */
function SeletorSegmentado({
  filtros,
  onChange,
}: {
  filtros: FiltrosDaTela;
  onChange: (f: FiltrosDaTela) => void;
}) {
  const t = useT();
  const opcoes: Array<{ atalho: Atalho; rotulo: string }> = [
    { atalho: "hoje", rotulo: t("Hoje") },
    { atalho: "7d", rotulo: t("7 dias") },
    { atalho: "30d", rotulo: t("30 dias") },
    { atalho: "90d", rotulo: t("90 dias") },
    { atalho: "mes", rotulo: t("Este mês") },
    { atalho: "mes_anterior", rotulo: t("Mês passado") },
    { atalho: "personalizado", rotulo: t("Personalizado") },
  ];
  const escolher = (atalho: Atalho) => {
    if (atalho === "personalizado") {
      const { from, to } = janelaDosFiltros(filtros);
      const ultimo = new Date(to.getTime());
      ultimo.setDate(ultimo.getDate() - 1);
      onChange({ ...filtros, atalho, de: paraDiaLocal(from), ate: paraDiaLocal(ultimo) });
      return;
    }
    onChange({ ...filtros, atalho, de: null, ate: null });
  };
  return (
    <>
      <div role="group" aria-label={t("Período")} data-rd-metricas="periodo">
        {opcoes.map((o) => (
          <button
            key={o.atalho}
            type="button"
            aria-pressed={filtros.atalho === o.atalho}
            onClick={() => escolher(o.atalho)}
          >
            {o.rotulo}
          </button>
        ))}
      </div>
      {filtros.atalho === "personalizado" ? (
        <CamposDeDatas filtros={filtros} onChange={onChange} />
      ) : null}
    </>
  );
}

/**
 * O seletor de período (atalhos + datas do "Personalizado"). Fragmento: entra como irmão dos demais
 * filtros na barra de Desempenho e sozinho no painel do Início, sempre com o mesmo desenho e a mesma regra.
 */
export function SeletorDePeriodo({
  filtros,
  onChange,
}: {
  filtros: FiltrosDaTela;
  onChange: (f: FiltrosDaTela) => void;
}) {
  const t = useT();

  const rotulos: Record<Atalho, string> = {
    hoje: t("Hoje"),
    "7d": t("Últimos 7 dias"),
    "30d": t("Últimos 30 dias"),
    "90d": t("Últimos 90 dias"),
    mes: t("Este mês"),
    mes_anterior: t("Mês passado"),
    personalizado: t("Personalizado"),
  };

  const escolherAtalho = (valor: string) => {
    const atalho = valor as Atalho;
    if (atalho === "personalizado") {
      // Começa do que está na tela, para a troca não pular o período.
      const { from, to } = janelaDosFiltros(filtros);
      const ultimo = new Date(to.getTime());
      ultimo.setDate(ultimo.getDate() - 1);
      onChange({ ...filtros, atalho, de: paraDiaLocal(from), ate: paraDiaLocal(ultimo) });
      return;
    }
    onChange({ ...filtros, atalho, de: null, ate: null });
  };

  return (
    <>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {t("Período")}
        <Select value={filtros.atalho} onValueChange={escolherAtalho}>
          <SelectTrigger className="w-full sm:w-48" aria-label={t("Período")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(rotulos) as Atalho[]).map((a) => (
              <SelectItem key={a} value={a}>
                {rotulos[a]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>

      {filtros.atalho === "personalizado" ? (
        <CamposDeDatas filtros={filtros} onChange={onChange} />
      ) : null}
    </>
  );
}

export function FiltrosDeDesempenho({
  filtros,
  onChange,
  funis,
  podeEscolherAtendente,
  currentUserId,
  tags,
  tagAplicavel = true,
}: {
  filtros: FiltrosDaTela;
  onChange: (f: FiltrosDaTela) => void;
  funis: FunilDoFiltro[];
  podeEscolherAtendente: boolean;
  currentUserId: string;
  /** Tags em uso nos negócios. Ausente = sem seletor de tag (ex.: painel sem a aba Negócios). */
  tags?: TagDoFiltro[];
  /** `false` fora da aba Negócios: o seletor fica desabilitado e a tag escolhida não vale ali. */
  tagAplicavel?: boolean;
}) {
  const t = useT();
  const equipe = useTeamMembers({ enabled: podeEscolherAtendente });
  const rd = useMarcaDasMetricas();
  const idioma = useTagDeIdioma();
  const montado = useDepoisDeMontar();
  const solto = !!rd("filtros");
  // Protótipo: selects soltos, sem rótulo visível (o rótulo segue para leitor de tela) e o período em texto.
  // O `sr-only` vai só no TEXTO do rótulo: na <label> inteira escondia o select junto.
  const rotulo = solto ? "flex items-center" : "flex flex-col gap-1 text-xs text-muted-foreground";
  const textoDoRotulo = (texto: string) => (solto ? <span className="sr-only">{texto}</span> : texto);
  // O texto sai do relógio e do fuso de QUEM renderiza: o servidor (contêiner em
  // UTC) e o navegador escreviam datas diferentes, e a carga dava erro de
  // hidratação. Só depois de montar; no servidor e na hidratação o <span> sai vazio.
  let periodoEmTexto = "";
  if (solto && montado) {
    const { from, to } = janelaDosFiltros(filtros);
    const ultimo = new Date(to.getTime());
    ultimo.setDate(ultimo.getDate() - 1);
    periodoEmTexto = new Intl.DateTimeFormat(idioma, { dateStyle: "medium" }).formatRange(from, ultimo);
  }

  return (
    <div
      className={
        solto
          ? "flex flex-wrap items-center gap-3"
          : "flex flex-col gap-3 rounded-xl border bg-card p-3 shadow-sm sm:flex-row sm:flex-wrap sm:items-end"
      }
      data-testid="desempenho-filtros"
      data-rd-metricas={rd("filtros")}
    >
      {rd("filtros") ? (
        <SeletorSegmentado filtros={filtros} onChange={onChange} />
      ) : (
        <SeletorDePeriodo filtros={filtros} onChange={onChange} />
      )}
      <label className={rotulo}>
        {textoDoRotulo(t("Funil"))}
        <Select
          value={filtros.funil ?? TODOS}
          onValueChange={(v) => onChange({ ...filtros, funil: v === TODOS ? null : v })}
        >
          <SelectTrigger className="w-full sm:w-56" aria-label={t("Funil")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={TODOS}>{t("Todos os funis")}</SelectItem>
            {funis.map((f) => (
              <SelectItem key={f.id} value={f.id}>
                {f.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>

      {podeEscolherAtendente ? (
        <label className={rotulo}>
          {textoDoRotulo(t("Atendente"))}
          <Select
            value={filtros.atendente ?? TODOS}
            onValueChange={(v) => onChange({ ...filtros, atendente: v === TODOS ? null : v })}
          >
            <SelectTrigger className="w-full sm:w-56" aria-label={t("Atendente")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={TODOS}>{t("Todos os atendentes")}</SelectItem>
              {(equipe.data?.data ?? [])
                .filter((m) => m.role !== "viewer" && !m.revoked_at)
                .map((m) => (
                  <SelectItem key={m.user_id} value={m.user_id}>
                    {rotuloDoMembro(m, t)}
                    {m.user_id === currentUserId ? ` ${t("(você)")}` : ""}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </label>
      ) : null}
      {tags ? (
        <SeletorDeTag
          filtros={filtros}
          onChange={onChange}
          tags={tags}
          aplicavel={tagAplicavel}
          rotulo={rotulo}
          textoDoRotulo={textoDoRotulo}
          solto={solto}
        />
      ) : null}
      {/* Com o campo do período personalizado na barra, o texto repetiria o mesmo intervalo. */}
      {solto && filtros.atalho !== "personalizado" ? (
        <span className="rd-fs-13 text-muted-foreground" data-rd-metricas="periodo-texto">
          {periodoEmTexto}
        </span>
      ) : null}
    </div>
  );
}

/**
 * O seletor da tag do negócio. A tag escolhida que não está entre as opções (ex.:
 * link copiado de outra pessoa, ou a tag saiu de todos os negócios) continua
 * aparecendo, para a tela nunca filtrar por algo que ela não mostra.
 */
function SeletorDeTag({
  filtros,
  onChange,
  tags,
  aplicavel,
  rotulo,
  textoDoRotulo,
  solto = false,
}: {
  filtros: FiltrosDaTela;
  onChange: (f: FiltrosDaTela) => void;
  tags: TagDoFiltro[];
  aplicavel: boolean;
  rotulo: string;
  textoDoRotulo: (texto: string) => ReactNode;
  /** Redesign (v49): barra solta numa linha; o aviso vai ao lado do seletor e o porquê no `title`. */
  solto?: boolean;
}) {
  const t = useT();
  const atual = filtros.tag ?? null;
  const opcoes =
    atual && !tags.some((o) => o.chave === atual)
      ? [{ chave: atual, rotulo: atual, quantidade: 0 }, ...tags]
      : tags;
  const aviso = t("A tag vale só para a aba Negócios.");
  return (
    <div className={solto ? "flex items-center gap-2" : "flex flex-col gap-1"}>
      <label className={rotulo} title={solto && !aplicavel ? aviso : undefined}>
        {textoDoRotulo(t("Tag do negócio"))}
        <Select
          value={atual ?? TODOS}
          disabled={!aplicavel}
          onValueChange={(v) => onChange({ ...filtros, tag: v === TODOS ? null : v })}
        >
          <SelectTrigger className="w-full sm:w-48" aria-label={t("Tag do negócio")} data-testid="filtro-de-tag">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={TODOS}>{t("Todas as tags")}</SelectItem>
            {opcoes.map((o) => (
              <SelectItem key={o.chave} value={o.chave}>
                {o.rotulo}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      {!aplicavel && atual ? (
        <span
          className="text-xs text-muted-foreground"
          data-testid="tag-nao-se-aplica"
          data-rd-metricas={solto ? "tag-aviso" : undefined}
        >
          {aviso}
        </span>
      ) : null}
    </div>
  );
}
