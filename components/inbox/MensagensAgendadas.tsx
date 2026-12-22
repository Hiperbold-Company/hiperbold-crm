"use client";
/**
 * Os balões "agendada" no fim da conversa (migration 1017).
 *
 * Um balão por mensagem que ainda vai sair, com a hora (no fuso da organização),
 * o texto e os botões Editar e Cancelar. Some quando a mensagem sai e vira a
 * mensagem real da conversa. A que falhou ANTES de virar mensagem (janela
 * fechada sem modelo, contato bloqueado, quem agendou saiu da equipe) fica com o
 * motivo e o botão Dispensar; a que falhou no canal aparece como a bolha de falha
 * da própria mensagem.
 *
 * Editar e cancelar só para quem agendou, ou gerente e acima — a mesma régua da
 * rota, que é quem decide de verdade.
 */
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useFusoDaOrganizacao } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import {
  useCancelarAgendada,
  useEditarAgendada,
  useEnviosDaAgendada,
  useMensagensAgendadas,
  type MensagemAgendada,
} from "@/hooks/inbox/useMensagensAgendadas";
import { DocumentCard } from "@/components/inbox/media/DocumentCard";
import { ImageMedia } from "@/components/inbox/media/ImageMedia";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { useRotuloDaRepeticao } from "@/components/inbox/composer/AgendarMensagem";
import { FUSO_PADRAO, instanteDaParede, paredeDoInstante, rotuloDoHorario } from "@/lib/mensagens-agendadas/horario";
import { horarioValido } from "@/lib/mensagens-agendadas/regras";
import { MENSAGEM_HORARIO_INVALIDO } from "@/lib/mensagens-agendadas/textos";
import { useRedesign } from "@/lib/redesign/contexto";
import { ArrowsClockwise, CalendarBlank } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

const CAMPO =
  "rounded-md border border-input bg-background px-2 text-base md:text-sm focus:outline-hidden focus:ring-1 focus:ring-ring";

export function MensagensAgendadas({
  conversationId,
  usuarioId,
  gerente,
}: {
  conversationId: string;
  usuarioId: string | null;
  gerente: boolean;
}) {
  const { data } = useMensagensAgendadas(conversationId);
  const fuso = useFusoDaOrganizacao() ?? FUSO_PADRAO;
  if (!data || data.length === 0) return null;
  return (
    <div data-testid="mensagens-agendadas" className="space-y-1 pt-1">
      {data.map((agendada) => (
        <BalaoAgendado
          key={agendada.id}
          agendada={agendada}
          fuso={fuso}
          podeMudar={gerente || (usuarioId !== null && agendada.created_by === usuarioId)}
        />
      ))}
    </div>
  );
}

