"use client";

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  PuzzlePiece,
  UploadSimple,
  DownloadSimple,
  Trash,
  Info,
  PencilSimple,
  ArrowsClockwise,
  Lightning,
  ChatCircle,
} from "@/lib/ui/icons";
import { EditorDeSkill } from "./_components/EditorDeSkill";
import { usePermission } from "@/hooks/auth/AuthProvider";
import {
  useSkills,
  useInstallSkill,
  useUninstallSkill,
  useImportSkill,
  useLigarSkill,
  type ExtrasDaAcao,
  type SkillsState,
  type InstalledSkill,
} from "@/hooks/ai/useSkills";
import {
  useFerramentasDeConfirmacao,
  useMarcarConfirmacao,
  type FerramentaDaTela,
} from "@/hooks/ai/useConfirmacoesDeFerramenta";
import { useLigarFerramenta, useUltimasExecucoes, type ExecucaoDaFerramenta } from "@/hooks/ai/useFerramentasDaIa";
import type { TomDoSelo } from "@/components/redesign/SeloDeStatus";
import { useT } from "@/hooks/i18n/useT";
import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { CamposDoPainel } from "@/components/redesign/CamposDoPainel";
import { SeloDeStatus } from "@/components/redesign/SeloDeStatus";
import { descricaoCurta, tituloDaSkill } from "@/lib/ai/skills/titulo-da-skill";
import { useRedesign } from "@/lib/redesign/contexto";
import { tempoRelativo } from "@/lib/tempo/tempo-relativo";

/**
 * Uma linha da tabela do redesign: ferramenta com efeito (Leva 4, com a coluna Confirmação) ou
 * skill, instalada ou do catálogo.
 */
interface LinhaDeAcao {
  tipo: "ferramenta" | "skill";
  /** O id: nome da skill ou da ferramenta do catálogo. */
  nome: string;
  /** O nome legível que a tabela mostra. */
  titulo: string;
  descricao: string;
  instalada: boolean;
  skill?: InstalledSkill;
  ferramenta?: FerramentaDaTela;
  /** Agentes, usos no mês e estado ligada (B2/B4/B5); `null` em cada campo = não lido. */
  extras: ExtrasDaAcao;
}

/** "Sofia, Atendimento" — ou "—" quando não deu para ler, "Nenhum" quando ninguém usa. */
function rotuloDosAgentes(extras: ExtrasDaAcao, nenhum: string): string {
  if (extras.agentes == null) return "—";
  if (extras.agentes.length === 0) return nenhum;
  return extras.agentes.map((a) => a.name).join(", ");
}

function rotuloDosUsos(extras: ExtrasDaAcao, idioma: string): string {
  return extras.usos_no_mes == null ? "—" : extras.usos_no_mes.toLocaleString(idioma);
}

interface Props {
  initialState: SkillsState;
  /** As ferramentas com efeito e a confirmação de cada uma (Leva 4), lidas no SSR. */
  ferramentasIniciais?: FerramentaDaTela[];
}

