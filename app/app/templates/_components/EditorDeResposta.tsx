"use client";

import { useT } from "@/hooks/i18n/useT";
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Paperclip, X } from "@/lib/ui/icons";
import type { GrupoDeRespostas, MessageTemplate } from "@/hooks/inbox/useMessageTemplates";
import { lerRespostaRapidaGravada } from "@/lib/inbox/resposta-rapida";
import { atalhoVisivel } from "@/lib/redesign/respostas";
import { SEM_GRUPO, useFormularioDeResposta } from "./useFormularioDeResposta";

/** O que "Inserir: Nome do cliente" põe no texto — a variável que o envio troca. */
const VARIAVEL_NOME_DO_CLIENTE = "{{primeiro_nome}}";

interface Props {
  /** `null` = nova resposta. */
  template: MessageTemplate | null;
  /** A régua da RLS (`canModify`): sem ela o painel é só leitura. */
  podeEditar: boolean;
  canShare: boolean;
  grupos: GrupoDeRespostas[];
  nomeDaPasta: string | null;
  /** Nova resposta com uma pasta escolhida na lista já nasce nela. */
  pastaInicial: string | null;
  aoCriar: (criado: MessageTemplate) => void;
  onCancelar: () => void;
  onApagar: (template: MessageTemplate) => void;
}

/**
 * O EDITOR INLINE "Editar resposta" do redesign (onda 7). O estado e o salvar
 * são os do diálogo de sempre (`useFormularioDeResposta`), então a ordem das
 * escritas de mídia, a régua de conteúdo e o teto de cinco mídias são os
 * mesmos. Quem monta passa `key` pelo id escolhido: trocar de resposta
 * reinicia os campos; um refetch da mesma resposta, não.
 */
