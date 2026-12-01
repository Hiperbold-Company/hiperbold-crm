"use client";

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import * as React from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { PuzzlePiece, UploadSimple, DownloadSimple, Trash, Info, PencilSimple, ArrowsClockwise } from "@/lib/ui/icons";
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
import { useT } from "@/hooks/i18n/useT";
import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { useRedesign } from "@/lib/redesign/contexto";

/** Uma linha da tabela do redesign: skill instalada ou do catálogo. */
interface LinhaDeAcao {
  nome: string;
  descricao: string;
  instalada: boolean;
  skill?: InstalledSkill;
  /** Agentes, usos no mês e chave (B2/B4/B5); `null` em cada campo = não lido. */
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

export function SkillsClient({ initialState }: Props) {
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

  const ligado = useRedesign();

  if (ligado) {
    const linhas: LinhaDeAcao[] = [
      ...installed.map((skill) => ({
        nome: skill.name,
        descricao: skill.description,
        instalada: true,
        skill,
        extras: skill,
      })),
      ...catalog.map((skill) => ({
        nome: skill.name,
        descricao: skill.description,
        instalada: false,
        extras: skill,
      })),
    ];
    const comVersaoNova = installed.filter((s) => s.versao_nova_catalogo).length;
    const ligadas = linhas.filter((l) => l.extras.ligada !== false).length;
    const desligadas = linhas.filter((l) => l.extras.ligada === false).length;
    // Total do mês: só quando TODA linha foi contada (uma falha da contagem vira "—").
    const usosNoMes = linhas.every((l) => typeof l.extras.usos_no_mes === "number")
      ? linhas.reduce((soma, l) => soma + (l.extras.usos_no_mes ?? 0), 0).toLocaleString(tagDoIdioma)
      : "—";
    const chaveDaAcao = (l: LinhaDeAcao) => {
      const estado = l.extras.ligada;
      return (
        <span
          className="inline-flex items-center gap-2"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Switch
            checked={estado !== false}
            disabled={!canManage || estado == null || (ligar.isPending && pendingName === l.nome)}
            onCheckedChange={(v) => handleLigar(l.nome, v)}
            aria-label={
              estado === false
                ? t("Ligar a ação {nome}").replace("{nome}", l.nome)
                : t("Desligar a ação {nome}").replace("{nome}", l.nome)
            }
          />
          <span className="text-xs text-[var(--color-text-muted)]">
            {estado == null ? "—" : estado ? t("Ligada") : t("Desligada")}
          </span>
        </span>
      );
    };
    return (
      <>
        <ListaPadrao<LinhaDeAcao>
          pontaAPonta
          rotulo={t("Ações da IA")}
          descricao={t(
            "Habilidades especializadas que seus agentes carregam só quando a conversa pede — instale prontas do catálogo ou envie a sua.",
          )}
          resumoNoCabecalho
          resumo={[
            { rotulo: t("Ações ligadas"), valor: String(ligadas) },
            { rotulo: t("Usos no mês"), valor: usosNoMes },
            { rotulo: t("Com versão nova"), valor: String(comVersaoNova) },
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
            { id: "instaladas", rotulo: t("Instaladas"), contagem: installed.length },
            { id: "disponiveis", rotulo: t("Disponíveis"), contagem: catalog.length },
            { id: "desligadas", rotulo: t("Desligadas"), contagem: desligadas },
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
                    <PuzzlePiece aria-hidden />
                  </span>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-semibold">{l.nome}</span>
                    {l.descricao ? (
                      <span className="line-clamp-1 text-xs text-[var(--color-text-muted)]">{l.descricao}</span>
                    ) : null}
                  </span>
                </span>
              ),
            },
            {
              id: "agentes",
              titulo: t("Agentes"),
              celula: (l) => (
                <span className="line-clamp-2 text-sm text-[var(--color-text-muted)]">
                  {rotuloDosAgentes(l.extras, t("Nenhum"))}
                </span>
              ),
            },
            {
              id: "usos",
              titulo: t("Usos no mês"),
              celula: (l) => <span className="tabular-nums">{rotuloDosUsos(l.extras, tagDoIdioma)}</span>,
            },
            {
              id: "status",
              titulo: t("Status"),
              celula: (l) =>
                l.skill?.versao_nova_catalogo ? (
                  <Badge variant="info">{t("Versão nova")}</Badge>
                ) : l.instalada ? (
                  <Badge variant="success">{t("Instalada")}</Badge>
                ) : (
                  <Badge variant="neutral">{t("Disponível")}</Badge>
                ),
            },
            { id: "ligada", titulo: t("Ligada"), celula: chaveDaAcao },
          ]}
          linhas={linhas}
          chave={(l) => `${l.instalada ? "i" : "c"}:${l.nome}`}
          filtrar={(l, { busca, pilula }) =>
            (pilula === "todos" ||
              (pilula === "desligadas" ? l.extras.ligada === false : (pilula === "instaladas") === l.instalada)) &&
            `${l.nome} ${l.descricao}`.toLowerCase().includes(busca.trim().toLowerCase())
          }
          tituloDoPainel={(l) => l.nome}
          painel={(l, fechar) => (
            <div className="flex flex-col gap-4 text-sm">
              {l.descricao ? <p className="text-[var(--color-text-muted)]">{l.descricao}</p> : null}
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
                <dt className="text-[var(--color-text-muted)]">{t("Agentes que usam")}</dt>
                <dd>{rotuloDosAgentes(l.extras, t("Nenhum"))}</dd>
                <dt className="text-[var(--color-text-muted)]">{t("Usos no mês")}</dt>
                <dd className="tabular-nums">{rotuloDosUsos(l.extras, tagDoIdioma)}</dd>
                <dt className="text-[var(--color-text-muted)]">{t("Origem")}</dt>
                <dd>{l.skill?.source === "manual" ? t("manual") : t("do catálogo")}</dd>
                <dt className="text-[var(--color-text-muted)]">{t("Atualizada em")}</dt>
                <dd>{l.skill ? formatDate(l.skill.updated_at, tagDoIdioma) : "—"}</dd>
                <dt className="text-[var(--color-text-muted)]">{t("Ligada")}</dt>
                <dd>{chaveDaAcao(l)}</dd>
              </dl>
              {l.extras.ligada === false ? (
                <p className="text-xs text-[var(--color-text-muted)]">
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
              {canManage ? (
                <div className="flex flex-wrap gap-2">
                  {l.instalada ? (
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
                        variant="ghost"
                        disabled={uninstall.isPending && pendingName === l.nome}
                        onClick={() => handleUninstall(l.nome)}
                      >
                        <Trash /> {t("Desinstalar")}
                      </Button>
                    </>
                  ) : (
                    <Button
                      disabled={install.isPending && pendingName === l.nome}
                      onClick={() => handleInstall(l.nome)}
                    >
                      <DownloadSimple />
                      {install.isPending && pendingName === l.nome ? t("Instalando…") : t("Instalar")}
                    </Button>
                  )}
                </div>
              ) : null}
            </div>
          )}
          rodape={
            <details className="w-full max-w-3xl text-xs text-[var(--color-text-muted)]">
              <summary className="cursor-pointer font-medium">{t("Mais opções")}</summary>
              <p className="mt-2">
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
