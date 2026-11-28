"use client";

/**
 * Barra de filtros global de Desempenho: período, funil e atendente. O estado
 * mora na URL (`lib/metrics/desempenho.ts` lê e escreve), então o link copiado
 * abre a mesma visão e o voltar do navegador volta o filtro.
 *
 * O seletor de atendente só aparece para gerente e admin: o atendente já vê só
 * os próprios números (a RLS escopa), e escolher outra pessoa não lhe mostraria
 * nada.
 */
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";
import { useTeamMembers } from "@/hooks/team/useTeamMembers";
import { useMarcaDasMetricas } from "@/lib/redesign/metricas";
import { Input } from "@/components/ui/input";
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

const TODOS = "__todos__";

export interface FunilDoFiltro {
  id: string;
  name: string;
}

/** As duas datas do atalho "Personalizado" (`ate` inclusivo). */
function CamposDeDatas({
  filtros,
  onChange,
}: {
  filtros: FiltrosDaTela;
  onChange: (f: FiltrosDaTela) => void;
}) {
  const t = useT();
  const mudarDia = (campo: "de" | "ate", valor: string) => {
    if (!valor) return;
    const proximo = { ...filtros, [campo]: valor };
    if (proximo.de && proximo.ate && proximo.de > proximo.ate) return;
    onChange(proximo);
  };

  return (
    <div className="flex gap-2">
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {t("De")}
        <Input
          type="date"
          value={filtros.de ?? ""}
          max={filtros.ate ?? undefined}
          onChange={(e) => mudarDia("de", e.target.value)}
          className="w-40"
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {t("Até")}
        <Input
          type="date"
          value={filtros.ate ?? ""}
          min={filtros.de ?? undefined}
          onChange={(e) => mudarDia("ate", e.target.value)}
          className="w-40"
        />
      </label>
    </div>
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
}: {
  filtros: FiltrosDaTela;
  onChange: (f: FiltrosDaTela) => void;
  funis: FunilDoFiltro[];
  podeEscolherAtendente: boolean;
  currentUserId: string;
}) {
  const t = useT();
  const equipe = useTeamMembers({ enabled: podeEscolherAtendente });
  const rd = useMarcaDasMetricas();
  const idioma = useTagDeIdioma();
  const solto = !!rd("filtros");
  // Protótipo: selects soltos, sem rótulo visível (o rótulo segue para leitor de tela) e o período em texto.
  // O `sr-only` vai só no TEXTO do rótulo: na <label> inteira escondia o select junto.
  const rotulo = solto ? "flex items-center" : "flex flex-col gap-1 text-xs text-muted-foreground";
  const textoDoRotulo = (texto: string) => (solto ? <span className="sr-only">{texto}</span> : texto);
  let periodoEmTexto = "";
  if (solto) {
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
      {solto ? (
        <span className="rd-fs-13 text-muted-foreground" data-rd-metricas="periodo-texto">
          {periodoEmTexto}
        </span>
      ) : null}
    </div>
  );
}