export function BalaoAgendado({
  agendada,
  fuso,
  podeMudar,
}: {
  agendada: MensagemAgendada;
  fuso: string;
  podeMudar: boolean;
}) {
  const t = useT();
  const redesign = useRedesign();
  const tag = useTagDeIdioma();
  const editar = useEditarAgendada();
  const cancelar = useCancelarAgendada();
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState("");
  const [data, setData] = useState("");
  const [hora, setHora] = useState("");

  const quando = new Date(agendada.send_at);
  const rotulo = rotuloDoHorario(quando, fuso, tag);
  const falhou = agendada.status === "falhou";
  const enviando = agendada.status === "enviando";
  const temAnexo = Boolean(agendada.media_storage_path);
  // A SÉRIE (migration 1056): o balão é um só, com a PRÓXIMA ocorrência.
  const rotuloDaRepeticao = useRotuloDaRepeticao();
  const repete = Boolean(agendada.recorrencia && agendada.recorrencia !== "nenhuma");
  const [verEnvios, setVerEnvios] = useState(false);

  function abrirEdicao() {
    const parede = paredeDoInstante(quando, fuso);
    setTexto(agendada.body);
    setData(parede.data);
    setHora(parede.hora);
    setEditando(true);
  }

  function salvar() {
    const novoQuando = instanteDaParede(data, hora, fuso);
    const trocouHorario = novoQuando !== null && novoQuando.getTime() !== quando.getTime();
    if (trocouHorario && !horarioValido(novoQuando, new Date())) {
      toast.error(t(MENSAGEM_HORARIO_INVALIDO));
      return;
    }
    const novoTexto = texto.trim();
    editar.mutate(
      {
        agendada,
        ...((novoTexto || temAnexo) && novoTexto !== agendada.body ? { body: novoTexto } : {}),
        ...(trocouHorario ? { sendAt: novoQuando } : {}),
      },
      {
        onSuccess: () => {
          setEditando(false);
          toast.success(t("Mensagem agendada atualizada."));
        },
      },
    );
  }

  return (
    // `pr-7`: a borda direita das bolhas (px-4 da linha + o vão das ações). Sem
    // ela o balão ia até a borda da thread, ~28px além dos outros (medido).
    <div className="flex justify-end pl-4 pr-7">
      <div
        data-testid="balao-agendado"
        className={cn(
          "max-w-[85%] rounded-lg border border-dashed px-3 py-2 text-sm",
          falhou
            ? "border-destructive/50 bg-destructive/5"
            : "border-primary/50 bg-primary/5",
        )}
      >
        <div className="mb-1 flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
          <CalendarBlank size={13} weight="regular" aria-hidden />
          {falhou
            ? t("Agendada para {data} às {hora} · não enviada").replace("{data}", rotulo.data).replace("{hora}", rotulo.hora)
            : enviando
              ? t("Enviando agora…")
              : t("Agendada para {data} às {hora}").replace("{data}", rotulo.data).replace("{hora}", rotulo.hora)}
        </div>

        {editando ? (
          <div className="space-y-2">
            <textarea
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              rows={3}
              aria-label={t("Texto da mensagem agendada")}
              className={cn(CAMPO, "w-full resize-y py-1.5")}
            />
            {temAnexo && (
              <p className="text-2xs text-muted-foreground">{t("Para trocar o arquivo, cancele e agende de novo.")}</p>
            )}
            <div className="flex gap-2">
              <input
                type="date"
                value={data}
                onChange={(e) => setData(e.target.value)}
                aria-label={t("Data")}
                className={cn(CAMPO, "h-9 flex-1")}
              />
              <input
                type="time"
                value={hora}
                onChange={(e) => setHora(e.target.value)}
                aria-label={t("Hora")}
                className={cn(CAMPO, "h-9 w-28")}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditando(false)}>
                {t("Voltar")}
              </Button>
              <Button type="button" size="sm" onClick={salvar} disabled={editar.isPending || (!texto.trim() && !temAnexo)}>
                {editar.isPending ? t("Salvando…") : t("Salvar")}
              </Button>
            </div>
          </div>
        ) : (
          <>
            {temAnexo && <AnexoDoBalao agendada={agendada} />}
            {agendada.body && <p className="whitespace-pre-wrap break-words">{agendada.body}</p>}
            {repete && redesign && (
              <div className="mt-1 flex flex-wrap items-center gap-2" data-testid="balao-agendado-repeticao">
                <span
                  data-testid="selo-da-repeticao"
                  className="inline-flex h-5 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 text-2xs font-medium text-primary"
                >
                  <ArrowsClockwise size={11} weight="bold" aria-hidden />
                  {rotuloDaRepeticao({ recorrencia: agendada.recorrencia!, intervalo_dias: agendada.intervalo_dias ?? null })}
                  {agendada.termino_local
                    ? `, ${t("até {data}").replace("{data}", agendada.termino_local.slice(0, 10).split("-").reverse().join("/"))}`
                    : null}
                </span>
                <button
                  type="button"
                  className="text-2xs text-primary hover:underline"
                  onClick={() => setVerEnvios((v) => !v)}
                >
                  {verEnvios ? t("Esconder envios") : t("Ver envios")}
                </button>
              </div>
            )}
            {repete && !redesign && (
              <p className="mt-1 text-2xs text-muted-foreground" data-testid="balao-agendado-repeticao">
                {agendada.termino_local
                  ? t("Repete: {repeticao}, até {data}")
                      .replace("{repeticao}", rotuloDaRepeticao({ recorrencia: agendada.recorrencia!, intervalo_dias: agendada.intervalo_dias ?? null }))
                      .replace("{data}", agendada.termino_local.slice(0, 10).split("-").reverse().join("/"))
                  : t("Repete: {repeticao}").replace(
                      "{repeticao}",
                      rotuloDaRepeticao({ recorrencia: agendada.recorrencia!, intervalo_dias: agendada.intervalo_dias ?? null }),
                    )}
                {" · "}
                <button type="button" className="underline" onClick={() => setVerEnvios((v) => !v)}>
                  {verEnvios ? t("Esconder envios") : t("Ver envios")}
                </button>
              </p>
            )}
            {repete && verEnvios && <EnviosDaSerie id={agendada.id} fuso={fuso} redesign={redesign} />}
            {agendada.template && (
              <p className="mt-1 text-2xs text-muted-foreground">
                {(temAnexo
                  ? t("Se a janela de 24 horas estiver fechada, sai o modelo {modelo}, sem o anexo.")
                  : t("Se a janela de 24 horas estiver fechada, sai o modelo {modelo}.")
                ).replace("{modelo}", agendada.template.name)}
              </p>
            )}
            {agendada.status === "agendada" && agendada.adiada_ate && (
              <p className="mt-1 text-2xs text-muted-foreground">
                {t("Fora do horário de envio da conexão: sai quando ele abrir.")}
              </p>
            )}
            {falhou && agendada.motivo && (
              <p role="status" className="mt-1 text-xs text-destructive">
                {t(agendada.motivo)}
              </p>
            )}
            {podeMudar && !enviando && (
              <div className="mt-2 flex justify-end gap-2">
                {!falhou && (
                  <Button type="button" size="sm" variant="ghost" onClick={abrirEdicao}>
                    {t("Editar")}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={cancelar.isPending}
                  onClick={() =>
                    cancelar.mutate(agendada, {
                      onSuccess: () =>
                        toast.success(falhou ? t("Aviso dispensado.") : t("Mensagem agendada cancelada.")),
                    })
                  }
                >
                  {falhou ? t("Dispensar") : repete ? t("Cancelar repetição") : t("Cancelar")}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** O arquivo que vai sair, com as mesmas peças da mensagem enviada (miniatura ou cartão). */
function AnexoDoBalao({ agendada }: { agendada: MensagemAgendada }) {
  const t = useT();
  const marca = useMarcaDoChat();
  const src = `/api/v1/scheduled-messages/${agendada.id}/media`;
  return (
    <div className="mb-1" data-testid="balao-agendado-anexo" data-rd-chat={marca("agendada-anexo")}>
      {agendada.media_mime?.startsWith("image/") ? (
        <ImageMedia messageId={agendada.id} alt={agendada.media_filename ?? t("Imagem")} src={src} />
      ) : (
        <DocumentCard
          messageId={agendada.id}
          mime={agendada.media_mime ?? null}
          sizeBytes={agendada.media_size_bytes ?? null}
          storagePath={agendada.media_storage_path ?? null}
          isOutbound={false}
          fileName={agendada.media_filename}
          src={src}
        />
      )}
    </div>
  );
}

/** O histórico da série: uma linha por ocorrência, com o desfecho e o motivo. */
function EnviosDaSerie({ id, fuso, redesign }: { id: string; fuso: string; redesign: boolean }) {
  const t = useT();
  const tag = useTagDeIdioma();
  const { data, isLoading } = useEnviosDaAgendada(id);
  if (isLoading) return <p className="mt-1 text-2xs text-muted-foreground">{t("Carregando…")}</p>;
  if (!data || data.length === 0) {
    return <p className="mt-1 text-2xs text-muted-foreground">{t("Nenhum envio desta repetição ainda.")}</p>;
  }
  return (
    <ul className="mt-1 space-y-0.5 text-2xs text-muted-foreground" data-testid="envios-da-serie">
      {data.map((o) => {
        const r = rotuloDoHorario(new Date(o.prevista_para), fuso, tag);
        const desfecho =
          o.status === "enviada" ? t("enviada") : o.status === "falhou" ? t("não enviada") : t("cancelada");
        return (
          <li key={o.id}>
            {r.data} {r.hora} · {desfecho}
            {o.motivo ? (
              redesign ? (
                <span className="text-muted-foreground"> · {t(o.motivo)}</span>
              ) : (
                ` · ${t(o.motivo)}`
              )
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
