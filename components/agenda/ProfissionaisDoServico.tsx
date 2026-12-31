"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDaAgenda } from "@/lib/redesign/agenda";
import { CaretDown, CaretUp, DragHandle, Plus, X } from "@/lib/ui/icons";

/** 44 px no celular (toque), 32 px do computador em diante. */
const BOTAO = "size-11 shrink-0 sm:size-8";

/** Leva quem está em `de` para `para`, sem mexer na ordem dos outros. */
export function moverNaOrdem(ids: string[], de: number, para: number): string[] {
  const ordem = [...ids];
  const [id] = ordem.splice(de, 1);
  if (id === undefined || para < 0 || para >= ids.length) return ids;
  ordem.splice(para, 0, id);
  return ordem;
}

/**
 * Quem atende o serviço, na ordem de preferência. A ORDEM DA LISTA é o que se
 * grava: com mais de um livre no horário, `fn_calendar_service_check` escolhe o
 * primeiro (migration 1303).
 */
export function ProfissionaisDoServico({
  escolhidos,
  pessoas,
  individual,
  onChange,
}: {
  escolhidos: string[];
  pessoas: Array<{ id: string; nome: string; recebeAtendimento?: boolean }>;
  /** No modo individual a reserva precisa de um profissional; no coletivo, não. */
  individual: boolean;
  onChange: (ids: string[]) => void;
}) {
  const t = useT();
  const rd = useMarcaDaAgenda();
  const lista = React.useRef<HTMLOListElement>(null);
  const [arrastando, setArrastando] = React.useState<string | null>(null);
  const comOrdem = escolhidos.length > 1;
  const outros = pessoas.filter((p) => p.recebeAtendimento !== false && !escolhidos.includes(p.id));
  // Quem saiu da equipe continua na lista gravada: aparece para poder ser tirado.
  const nomeDe = (id: string) => pessoas.find((p) => p.id === id)?.nome ?? t("Pessoa fora da equipe");

  /** Move e devolve o foco ao botão: na troca de lugar o navegador o perde. */
  function mover(id: string, passo: -1 | 1) {
    const de = escolhidos.indexOf(id);
    onChange(moverNaOrdem(escolhidos, de, de + passo));
    requestAnimationFrame(() => {
      const botoes = lista.current?.querySelectorAll<HTMLButtonElement>(`[data-pessoa="${id}"] button[data-passo]`);
      const mesmo = [...(botoes ?? [])].find((b) => b.dataset.passo === String(passo));
      (mesmo?.disabled ? [...(botoes ?? [])].find((b) => !b.disabled) : mesmo)?.focus();
    });
  }

  return (
    <fieldset
      className="min-w-0 space-y-3"
      data-rd-agenda={rd("servico-profissionais")}
      data-config-field="professionals"
      tabIndex={-1}
    >
      <legend className="font-medium">{t("Quem atende, na ordem de preferência")}</legend>
      <p className="text-xs text-text-muted">
        {comOrdem
          ? t("Quando mais de um estiver livre no horário, a reserva vai para o primeiro da lista. Jornada, bloqueios e compromissos continuam valendo.")
          : t("Quando escolhidos, a reserva também respeita a jornada e os conflitos do profissional.")}
      </p>
      {escolhidos.length === 0 ? (
        <p className="text-sm text-text-muted">
          {individual
            ? t("Ninguém escolhido. Inclua quem atende para abrir as reservas deste serviço.")
            : t("Ninguém escolhido: a reserva não fica ligada a um profissional.")}
        </p>
      ) : (
        <ol ref={lista} className="divide-y divide-border rounded-md border border-border">
          {escolhidos.map((id, i) => {
            const nome = nomeDe(id);
            return (
              <li
                key={id}
                data-pessoa={id}
                data-rd-agenda={rd("servico-profissional")}
                className={`flex min-h-12 items-center gap-2 px-2 ${arrastando === id ? "opacity-50" : ""}`}
                onDragOver={(e) => {
                  if (arrastando) e.preventDefault();
                }}
                onDrop={(e) => {
                  if (!arrastando) return;
                  e.preventDefault();
                  onChange(moverNaOrdem(escolhidos, escolhidos.indexOf(arrastando), i));
                  setArrastando(null);
                }}
              >
                {comOrdem && (
                  <>
                    {/* Só no computador; teclado e celular usam os botões. */}
                    <span
                      aria-hidden
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", nome);
                        e.dataTransfer.effectAllowed = "move";
                        setArrastando(id);
                      }}
                      onDragEnd={() => setArrastando(null)}
                      className="hidden cursor-grab text-text-muted sm:inline-flex"
                    >
                      <DragHandle size={16} aria-hidden />
                    </span>
                    <span
                      data-rd-agenda={rd("servico-ordem")}
                      className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-elevated text-xs tabular-nums"
                    >
                      {i + 1}
                    </span>
                  </>
                )}
                <span className="min-w-0 flex-1 truncate text-sm" title={nome}>
                  {nome}
                </span>
                {comOrdem && (
                  <>
                    <Button type="button" variant="ghost" size="icon" className={BOTAO} data-passo="-1" disabled={i === 0} aria-label={`${t("Subir")} ${nome}`} title={t("Subir")} onClick={() => mover(id, -1)}>
                      <CaretUp aria-hidden />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" className={BOTAO} data-passo="1" disabled={i === escolhidos.length - 1} aria-label={`${t("Descer")} ${nome}`} title={t("Descer")} onClick={() => mover(id, 1)}>
                      <CaretDown aria-hidden />
                    </Button>
                  </>
                )}
                <Button type="button" variant="ghost" size="icon" className={BOTAO} aria-label={`${t("Tirar")} ${nome}`} title={t("Tirar")} onClick={() => onChange(escolhidos.filter((x) => x !== id))}>
                  <X aria-hidden />
                </Button>
              </li>
            );
          })}
        </ol>
      )}
      {outros.length > 0 && (
        <div className="space-y-1">
          <p className="text-sm font-medium">{t("Outros profissionais")}</p>
          <ul>
            {outros.map((p) => (
              <li key={p.id} className="flex min-h-11 items-center gap-2 px-2 sm:min-h-10">
                <span className="min-w-0 flex-1 truncate text-sm" title={p.nome}>
                  {p.nome}
                </span>
                <Button type="button" variant="ghost" className="min-h-11 shrink-0 sm:min-h-8" aria-label={`${t("Incluir")} ${p.nome}`} onClick={() => onChange([...escolhidos, p.id])}>
                  <Plus aria-hidden />
                  {t("Incluir")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </fieldset>
  );
}