function formatDate(iso: string, idioma: string): string {
  return new Date(iso).toLocaleString(idioma, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const ESTADO_DA_EXECUCAO: Record<NonNullable<ExecucaoDaFerramenta["estado"]>, { rotulo: string; tom: TomDoSelo }> = {
  ok: { rotulo: "Feita", tom: "ok" },
  falhou: { rotulo: "Falhou", tom: "erro" },
  bloqueada: { rotulo: "Bloqueada", tom: "atencao" },
};

/** "Usada N vezes este mês" — ou o vazio do mês; `null` quando a contagem não foi lida. */
function fraseDosUsosNoMes(usos: number | null | undefined, t: (s: string) => string, idioma: string): string | null {
  if (usos == null) return null;
  if (usos === 0) return t("Ainda não foi usada este mês.");
  if (usos === 1) return t("Usada 1 vez este mês.");
  return t("Usada {n} vezes este mês.").replace("{n}", usos.toLocaleString(idioma));
}

/**
 * As últimas execuções de uma ferramenta (Leva 4, migration 1050; conversa pela 1073): quando,
 * qual agente, com quem e como terminou, e o link para a conversa. Lidas só com o painel da
 * ferramenta aberto. A frase do mês vem da contagem que a linha já trouxe (sem outra leitura).
 */
function UltimasExecucoesDaFerramenta({ nome, usosNoMes }: { nome: string; usosNoMes?: number | null }) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const { data, isLoading, isError } = useUltimasExecucoes(nome);
  const fraseDoMes = fraseDosUsosNoMes(usosNoMes, t, tagDoIdioma);
  let conteudo: React.ReactNode;
  if (isLoading) {
    conteudo = <p className="m-0 text-xs text-[var(--color-text-muted)]">{t("Carregando…")}</p>;
  } else if (isError || !data) {
    conteudo = (
      <p className="m-0 text-xs text-[var(--color-text-muted)]">{t("Não foi possível carregar as últimas execuções.")}</p>
    );
  } else if (data.execucoes.length === 0) {
    conteudo = (
      <p className="m-0 text-xs text-[var(--color-text-muted)]">
        {t("Nenhuma execução nos últimos {n} dias.").replace("{n}", String(data.janela_dias))}
      </p>
    );
  } else {
    conteudo = (
      <ul className="m-0 flex list-none flex-col p-0" data-rd-acoes="execucoes-lista">
        {data.execucoes.map((e, i) => {
          const estado = e.estado ? ESTADO_DA_EXECUCAO[e.estado] : null;
          const absoluta = formatDate(e.executada_em, tagDoIdioma);
          const agente = e.agente ? (e.agente.name ?? t("Agente removido")) : "—";
          return (
            <li
              key={`${e.executada_em}-${i}`}
              data-execucao
              className="flex items-center justify-between gap-3 border-t border-[var(--color-border)] py-2.5 text-xs first:border-t-0 first:pt-0"
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px]">
                  <time dateTime={e.executada_em} title={absoluta} className="font-semibold">
                    {tempoRelativo(e.executada_em, tagDoIdioma)}
                  </time>
                  <span className="text-xs tabular-nums text-[var(--color-text-muted)]">{absoluta}</span>
                </span>
                <span className="truncate text-[var(--color-text-muted)]">
                  {e.conversa?.contato ? `${agente} · ${e.conversa.contato}` : agente}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2.5">
                {estado ? <SeloDeStatus tom={estado.tom}>{t(estado.rotulo)}</SeloDeStatus> : <span>—</span>}
                {e.conversa ? (
                  <Link
                    href={`/app/inbox?id=${encodeURIComponent(e.conversa.id)}`}
                    className="inline-flex items-center gap-1 rounded-sm font-semibold text-accent hover:underline focus-visible:outline-hidden focus-visible:shadow-[0_0_0_3px_var(--redesign-foco)]"
                    data-abrir-conversa
                  >
                    <ChatCircle aria-hidden />
                    {t("Abrir conversa")}
                  </Link>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <section className="flex flex-col gap-2" aria-label={t("Últimas execuções")} data-rd-acoes="execucoes">
      <h3 className="m-0 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
        {t("Últimas execuções")}
      </h3>
      {fraseDoMes ? (
        <p className="m-0 text-[13px] font-semibold" data-usos-no-mes>
          {fraseDoMes}
        </p>
      ) : null}
      {conteudo}
    </section>
  );
}

function AvisoDaVersaoNova({ skill }: { skill: InstalledSkill }) {
  const t = useT();
  return (
  <span className="flex flex-col gap-1.5 text-text">
    <span className="flex items-center gap-1.5">
      <Info className="shrink-0" aria-hidden />
      {t(
        "Há uma versão nova desta skill no catálogo. Se você editou esta cópia, suas alterações ficam só no Histórico de versões: ao adotar, a versão nova do catálogo passa a ser a ativa. Confira antes de adotar.",
      )}
    </span>
    {skill.comparativo && skill.comparativo.mudou_em.length > 0 && (
      <span className="flex flex-col gap-1 pl-6">
        <span className="font-medium text-text">
          {t("Se você adotar a versão do catálogo, muda:")}
        </span>
        <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-text-muted">
          {skill.comparativo.mudou_em.includes("descricao") && (
            <span>• {t("Descrição")}</span>
          )}
          {skill.comparativo.mudou_em.includes("matcher") &&
            (skill.comparativo.any_adicionadas.length > 0 ||
              skill.comparativo.any_removidas.length > 0) && (
              <span>
                • {t("Palavras-chave de ativação")}:{" "}
                {skill.comparativo.any_adicionadas.length > 0 && (
                  <span className="text-accent">+{skill.comparativo.any_adicionadas.join(", ")}</span>
                )}
                {skill.comparativo.any_adicionadas.length > 0 &&
                  skill.comparativo.any_removidas.length > 0 && <span aria-hidden> </span>}
                {skill.comparativo.any_removidas.length > 0 && (
                  <span className="text-destructive">−{skill.comparativo.any_removidas.join(", ")}</span>
                )}
              </span>
            )}
          {skill.comparativo.mudou_em.includes("matcher") &&
            (skill.comparativo.tags_adicionadas.length > 0 ||
              skill.comparativo.tags_removidas.length > 0) && (
              <span>
                • {t("Etiquetas de ativação")}:{" "}
                {skill.comparativo.tags_adicionadas.length > 0 && (
                  <span className="text-accent">+{skill.comparativo.tags_adicionadas.join(", ")}</span>
                )}
                {skill.comparativo.tags_adicionadas.length > 0 &&
                  skill.comparativo.tags_removidas.length > 0 && <span aria-hidden> </span>}
                {skill.comparativo.tags_removidas.length > 0 && (
                  <span className="text-destructive">−{skill.comparativo.tags_removidas.join(", ")}</span>
                )}
              </span>
            )}
          {skill.comparativo.mudou_em.includes("corpo") && (
            <span>
              • {t("Procedimento (corpo)")}: +{skill.comparativo.linhas_adicionadas} −
              {skill.comparativo.linhas_removidas}
            </span>
          )}
        </span>
      </span>
    )}
  </span>
  );
}

export function SkillsClient({ initialState, ferramentasIniciais }: Props) {
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  const { data } = useSkills(initialState);
  const installed = data?.installed ?? [];
  const catalog = data?.catalog ?? [];
  const canManage = usePermission("ai.skills.manage");

  const install = useInstallSkill();
  const uninstall = useUninstallSkill();
  const importSkill = useImportSkill();
  const ligar = useLigarSkill();
  const ligarFerramenta = useLigarFerramenta();
  const marcar = useMarcarConfirmacao();
  const { data: ferramentasLidas } = useFerramentasDeConfirmacao(ferramentasIniciais);
  const ferramentas = ferramentasLidas ?? [];
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [pendingName, setPendingName] = React.useState<string | null>(null);
  const [editando, setEditando] = React.useState<string | null>(null);

  function handleInstall(name: string) {
    setPendingName(name);
    install.mutate(name, {
      onSuccess: () => {
        toast.success(`Skill "${name}" ${t("instalada — já vale para os agentes desta organização.")}`);
        setPendingName(null);
      },
      onError: (err) => {
        showApiError(err);
        setPendingName(null);
      },
    });
  }

  function handleUninstall(name: string) {
    setPendingName(name);
    uninstall.mutate(name, {
      onSuccess: () => {
        toast.success(`Skill "${name}" ${t("desinstalada.")}`);
        setPendingName(null);
      },
      onError: (err) => {
        showApiError(err);
        setPendingName(null);
      },
    });
  }

  // Catalogo publicou versão nova após a cópia da org: adotar re-faz o install
  // (POST /install), que aponta o ponteiro da org para a versão ATUAL de
  // plataforma numa cópia NOVA — a versão que a org tinha fica intacta no
  // histórico, a releitura carrega o texto novo.
  function handleAdotarVersao(name: string) {
    setPendingName(name);
    install.mutate(name, {
      onSuccess: () => {
        toast.success(t("Versão nova adotada — a sua cópia agora usa a versão mais recente do catálogo."));
        setPendingName(null);
      },
      onError: (err) => {
        showApiError(err);
        setPendingName(null);
      },
    });
  }

  function handleFileChosen(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    importSkill.mutate(file, {
      onSuccess: (res) => {
        toast.success(`Skill "${res.data.name}" ${t("enviada e instalada com sucesso.")}`);
      },
      onError: showApiError,
    });
  }

  function handleLigar(name: string, ligada: boolean) {
    setPendingName(name);
    ligar.mutate(
      { name, ligada },
      {
        onSuccess: () => {
          toast.success(
            ligada
              ? `"${name}" ${t("ligada — volta a valer para os agentes desta organização.")}`
              : `"${name}" ${t("desligada — nenhum agente desta organização usa mais esta ação.")}`,
          );
          setPendingName(null);
        },
        onError: (err) => {
          showApiError(err);
          setPendingName(null);
        },
      },
    );
  }

  function handleLigarFerramenta(name: string, rotulo: string, ligada: boolean) {
    setPendingName(name);
    ligarFerramenta.mutate(
      { name, ligada },
      {
        onSuccess: () => {
          toast.success(
            ligada
              ? `"${rotulo}" ${t("ligada — volta a valer para os agentes desta organização.")}`
              : `"${rotulo}" ${t("desligada — nenhum agente desta organização usa mais esta ação.")}`,
          );
          setPendingName(null);
        },
        onError: (err) => {
          showApiError(err);
          setPendingName(null);
        },
      },
    );
  }

  function handleConfirmacao(name: string, pedeConfirmacao: boolean) {
    setPendingName(name);
    marcar.mutate(
      { name, pede_confirmacao: pedeConfirmacao },
      {
        onSuccess: () => {
          toast.success(
            pedeConfirmacao
              ? t("Confirmação ligada — o agente vai pedir a aprovação da equipe antes desta ação.")
              : t("Confirmação desligada — o agente faz esta ação sem esperar aprovação."),
          );
          setPendingName(null);
        },
        onError: (err) => {
          showApiError(err);
          setPendingName(null);
        },
      },
    );
  }

  const ligado = useRedesign();

  if (ligado) {
    const linhasDeSkill: LinhaDeAcao[] = [
      ...installed.map((skill) => ({
        tipo: "skill" as const,
        nome: skill.name,
        titulo: tituloDaSkill(skill.name),
        descricao: skill.description,
        instalada: true,
        skill,
        extras: skill,
      })),
      ...catalog.map((skill) => ({
        tipo: "skill" as const,
        nome: skill.name,
        titulo: tituloDaSkill(skill.name),
        descricao: skill.description,
        instalada: false,
        extras: skill,
      })),
    ];
    // Ferramentas com efeito (Leva 4): a coluna Confirmação só vale para elas.
    const linhasDeFerramenta: LinhaDeAcao[] = ferramentas.map((f) => ({
      tipo: "ferramenta" as const,
      nome: f.name,
      titulo: f.rotulo,
      descricao: f.explicacao,
      instalada: true,
      ferramenta: f,
      // Ligada = a organização não a desligou (migration 1050); desligada, nenhum agente a usa.
      extras: { agentes: f.agentes, usos_no_mes: f.usos_no_mes, ligada: f.ligada },
    }));
    const linhas = [...linhasDeFerramenta, ...linhasDeSkill];
    // UM estado por linha, o mesmo no selo, no contador, nos chips e no filtro: ligada ou desligada.
    const estaLigada = (l: LinhaDeAcao) => l.extras.ligada !== false;
    const ligadas = linhas.filter(estaLigada).length;
    const desligadas = linhas.length - ligadas;
    const pedemConfirmacao = linhasDeFerramenta.filter((l) => l.ferramenta?.pede_confirmacao === true).length;
    // Total do mês: skills e ferramentas, e só quando TODA linha foi contada (uma falha vira "—").
    const usosNoMes = linhas.every((l) => typeof l.extras.usos_no_mes === "number")
      ? linhas.reduce((soma, l) => soma + (l.extras.usos_no_mes ?? 0), 0).toLocaleString(tagDoIdioma)
      : "—";
    const chaveDaAcao = (l: LinhaDeAcao) => {
      const estado = l.extras.ligada;
      const ehFerramenta = l.tipo === "ferramenta";
      const ocupada = ehFerramenta ? ligarFerramenta.isPending : ligar.isPending;
      const nomeVisivel = ehFerramenta ? l.titulo : l.nome;
      return (
        <span
          className="inline-flex items-center gap-2"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Switch
            checked={estado !== false}
            disabled={!canManage || estado == null || (ocupada && pendingName === l.nome)}
            onCheckedChange={(v) => (ehFerramenta ? handleLigarFerramenta(l.nome, l.titulo, v) : handleLigar(l.nome, v))}
            aria-label={
              estado === false
                ? t("Ligar a ação {nome}").replace("{nome}", nomeVisivel)
                : t("Desligar a ação {nome}").replace("{nome}", nomeVisivel)
            }
          />
          <span className="text-xs text-[var(--color-text-muted)]">
            {estado == null ? "—" : estado ? t("Ligada") : t("Desligada")}
          </span>
        </span>
      );
    };
    const chaveDaConfirmacao = (f: FerramentaDaTela) => (
      <span className="inline-flex items-center gap-2">
        <Switch
          checked={f.pede_confirmacao === true}
          disabled={!canManage || f.pede_confirmacao == null || (marcar.isPending && pendingName === f.name)}
          onCheckedChange={(v) => handleConfirmacao(f.name, v)}
          aria-label={t("Pedir confirmação antes de: {acao}").replace("{acao}", f.rotulo)}
        />
        <span className="text-xs text-[var(--color-text-muted)]">
          {f.pede_confirmacao == null ? "—" : f.pede_confirmacao ? t("Sim") : t("Não")}
        </span>
      </span>
    );
    return (
      <>
        <ListaPadrao<LinhaDeAcao>
          pontaAPonta
          rotulo={t("Ações da IA")}
          descricao={t(
            "O que seus agentes podem fazer: as ferramentas que mexem no CRM e as habilidades que eles carregam quando a conversa pede.",
          )}
          resumoNoCabecalho
          resumo={[
            { rotulo: t("Ações ligadas"), valor: String(ligadas) },
            { rotulo: t("Pede confirmação"), valor: String(pedemConfirmacao) },
            { rotulo: t("Usos no mês"), valor: usosNoMes },
          ]}
          acoes={
            canManage ? (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".zip"
                  className="hidden"
                  onChange={handleFileChosen}
                />
                <Button
                  variant="secondary"
                  disabled={importSkill.isPending}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadSimple /> {importSkill.isPending ? t("Enviando…") : t("Enviar skill (.zip)")}
                </Button>
              </>
            ) : undefined
          }
          busca={{ placeholder: t("Buscar por nome ou descrição") }}
          pilulas={[
            { id: "todos", rotulo: t("Todos"), contagem: linhas.length },
            { id: "ligada", rotulo: t("Ligada"), contagem: ligadas },
            { id: "desligada", rotulo: t("Desligada"), contagem: desligadas },
          ]}
          contador={(n, total) =>
            t("{n} de {total} ações").replace("{n}", String(n)).replace("{total}", String(total))
          }
          colunas={[
            {
              id: "acao",
              titulo: t("Ação"),
              celula: (l) => (
                <span className="flex min-w-0 items-center gap-3">
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
                    {l.tipo === "ferramenta" ? <Lightning aria-hidden /> : <PuzzlePiece aria-hidden />}
                  </span>
                  <span className="flex min-w-0 flex-col gap-0.5 group-data-[painel=aberto]/lista:max-w-[16rem]">
                    <span className="flex items-center gap-2">
                      <span className="truncate font-semibold">{l.titulo}</span>
                      {l.skill?.versao_nova_catalogo ? <Badge variant="info">{t("Versão nova")}</Badge> : null}
                    </span>
                    {l.descricao ? (
                      <span className="line-clamp-1 text-xs text-[var(--color-text-muted)]">
                        {descricaoCurta(l.descricao)}
                      </span>
                    ) : null}
                  </span>
                </span>
              ),
            },
            {
              id: "agentes",
              titulo: t("Agentes"),
              ocultarComPainel: true,
              celula: (l) => (
                <span className="line-clamp-2 text-sm text-[var(--color-text-muted)]">
                  {rotuloDosAgentes(l.extras, t("Nenhum"))}
                </span>
              ),
            },
            {
              id: "confirmacao",
              titulo: t("Confirmação"),
              celula: (l) =>
                l.ferramenta ? (
                  <span>
                    {l.ferramenta.pede_confirmacao == null
                      ? "—"
                      : l.ferramenta.pede_confirmacao
                        ? t("Sim")
                        : t("Não")}
                  </span>
                ) : (
                  <span className="text-[var(--color-text-muted)]" title={t("Habilidade não executa nada sozinha")}>
                    —
                  </span>
                ),
            },
            {
              id: "usos",
              titulo: t("Usos no mês"),
              alinhar: "direita",
              ocultarComPainel: true,
              celula: (l) => <span className="tabular-nums">{rotuloDosUsos(l.extras, tagDoIdioma)}</span>,
            },
            {
              id: "status",
              titulo: t("Status"),
              celula: (l) =>
                l.extras.ligada == null ? (
                  <span>—</span>
                ) : (
                  <SeloDeStatus tom={l.extras.ligada ? "ok" : "neutro"}>
                    {l.extras.ligada ? t("Ligada") : t("Desligada")}
                  </SeloDeStatus>
                ),
            },
          ]}
          linhas={linhas}
          chave={(l) => `${l.tipo === "ferramenta" ? "f" : l.instalada ? "i" : "c"}:${l.nome}`}
          filtrar={(l, { busca, pilula }) =>
            (pilula === "todos" || (pilula === "ligada") === estaLigada(l)) &&
            `${l.titulo} ${l.nome} ${l.descricao}`.toLowerCase().includes(busca.trim().toLowerCase())
          }
          tituloDoPainel={(l) => l.titulo}
          seloDoPainel={(l) =>
            l.extras.ligada == null ? null : (
              <span className="self-start">
                <SeloDeStatus tom={l.extras.ligada ? "ok" : "neutro"}>
                  {l.extras.ligada ? t("Ligada") : t("Desligada")}
                </SeloDeStatus>
              </span>
            )
          }
          painel={(l) =>
            l.ferramenta ? (
              <div className="flex flex-col gap-4 text-sm">
                {l.descricao ? <p className="m-0 text-[var(--color-text-muted)]">{l.descricao}</p> : null}
                <CamposDoPainel
                  campos={[
                    { rotulo: t("Ação"), valor: l.titulo },
                    { rotulo: t("Agentes que podem usar"), valor: rotuloDosAgentes(l.extras, t("Nenhum")) },
                    { rotulo: t("Pede confirmação de uma pessoa"), valor: chaveDaConfirmacao(l.ferramenta) },
                    { rotulo: t("Usos no mês"), valor: <span className="tabular-nums">{rotuloDosUsos(l.extras, tagDoIdioma)}</span> },
                    { rotulo: t("Status"), valor: chaveDaAcao(l) },
                  ]}
                />
                {l.extras.ligada === false ? (
                  <p className="m-0 text-xs text-[var(--color-text-muted)]">
                    {t(
                      "Desligada: nenhum agente usa esta ferramenta até ela ser ligada de novo. O que cada agente tem marcado continua guardado.",
                    )}
                  </p>
                ) : null}
                <UltimasExecucoesDaFerramenta nome={l.nome} usosNoMes={l.extras.usos_no_mes} />
                <p className="m-0 text-xs text-[var(--color-text-muted)]">
                  {t(
                    "Com a confirmação ligada, quando o agente for usar esta ação ela não acontece na hora: vira uma sugestão em IA › Sugestões e só é feita quando alguém da equipe aprovar.",
                  )}
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-4 text-sm">
                {l.descricao ? <p className="m-0 text-[var(--color-text-muted)]">{l.descricao}</p> : null}
                <CamposDoPainel
                  campos={[
                    { rotulo: t("Agentes que podem usar"), valor: rotuloDosAgentes(l.extras, t("Nenhum")) },
                    { rotulo: t("Usos no mês"), valor: <span className="tabular-nums">{rotuloDosUsos(l.extras, tagDoIdioma)}</span> },
                    { rotulo: t("Nome técnico"), valor: <span className="font-mono text-xs">{l.nome}</span> },
                    {
                      rotulo: t("Origem"),
                      valor: !l.instalada
                        ? t("do catálogo, sem cópia instalada")
                        : l.skill?.source === "manual"
                          ? t("manual")
                          : t("do catálogo"),
                    },
                    { rotulo: t("Atualizada em"), valor: l.skill ? formatDate(l.skill.updated_at, tagDoIdioma) : "—" },
                    { rotulo: t("Ligada"), valor: chaveDaAcao(l) },
                  ]}
                />
                {l.extras.ligada === false ? (
                  <p className="m-0 text-xs text-[var(--color-text-muted)]">
                    {t(
                      "Desligada: nenhum agente usa esta ação até ela ser ligada de novo. O texto e as versões continuam guardados.",
                    )}
                  </p>
                ) : null}
                {l.skill?.versao_nova_catalogo ? (
                  <div className="flex flex-col gap-2 rounded-md border border-accent bg-accent-soft p-2.5 text-xs">
                    <AvisoDaVersaoNova skill={l.skill} />
                    {canManage ? (
                      <Button
                        size="sm"
                        disabled={install.isPending && pendingName === l.nome}
                        onClick={() => handleAdotarVersao(l.nome)}
                      >
                        <ArrowsClockwise />
                        {install.isPending && pendingName === l.nome ? t("Adotando…") : t("Adotar versão nova")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          }
          rodapeDoPainel={(l, fechar) => {
            if (l.ferramenta || !canManage) return null;
            return l.instalada ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => {
                    setEditando(l.nome);
                    fechar();
                  }}
                >
                  <PencilSimple /> {t("Editar")}
                </Button>
                <Button
                  variant="outline"
                  className="border-[var(--color-error)] text-[var(--color-error)] hover:bg-[var(--color-error-bg)]"
                  disabled={uninstall.isPending && pendingName === l.nome}
                  onClick={() => handleUninstall(l.nome)}
                >
                  <Trash /> {t("Desinstalar")}
                </Button>
              </>
            ) : (
              <Button disabled={install.isPending && pendingName === l.nome} onClick={() => handleInstall(l.nome)}>
                <DownloadSimple />
                {install.isPending && pendingName === l.nome ? t("Instalando…") : t("Instalar")}
              </Button>
            );
          }}
          rodapeNaTabela={
            <details className="text-xs text-[var(--color-text-muted)]">
              <summary className="cursor-pointer font-medium">{t("Mais opções")}</summary>
              <p className="mt-2 max-w-3xl">
                {t(
                  "Use Editar para ajustar o texto de uma skill instalada — cada salvamento cria uma versão nova e a anterior fica no histórico. Também dá para reenviar um .zip com o mesmo nome; a sua versão passa a valer no lugar da do catálogo.",
                )}
              </p>
            </details>
          }
          vazio={t("Nenhuma ação encontrada.")}
        />
        {editando !== null && (
          <EditorDeSkill
            nome={editando}
            aberto
            aoMudarAberto={(aberto) => {
              if (!aberto) setEditando(null);
            }}
          />
        )}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>{t("Skills instaladas")}</CardTitle>
              <CardDescription>
                {t(
                  "O que seus agentes já sabem fazer além da conversa comum — cada skill só entra em ação quando o assunto pede.",
                )}
              </CardDescription>
            </div>
            {canManage && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".zip"
                  className="hidden"
                  onChange={handleFileChosen}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={importSkill.isPending}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadSimple /> {importSkill.isPending ? t("Enviando…") : t("Enviar skill (.zip)")}
                </Button>
              </>
            )}
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {installed.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
              {t('Nenhuma skill instalada ainda. Instale uma pronta do catálogo abaixo ou envie a sua em "Enviar skill (.zip)".')}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {installed.map((skill) => (
                <li
                  key={skill.name}
                  className="flex flex-col gap-1.5 rounded-md border border-border/60 p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <PuzzlePiece className="text-accent" aria-hidden />
                    <span className="font-medium">{skill.name}</span>
                    <Badge variant={skill.source === "catalog" ? "info" : "neutral"} className="text-2xs">
                      {skill.source === "catalog" ? t("do catálogo") : t("manual")}
                    </Badge>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {t("atualizada em")} {formatDate(skill.updated_at, tagDoIdioma)}
                    </span>
                  </div>
                  {skill.description && <p className="text-text-muted">{skill.description}</p>}
                  {skill.versao_nova_catalogo && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-accent bg-accent-soft p-2.5 text-xs">
                      <AvisoDaVersaoNova skill={skill} />
                      {canManage && (
                        <Button
                          size="sm"
                          disabled={install.isPending && pendingName === skill.name}
                          onClick={() => handleAdotarVersao(skill.name)}
                          className="w-full sm:w-auto"
                        >
                          <ArrowsClockwise />
                          {install.isPending && pendingName === skill.name ? t("Adotando…") : t("Adotar versão nova")}
                        </Button>
                      )}
                    </div>
                  )}
                  {canManage && (
                    <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setEditando(skill.name)}
                        className="w-full sm:w-auto"
                      >
                        <PencilSimple /> {t("Editar")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={uninstall.isPending && pendingName === skill.name}
                        onClick={() => handleUninstall(skill.name)}
                        className="w-full sm:w-auto"
                      >
                        <Trash /> {t("Desinstalar")}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="flex items-start gap-2 rounded-md bg-accent-soft p-3 text-xs text-text-muted">
            <Info className="mt-0.5 shrink-0" aria-hidden />
            <p>
              {t(
                "Use Editar para ajustar o texto de uma skill instalada — cada salvamento cria uma versão nova e a anterior fica no histórico. Também dá para reenviar um .zip com o mesmo nome; a sua versão passa a valer no lugar da do catálogo.",
              )}
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("Catálogo")}</CardTitle>
          <CardDescription>
            {t("Skills prontas, mantidas pela plataforma, disponíveis para instalar com um clique.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {catalog.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
              {t("Nenhuma skill nova no catálogo — você já instalou tudo que a plataforma oferece hoje.")}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {catalog.map((skill) => (
                <li
                  key={skill.name}
                  className="flex flex-col gap-1.5 rounded-md border border-border/60 p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <PuzzlePiece aria-hidden />
                    <span className="font-medium">{skill.name}</span>
                  </div>
                  {skill.description && <p className="text-text-muted">{skill.description}</p>}
                  {canManage && (
                    <div className="flex sm:justify-end">
                      <Button
                        size="sm"
                        disabled={install.isPending && pendingName === skill.name}
                        onClick={() => handleInstall(skill.name)}
                        className="w-full sm:w-auto"
                      >
                        <DownloadSimple />
                        {install.isPending && pendingName === skill.name ? t("Instalando…") : t("Instalar")}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {editando !== null && (
        <EditorDeSkill
          nome={editando}
          aberto
          aoMudarAberto={(aberto) => {
            if (!aberto) setEditando(null);
          }}
        />
      )}
    </div>
  );
}
