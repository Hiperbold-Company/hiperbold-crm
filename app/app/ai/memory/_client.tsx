"use client";

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import * as React from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Archive, ArrowsClockwise, Plus } from "@/lib/ui/icons";
import { usePermission } from "@/hooks/auth/AuthProvider";
import {
  useOrgMemory,
  usePublishOrgMemory,
  useCreateOrgMemoryEntry,
  useSetOrgMemoryEntryStatus,
  useSetOrgMemoryEntryValidity,
  useOrgMemoryVersion,
  type OrgMemoryState,
  type OrgMemoryVersionMeta,
  type OrigemDaMemoria,
} from "@/hooks/ai/useOrgMemory";
import { useT } from "@/hooks/i18n/useT";
import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { SeloDeStatus, type TomDoSelo } from "@/components/redesign/SeloDeStatus";
import { useRedesign } from "@/lib/redesign/contexto";

type EntradaDaMemoria = OrgMemoryState["entries"][number];

interface Props {
  initialState: OrgMemoryState;
}

/**
 * Data de CALENDÁRIO (`YYYY-MM-DD`) para a tela.
 *
 * `formatDate` converte instante — e "2026-10-26" lido como instante é meia-noite
 * UTC, que no Brasil aparece como 25/10 às 21h. O prazo do aprendizado é um dia,
 * não um momento: monta-se a data no calendário local, sem fuso no meio.
 */
/**
 * Campo "Vale até" da linha. Grava ao SAIR do campo, e só se mudou: o navegador
 * emite um valor completo a cada segmento digitado ("0002-11-15" no primeiro
 * dígito do ano), e gravar a cada `onChange` salvava essa data pela metade e
 * tirava o foco no meio da digitação. A `key` de quem usa remonta o campo quando
 * o servidor devolve outro valor.
 */