export function EditorDeResposta({
  template,
  podeEditar,
  canShare,
  grupos,
  nomeDaPasta,
  pastaInicial,
  aoCriar,
  onCancelar,
  onApagar,
}: Props) {
  const t = useT();
  const textoRef = React.useRef<HTMLTextAreaElement>(null);
  const f = useFormularioDeResposta({
    ativo: true,
    canShare,
    template,
    reiniciarPor: template?.id ?? null,
    atalhoComBarra: true,
    aoConcluir: (criado) => {
      if (criado) aoCriar(criado);
    },
  });
  const { setGrupoId } = f;

  React.useEffect(() => {
    if (!template && pastaInicial) setGrupoId(pastaInicial);
  }, [template, pastaInicial, setGrupoId]);

  if (template && !podeEditar) {
    const leitura = lerRespostaRapidaGravada(template);
    const atalho = atalhoVisivel(template.shortcut);
    return (
      <section aria-label={t("Editor")} data-rd-respostas="editor">
        <div data-rd-respostas="editor-topo">
          <h2>{t("Resposta da equipe")}</h2>
        </div>
        <div data-rd-respostas="leitura-aviso">
          {t("Só gerentes e administradores podem editar as respostas compartilhadas.")}
        </div>
        <div data-rd-respostas="item-topo">
          {atalho && <span data-rd-respostas="atalho">{atalho}</span>}
          <span data-rd-respostas="leitura-titulo">{template.title}</span>
          {nomeDaPasta && <span data-rd-respostas="selo-pasta">{nomeDaPasta}</span>}
        </div>
        {leitura.ok && leitura.texto.trim() !== "" && (
          <div data-rd-respostas="leitura-texto">{leitura.texto}</div>
        )}
        {leitura.ok && (leitura.audios > 0 || leitura.imagens > 0) && (
          <div data-rd-respostas="item-meta">
            {leitura.audios > 0 && <span data-rd-respostas="selo-pasta">{t("Áudio")}</span>}
            {leitura.imagens > 0 && (
              <span data-rd-respostas="selo-pasta">
                {t("Imagens")} {leitura.imagens}
              </span>
            )}
          </div>
        )}
      </section>
    );
  }

  const inserir = (token: string) => {
    const el = textoRef.current;
    const atual = f.body;
    const ini = el?.selectionStart ?? atual.length;
    const fim = el?.selectionEnd ?? atual.length;
    f.setBody(atual.slice(0, ini) + token + atual.slice(fim));
    requestAnimationFrame(() => {
      const alvo = textoRef.current;
      if (!alvo) return;
      alvo.focus();
      alvo.setSelectionRange(ini + token.length, ini + token.length);
    });
  };

  const anexar = (lista: FileList | null) => {
    if (!lista) return;
    const arquivos = Array.from(lista);
    const audios = arquivos.filter((file) => /^audio\//.test(file.type));
    const outros = arquivos.filter((file) => !/^audio\//.test(file.type));
    if (outros.length) f.escolherArquivos(outros);
    if (audios.length) f.escolherAudio(audios.slice(0, 1));
  };

  const temImagens = f.mantidas.length > 0 || f.novas.length > 0;
  const urlDaGravada = f.urlDaGravada;

  return (
    <section aria-label={t("Editor")} data-rd-respostas="editor">
      <form onSubmit={f.onSubmit} data-rd-respostas="editor-form" aria-busy={f.pending || undefined}>
        {/* `contents`: trava os campos durante o salvar sem entrar no layout do formulário. */}
        <fieldset disabled={f.pending} className="contents">
        <div data-rd-respostas="editor-topo">
          <h2>{f.isEdit ? t("Editar resposta") : t("Nova resposta")}</h2>
          {template && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="outline" size="sm" data-rd-respostas="apagar">
                  {t("Apagar")}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("Excluir esta resposta rápida?")}</AlertDialogTitle>
                  <AlertDialogDescription>{t("Essa ação não pode ser desfeita.")}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
                  <AlertDialogAction onClick={() => onApagar(template)}>{t("Apagar")}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>

        <div data-rd-respostas="linha-titulo">
          <div data-rd-respostas="campo">
            <Label htmlFor="rd-rr-titulo">{t("Título")}</Label>
            <Input
              id="rd-rr-titulo"
              value={f.title}
              onChange={(e) => f.setTitle(e.target.value)}
              placeholder={t("Saudação inicial")}
              minLength={1}
              maxLength={80}
              required
            />
          </div>
          <div data-rd-respostas="campo">
            <Label htmlFor="rd-rr-atalho">{t("Atalho")}</Label>
            <Input
              id="rd-rr-atalho"
              value={f.shortcut}
              onChange={(e) => f.setShortcut(e.target.value)}
              placeholder={`/${t("oi")}`}
              maxLength={41}
            />
          </div>
        </div>

        <div data-rd-respostas="campo" data-largura="pasta">
          <Label htmlFor="rd-rr-pasta">{t("Pasta")}</Label>
          <Select value={f.grupoId} onValueChange={f.setGrupoId}>
            <SelectTrigger id="rd-rr-pasta">
              <SelectValue placeholder={t("Sem pasta")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={SEM_GRUPO}>{t("Sem pasta")}</SelectItem>
              {grupos.map((grupo) => (
                <SelectItem key={grupo.id} value={grupo.id}>
                  {grupo.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div data-rd-respostas="campo">
          <Label htmlFor="rd-rr-texto">{t("Texto da resposta")}</Label>
          <div data-rd-respostas="inserir">
            <span>{t("Inserir:")}</span>
            <button
              type="button"
              data-rd-respostas="variavel"
              title={t("Troca pelo dado real na hora de enviar")}
              onClick={() => inserir(VARIAVEL_NOME_DO_CLIENTE)}
            >
              {t("Nome do cliente")}
            </button>
          </div>
          <Textarea
            id="rd-rr-texto"
            ref={textoRef}
            value={f.body}
            onChange={(e) => f.setBody(e.target.value)}
            placeholder={t("Oi {{primeiro_nome}}, tudo bem?")}
            maxLength={4096}
            rows={7}
          />
          <span data-rd-respostas="dica">
            {t("{n} caracteres. As variáveis são trocadas pelo dado real na hora de enviar.").replace(
              "{n}",
              String(f.body.length),
            )}
          </span>
        </div>

        <div data-rd-respostas="campo">
          <span data-rd-respostas="rotulo">{t("Anexo (opcional)")}</span>
          {temImagens && (
            <ul data-rd-respostas="miniaturas">
              {f.mantidas.map((midia) => (
                <li key={midia.storage_path}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- prévia da rota autenticada, como no diálogo */}
                  <img src={urlDaGravada(midia)} alt={t("Imagem da resposta rápida")} />
                  <button
                    type="button"
                    onClick={() => f.setRemovidas((atual) => [...atual, midia.storage_path])}
                    aria-label={t("Remover imagem")}
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                </li>
              ))}
              {f.novas.map((file, i) => (
                <li key={`${file.name}-${i}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- prévia local (blob:), como no diálogo */}
                  <img src={f.urlsNovas[i]} alt={t("Prévia da imagem")} />
                  <button
                    type="button"
                    onClick={() => f.setNovas((atual) => atual.filter((_, j) => j !== i))}
                    aria-label={t("Remover imagem")}
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {f.audioAtual && !f.arquivo && !f.removerAudio && (
            <audio
              controls
              preload="none"
              src={urlDaGravada(f.audioAtual)}
              aria-label={t("Áudio da resposta rápida")}
              data-rd-respostas="audio"
            />
          )}
          {(f.arquivo || f.audioAtual) && (
            <div data-rd-respostas="anexo-audio">
              <span>
                {f.arquivo
                  ? f.arquivo.name
                  : f.removerAudio
                    ? t("O áudio será removido ao salvar.")
                    : t("Áudio carregado nesta edição. Escolha outro arquivo para substituir.")}
              </span>
              {f.arquivo ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => f.escolherAudio(null)}>
                  {t("Remover áudio")}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={f.pending}
                  onClick={() => f.setRemoverAudio((atual) => !atual)}
                >
                  {f.removerAudio ? t("Desfazer remoção do áudio") : t("Remover áudio")}
                </Button>
              )}
            </div>
          )}
          <input
            id="rd-rr-anexo"
            type="file"
            accept="image/jpeg,image/png,video/mp4,.ogg,.opus,.mp3,.aac,.amr,.wav"
            multiple
            className="sr-only"
            onChange={(e) => {
              anexar(e.target.files);
              e.target.value = "";
            }}
          />
          <label htmlFor="rd-rr-anexo" data-rd-respostas="anexar">
            <Paperclip size={20} aria-hidden />
            {t("Anexar imagem, vídeo ou áudio")}
          </label>
          <span data-rd-respostas="dica">
            {t("JPG/PNG até 5 MB por imagem ou um vídeo MP4 de até 16 MB. A mídia vai junto com o texto.")}
          </span>
          {f.estourou && (
            <span data-rd-respostas="erro">{t("Cada resposta rápida tem no máximo 5 mídias.")}</span>
          )}
        </div>

        {canShare && (
          <div data-rd-respostas="opcao">
            <div>
              <Label htmlFor="rd-rr-compartilhar">{t("Compartilhar com a equipe")}</Label>
            </div>
            <Switch
              id="rd-rr-compartilhar"
              checked={f.shared}
              onCheckedChange={f.setShared}
              disabled={f.isEdit}
            />
          </div>
        )}
        <div data-rd-respostas="opcao">
          <div>
            <Label htmlFor="rd-rr-na-barra">{t("Mostrar na barra do Inbox")}</Label>
            <span data-rd-respostas="dica">
              {t("Desmarcado, a resposta sai da barra do Inbox e continua no atalho /.")}
            </span>
          </div>
          <Switch id="rd-rr-na-barra" checked={f.mostrarNaBarra} onCheckedChange={f.setMostrarNaBarra} />
        </div>

        <div data-rd-respostas="rodape">
          <Button type="button" variant="outline" onClick={onCancelar}>
            {t("Cancelar")}
          </Button>
          <Button type="submit" disabled={f.pending || f.estourou}>
            {t("Salvar")}
          </Button>
        </div>
        </fieldset>
      </form>
    </section>
  );
}