export function ValidadeDaLinha({
  id,
  valor,
  onSalvar,
}: {
  id: string;
  valor: string;
  onSalvar: (dia: string) => void;
}) {
  return (
    <Input
      id={id}
      type="date"
      defaultValue={valor}
      onBlur={(e) => {
        if (e.target.value !== valor) onSalvar(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      className="w-full sm:w-44"
    />
  );
}

export function formatDateOnly(dia: string, idioma: string): string {
  const [ano, mes, diaDoMes] = dia.split("-").map(Number);
  if (!ano || !mes || !diaDoMes) return dia;
  // `new Date(2, …)` lê o ano 2 como 1902; setFullYear não reinterpreta.
  const data = new Date(2000, mes - 1, diaDoMes);
  data.setFullYear(ano);
  return data.toLocaleDateString(idioma, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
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

export function OrgMemoryClient({ initialState }: Props) {
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  const ligado = useRedesign();
  // Exaustivo por tipo: uma origem nova no CHECK sem rótulo aqui para de compilar,
  // em vez de a tela chamar de "manual" o que a IA anotou.
  const rotuloDaOrigem: Record<OrigemDaMemoria, string> = {
    manual: t("manual"),
    flywheel: t("aprendido automaticamente"),
    agent: t("anotado pelo agente"),
  };
  const { data } = useOrgMemory(initialState);
  const document = data?.document ?? null;
  const versions = data?.versions ?? [];
  const entries = data?.entries ?? [];
  const canPublish = usePermission("ai.memory.publish");

  const [content, setContent] = React.useState(document?.content ?? "");
  const [historyTarget, setHistoryTarget] = React.useState<OrgMemoryVersionMeta | null>(null);
  const [showArchived, setShowArchived] = React.useState(false);
  const [formOpen, setFormOpen] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const [body, setBody] = React.useState("");
  const [validUntil, setValidUntil] = React.useState("");

  const publish = usePublishOrgMemory();
  const createEntry = useCreateOrgMemoryEntry();
  const setStatus = useSetOrgMemoryEntryStatus();
  const setValidity = useSetOrgMemoryEntryValidity();
  const versionDetail = useOrgMemoryVersion(historyTarget?.id ?? null);

  // Sincroniza o textarea quando a versão ativa mudar sob nós (ex.: outro admin publicou).
  const lastSyncedRef = React.useRef(document?.version_id ?? null);
  React.useEffect(() => {
    if (document?.version_id !== lastSyncedRef.current) {
      lastSyncedRef.current = document?.version_id ?? null;
      setContent(document?.content ?? "");
    }
  }, [document?.version_id, document?.content]);

  const isDirty = content !== (document?.content ?? "");
  const canSubmitPublish = canPublish && isDirty && content.trim().length > 0;

  function handlePublish() {
    publish.mutate(content, {
      onSuccess: (res) => {
        toast.success(
          `${t("Versão")} v${res.data.version_number} ${t("publicada — já vale para todos os agentes.")}`,
        );
      },
      onError: showApiError,
    });
  }

  function handleRestore(versionContent: string, versionNumber: number) {
    setContent(versionContent);
    setHistoryTarget(null);
    toast.info(
      `${t("Conteúdo da")} v${versionNumber} ${t('carregado no editor. Clique em "Publicar versão" para confirmar.')}`,
    );
  }

  function handleCreateEntry(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !body.trim()) return;
    createEntry.mutate(
      { title: title.trim(), body: body.trim(), valid_until: validUntil || null },
      {
        onSuccess: () => {
          toast.success(t("Aprendizado adicionado."));
          setTitle("");
          setBody("");
          setValidUntil("");
          setFormOpen(false);
        },
        onError: showApiError,
      },
    );
  }

  function handleSetValidity(id: string, dia: string) {
    setValidity.mutate(
      { id, valid_until: dia || null },
      {
        onSuccess: () => toast.success(t("Validade atualizada.")),
        onError: showApiError,
      },
    );
  }

  function handleToggleArchive(id: string, next: "archived" | "active") {
    setStatus.mutate(
      { id, status: next },
      {
        onSuccess: () => {
          toast.success(next === "archived" ? t("Aprendizado arquivado.") : t("Aprendizado reativado."));
        },
        onError: showApiError,
      },
    );
  }

  const visibleEntries = entries.filter((e) => (showArchived ? e.status === "archived" : e.status === "active"));
  const pendentes = entries.filter((e) => e.status === "proposed");

  function handleDecidirSugestao(id: string, next: "archived" | "active") {
    setStatus.mutate(
      { id, status: next },
      {
        onSuccess: () => {
          toast.success(next === "active" ? t("Aprendizado aprovado.") : t("Aprendizado arquivado."));
        },
        onError: showApiError,
      },
    );
  }

  const cartaoDoDocumento = (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>{t("Documento da organização")}</CardTitle>
            <CardDescription>
              {t(
                'O texto-base que qualquer agente de IA lê antes de responder — como a "política da casa" que todo atendente novo teria que decorar.',
              )}
            </CardDescription>
          </div>
          {document ? (
            <Badge variant="success">
              v{document.version_number} {t("ativa")}
            </Badge>
          ) : (
            <Badge variant="neutral">{t("Nenhuma versão publicada ainda")}</Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder={t(
            "Ex.: Nunca prometa desconto sem confirmar com um humano. Horário de atendimento: 9h–18h, seg-sex. Sempre chame o cliente pelo primeiro nome.",
          )}
          className="min-h-[220px] font-mono text-sm"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {content.length} {t("caracteres")}
          </span>
          <div className="flex items-center gap-2">
            {!canPublish && (
              <span className="text-xs text-muted-foreground">
                {t("Somente admins podem publicar uma nova versão.")}
              </span>
            )}
            <Button
              onClick={handlePublish}
              disabled={!canSubmitPublish || publish.isPending}
            >
              {publish.isPending ? t("Publicando…") : t("Publicar versão")}
            </Button>
          </div>
        </div>

        {versions.length > 0 && (
          <div className="mt-4 border-t border-border pt-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">{t("Histórico de versões")}</p>
            <ul className="flex flex-col gap-1">
              {versions.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    onClick={() => setHistoryTarget(v)}
                    className="flex w-full items-center gap-3 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent-soft"
                  >
                    <span className="font-mono text-xs">v{v.version_number}</span>
                    <span className="text-xs text-muted-foreground">{formatDate(v.created_at, tagDoIdioma)}</span>
                    {document?.version_id === v.id && (
                      <Badge variant="success" className="text-2xs">
                        {t("ativa")}
                      </Badge>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );

  const formularioDeNovo = (
    <form
        onSubmit={handleCreateEntry}
        className="flex flex-col gap-3 rounded-md border border-border bg-surface-elevated p-4"
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="entry-title">{t("Título")}</Label>
          <Input
            id="entry-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("Ex.: Não oferecer frete grátis no primeiro contato")}
            maxLength={200}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="entry-body">{t("O que o agente deve saber")}</Label>
          <Textarea
            id="entry-body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t("Descreva a regra ou o aprendizado em texto simples.")}
            className="min-h-[100px]"
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="entry-valid-until">{t("Vale até (opcional)")}</Label>
          <Input
            id="entry-valid-until"
            type="date"
            value={validUntil}
            onChange={(e) => setValidUntil(e.target.value)}
            className="w-full sm:w-56"
          />
          <p className="text-xs text-muted-foreground">
            {t(
              "Sem data, o aprendizado vale para sempre. Com data, ele sai sozinho da conversa dos agentes depois desse dia — é assim que a programação da semana ou o cardápio do dia deixam de valer.",
            )}
          </p>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setFormOpen(false)}>
            {t("Cancelar")}
          </Button>
          <Button type="submit" size="sm" disabled={createEntry.isPending}>
            {createEntry.isPending ? t("Salvando…") : t("Salvar aprendizado")}
          </Button>
        </div>
      </form>
  );

  const dialogoDeVersao = (
    <Dialog open={historyTarget != null} onOpenChange={(o) => !o && setHistoryTarget(null)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t("Versão")} v{historyTarget?.version_number}
          </DialogTitle>
          <DialogDescription>
            {historyTarget ? `${t("Publicada em")} ${formatDate(historyTarget.created_at, tagDoIdioma)}` : null}
          </DialogDescription>
        </DialogHeader>
        {versionDetail.isLoading ? (
          <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
        ) : (
          <pre className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-surface-elevated p-4 font-mono text-sm">
            {versionDetail.data?.content}
          </pre>
        )}
        <DialogFooter>
          <Button
            variant="secondary"
            disabled={!versionDetail.data}
            onClick={() =>
              versionDetail.data &&
              handleRestore(versionDetail.data.content, versionDetail.data.version_number)
            }
          >
            {t("Restaurar como nova versão")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  if (ligado) {
    const emUso = entries.filter((e) => e.status === "active");
    const arquivados = entries.filter((e) => e.status === "archived");
    const statusDe = (e: EntradaDaMemoria): { tom: TomDoSelo; rotulo: string } =>
      e.status === "active"
        ? { tom: "ok", rotulo: t("Em uso") }
        : e.status === "proposed"
          ? { tom: "atencao", rotulo: t("Aguardando sua revisão") }
          : { tom: "neutro", rotulo: t("Arquivado") };
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {formOpen ? <div className="px-7 pt-5">{formularioDeNovo}</div> : null}
        <ListaPadrao<EntradaDaMemoria>
          pontaAPonta
          resumoNoCabecalho
          rotulo={t("Memória")}
          descricao={t("O que o agente já aprendeu sobre a sua operação e reaproveita.")}
          acoes={
            <Button type="button" data-rd-memoria="novo" onClick={() => setFormOpen((v) => !v)}>
              <Plus aria-hidden /> {t("Novo aprendizado")}
            </Button>
          }
          resumo={[
            { rotulo: t("Aprendizados guardados"), valor: String(emUso.length) },
            { rotulo: t("Aguardando sua revisão"), valor: String(pendentes.length) },
          ]}
          contador={(n, total) =>
            t("{n} de {total} aprendizados").replace("{n}", String(n)).replace("{total}", String(total))
          }
          busca={{ placeholder: t("Buscar por aprendizado") }}
          pilulas={[
            { id: "todos", rotulo: t("Todos"), contagem: entries.length },
            { id: "active", rotulo: t("Em uso"), contagem: emUso.length },
            { id: "proposed", rotulo: t("Aguardando sua revisão"), contagem: pendentes.length },
            { id: "archived", rotulo: t("Arquivado"), contagem: arquivados.length },
          ]}
          colunas={[
            {
              id: "aprendizado",
              titulo: t("Aprendizado"),
              celula: (e) => <span className="block max-w-[420px] truncate font-semibold">{e.title}</span>,
            },
            { id: "origem", titulo: t("De onde veio"), celula: (e) => <span>{rotuloDaOrigem[e.source]}</span> },
            { id: "agente", titulo: t("Agente"), celula: (e) => <span>{e.agent_name ?? "—"}</span> },
            {
              id: "validade",
              titulo: t("Vale até"),
              celula: (e) => (
                <span className="tabular-nums">
                  {e.valid_until ? formatDateOnly(e.valid_until, tagDoIdioma) : t("sem prazo")}
                </span>
              ),
            },
            {
              id: "status",
              titulo: t("Status"),
              celula: (e) => {
                const s = statusDe(e);
                return <SeloDeStatus tom={s.tom}>{s.rotulo}</SeloDeStatus>;
              },
            },
          ]}
          linhas={entries}
          chave={(e) => e.id}
          filtrar={(e, { busca, pilula }) =>
            (pilula === "todos" || e.status === pilula) &&
            `${e.title} ${e.body}`.toLowerCase().includes(busca.trim().toLowerCase())
          }
          tituloDoPainel={(e) => e.title}
          painel={(e, fechar) => (
            <div className="space-y-4 text-sm">
              <SeloDeStatus tom={statusDe(e).tom}>{statusDe(e).rotulo}</SeloDeStatus>
              <p className="whitespace-pre-wrap text-[var(--color-text-muted)]">{e.body}</p>
              <p className="text-xs text-[var(--color-text-muted)]">
                {rotuloDaOrigem[e.source]} · {formatDate(e.created_at, tagDoIdioma)}
              </p>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`entry-validade-${e.id}`} className="text-xs">
                  {t("Vale até")}
                </Label>
                <ValidadeDaLinha
                  key={`${e.id}-${e.valid_until ?? ""}`}
                  id={`entry-validade-${e.id}`}
                  valor={e.valid_until ?? ""}
                  onSalvar={(dia) => handleSetValidity(e.id, dia)}
                />
              </div>
              <div className="flex gap-2">
                {e.status === "proposed" ? (
                  <>
                    <Button
                      type="button"
                      disabled={setStatus.isPending}
                      onClick={() => {
                        handleDecidirSugestao(e.id, "active");
                        fechar();
                      }}
                    >
                      {t("Aprovar")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={setStatus.isPending}
                      onClick={() => {
                        handleDecidirSugestao(e.id, "archived");
                        fechar();
                      }}
                    >
                      <Archive aria-hidden /> {t("Arquivar")}
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={setStatus.isPending}
                    onClick={() => {
                      handleToggleArchive(e.id, e.status === "active" ? "archived" : "active");
                      fechar();
                    }}
                  >
                    {e.status === "active" ? (
                      <>
                        <Archive aria-hidden /> {t("Arquivar")}
                      </>
                    ) : (
                      <>
                        <ArrowsClockwise aria-hidden /> {t("Reativar")}
                      </>
                    )}
                  </Button>
                )}
              </div>
            </div>
          )}
          vazio={t(
            'Nenhum aprendizado ainda. Use "+ Novo aprendizado" para ensinar algo que os agentes devem lembrar em toda conversa — ou aguarde o sistema sugerir aprendizados automaticamente a partir do atendimento real.',
          )}
          rodape={
            <details className="w-full max-w-3xl" data-rd-memoria="mais-opcoes">
              <summary className="cursor-pointer text-sm font-semibold text-[var(--color-text-muted)]">
                {t("Mais opções")} — {t("Documento da organização")}
              </summary>
              <div className="mt-3">{cartaoDoDocumento}</div>
            </details>
          }
        />
        {dialogoDeVersao}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {cartaoDoDocumento}

      {pendentes.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{t("Aguardando aprovação")}</CardTitle>
            <CardDescription>
              {t(
                "Sugestões que o assistente anotou durante conversas. Nenhum agente as segue até você aprovar. Leia com atenção: o que for aprovado passa a valer para todos os clientes.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ol className="flex flex-col gap-2">
              {pendentes.map((entry) => (
                <li key={entry.id} className="flex flex-col gap-1.5 rounded-md border border-border/60 p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{entry.title}</span>
                    <Badge variant="info" className="text-2xs">
                      {rotuloDaOrigem[entry.source]}
                    </Badge>
                    <span className="ml-auto text-xs text-muted-foreground">{formatDate(entry.created_at, tagDoIdioma)}</span>
                  </div>
                  <p className="whitespace-pre-wrap text-text-muted">{entry.body}</p>
                  <div className="flex gap-2 sm:justify-end">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={setStatus.isPending}
                      onClick={() => handleDecidirSugestao(entry.id, "archived")}
                    >
                      <Archive /> {t("Arquivar")}
                    </Button>
                    <Button size="sm" disabled={setStatus.isPending} onClick={() => handleDecidirSugestao(entry.id, "active")}>
                      {t("Aprovar")}
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>{t("Aprendizados")}</CardTitle>
              <CardDescription>
                {t(
                  "Fatos e correções pontuais que os agentes também levam em conta — adicionados à mão ou aprendidos automaticamente pelo sistema a partir de conversas reais.",
                )}
              </CardDescription>
            </div>
            <Button variant="secondary" size="sm" onClick={() => setFormOpen((v) => !v)}>
              <Plus /> {t("Novo aprendizado")}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {formOpen && formularioDeNovo}

          {entries.some((e) => e.status === "archived") && (
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className="self-start text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              {showArchived ? t("Ver aprendizados ativos") : t("Ver aprendizados arquivados")}
            </button>
          )}

          {visibleEntries.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
              {showArchived
                ? t("Nenhum aprendizado arquivado.")
                : t(
                    'Nenhum aprendizado ainda. Use "+ Novo aprendizado" para ensinar algo que os agentes devem lembrar em toda conversa — ou aguarde o sistema sugerir aprendizados automaticamente a partir do atendimento real.',
                  )}
            </p>
          ) : (
            <ol className="flex flex-col gap-2">
              {visibleEntries.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-col gap-1.5 rounded-md border border-border/60 p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{entry.title}</span>
                    <Badge variant={entry.source === "manual" ? "neutral" : "info"} className="text-2xs">
                      {rotuloDaOrigem[entry.source]}
                    </Badge>
                    <span className="ml-auto text-xs text-muted-foreground">{formatDate(entry.created_at, tagDoIdioma)}</span>
                  </div>
                  <p className="whitespace-pre-wrap text-text-muted">{entry.body}</p>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`entry-validade-${entry.id}`} className="text-xs">
                        {t("Vale até")}
                      </Label>
                      <div className="flex flex-wrap items-center gap-2">
                        <ValidadeDaLinha
                          key={`${entry.id}-${entry.valid_until ?? ""}`}
                          id={`entry-validade-${entry.id}`}
                          valor={entry.valid_until ?? ""}
                          onSalvar={(dia) => handleSetValidity(entry.id, dia)}
                        />
                        <Badge variant={entry.valid_until ? "info" : "neutral"} className="text-2xs">
                          {entry.valid_until
                            ? `${t("vale até")} ${formatDateOnly(entry.valid_until, tagDoIdioma)}`
                            : t("sem prazo")}
                        </Badge>
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={setStatus.isPending}
                      onClick={() =>
                        handleToggleArchive(entry.id, entry.status === "active" ? "archived" : "active")
                      }
                      className="w-full sm:w-auto"
                    >
                      {entry.status === "active" ? (
                        <>
                          <Archive /> {t("Arquivar")}
                        </>
                      ) : (
                        <>
                          <ArrowsClockwise /> {t("Reativar")}
                        </>
                      )}
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>

      {dialogoDeVersao}
    </div>
  );
}
