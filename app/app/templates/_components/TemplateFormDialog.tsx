"use client";

import { useT } from "@/hooks/i18n/useT";
import * as React from "react";
import { X } from "@/lib/ui/icons";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { GrupoDeRespostas, MessageTemplate } from "@/hooks/inbox/useMessageTemplates";
import { SEM_GRUPO, useFormularioDeResposta } from "./useFormularioDeResposta";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canShare: boolean;
  template?: MessageTemplate | null;
  /**
   * Os grupos da organização (#3245). Vazio = o recurso não existe para esta
   * empresa, e o campo de grupo NEM APARECE — o "opcional" chega até o
   * formulário: quem nunca criou grupo vê o formulário de sempre.
   */
  grupos?: GrupoDeRespostas[];
}

/**
 * O FORMULÁRIO DA RESPOSTA RÁPIDA (#3009 sobre a tela da #2526/#2833) — texto,
 * imagem e áudio, cada um OPCIONAL e combinável.
 *
 * ─── O que mudou, e por quê ─────────────────────────────────────────────────
 *
 * Havia um seletor de TIPO ("Texto" ou "Áudio") que era um modo do formulário:
 * no modo texto a mensagem era `required` e não havia campo de áudio; no modo
 * áudio não havia texto nem imagem. O preço disso, medido contra o que a #3009
 * pede: só imagem não existia (o texto era obrigatório) e NENHUMA combinação
 * com áudio existia — texto+áudio, imagem+áudio e texto+imagem+áudio.
 *
 * Agora são três seções independentes, na mesma tela, e o que o operador
 * preencher é o que a resposta leva. O dado não mudou de forma: `body` é o
 * texto e `midias` é a lista de arquivos (imagem OU áudio), como desde a #2526 —
 * o que mudou é que o formulário deixou de impor UM modo.
 *
 * Quem diz se o conjunto é uma resposta rápida válida é `lerRespostaRapida`
 * (`lib/inbox/resposta-rapida.ts`): a MESMA régua que a barra do Inbox desenha
 * e que o envio consulta. Sem ela, três seções independentes permitiriam salvar
 * uma resposta sem nada — o botão que não prepara nada.
 *
 * ─── A ordem das escritas, que continua importando ──────────────────────────
 *
 *   CRIAR    primeiro o template, depois os arquivos: a rota de upload precisa
 *            do id. Falha de confirmação conserva a linha: um upload pode ter
 *            persistido mesmo sem entregar a resposta ao formulário. O diálogo
 *            fecha para que outro clique não crie uma segunda resposta.
 *   EDITAR   o áudio NOVO substitui o antigo pela mesma rota, inclusive no teto
 *            de cinco, sem apagar o que funcionava antes do sucesso. As
 *            imagens sobem DEPOIS do PATCH que remove (o teto de 5 vale a cada
 *            upload — #2526). "Sai" é medido contra o que o FORM conhece, não
 *            contra a prop `template`: no retry depois de um upload que falhou,
 *            o form já sabe que a imagem removida saiu.
 */
export function TemplateFormDialog({ open, onOpenChange, canShare, template, grupos = [] }: Props) {
  const t = useT();
  const {
    isEdit,
    title,
    setTitle,
    body,
    setBody,
    shortcut,
    setShortcut,
    shared,
    setShared,
    mostrarNaBarra,
    setMostrarNaBarra,
    grupoId,
    setGrupoId,
    arquivo,
    removerAudio,
    setRemoverAudio,
    setRemovidas,
    novas,
    setNovas,
    pending,
    audioAtual,
    urlsNovas,
    mantidas,
    estourou,
    urlDaGravada,
    escolherArquivos,
    escolherAudio,
    onSubmit,
  } = useFormularioDeResposta({
    ativo: open,
    canShare,
    template,
    reiniciarPor: template,
    aoConcluir: () => onOpenChange(false),
  });

  /** Fechar no meio do salvar perderia os uploads que faltam. */
  const mudarAbertura = (aberto: boolean) => {
    if (!aberto && pending) return;
    onOpenChange(aberto);
  };

  return (
    <Dialog open={open} onOpenChange={mudarAbertura}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isEdit ? t("Editar resposta rápida") : t("Nova resposta rápida")}</DialogTitle>
          <DialogDescription>
            {t("Respostas rápidas: o texto cai no campo editável do Inbox; a imagem e o áudio entram na fila de anexos, com prévia, e você revisa antes de enviar.")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} aria-busy={pending || undefined}>
          <fieldset disabled={pending} className="min-w-0 space-y-4 border-0 p-0">
          <div className="space-y-2">
            <Label htmlFor="tpl-title">{t("Título")}</Label>
            <Input
              id="tpl-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("Saudação inicial")}
              minLength={1}
              maxLength={80}
              required
            />
          </div>
          {/*
            TEXTO (#3009) — deixou de ser obrigatório. Era ele que impedia a
            resposta de SÓ IMAGEM, um dos formatos que a issue pede.
          */}
          <div className="space-y-2">
            <Label htmlFor="tpl-body">{t("Mensagem")}</Label>
            <Textarea
              id="tpl-body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={t("Oi {{primeiro_nome}}, tudo bem?")}
              maxLength={4096}
              rows={5}
            />
            <p className="text-xs text-muted-foreground">
              {t("Texto, imagem e áudio são opcionais: preencha o que a resposta leva.")}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("Use")} {"{{primeiro_nome}}"} {t("e")} {"{{nome}}"} {t("para personalizar.")}
            </p>
              <p className="text-xs text-muted-foreground">
                {t('Para não depender do dado, ponha um texto de reserva: {{primeiro_nome|"aluno"}}.')}
              </p>
          </div>
          {/*
            AS IMAGENS (#2526) — o operador carrega as dele, sem depender do
            catálogo de produtos. Prévia e remoção existem porque a aprovação é
            dele: o que entra na conversa tem de ser o que ele viu aqui.
          */}
          <div className="space-y-2">
            <Label htmlFor="tpl-midias">{t("Imagens (opcional)")}</Label>
            <p className="text-xs text-muted-foreground">
              {t("JPG ou PNG, até 5 MB por imagem. A imagem vai junto com o texto.")}
            </p>
            {(mantidas.length > 0 || novas.length > 0) && (
              <ul className="flex flex-wrap gap-2">
                {mantidas.map((midia) => (
                  <li key={midia.storage_path} className="relative">
                    <img
                      src={urlDaGravada(midia)}
                      alt={t("Imagem da resposta rápida")}
                      className="size-16 rounded-md border border-border object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => setRemovidas((atual) => [...atual, midia.storage_path])}
                      aria-label={t("Remover imagem")}
                      className="absolute -right-1.5 -top-1.5 rounded-full border border-border bg-background p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  </li>
                ))}
                {novas.map((file, i) => (
                  <li key={`${file.name}-${i}`} className="relative">
                    <img
                      src={urlsNovas[i]}
                      alt={t("Prévia da imagem")}
                      className="size-16 rounded-md border border-border object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => setNovas((atual) => atual.filter((_, j) => j !== i))}
                      aria-label={t("Remover imagem")}
                      className="absolute -right-1.5 -top-1.5 rounded-full border border-border bg-background p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2">
              <Input
                id="tpl-midias"
                type="file"
                accept="image/jpeg,image/png"
                multiple
                className="sr-only"
                onChange={(e) => {
                  escolherArquivos(e.target.files);
                  // Sem isto, escolher o MESMO arquivo duas vezes seguidas não
                  // disparava `change` — e a segunda escolha some em silêncio.
                  e.target.value = "";
                }}
              />
              <Label
                htmlFor="tpl-midias"
                className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-input px-3 py-1.5 text-sm hover:bg-muted"
              >
                {t("Adicionar imagem")}
              </Label>
              {estourou && (
                <p className="text-xs text-destructive">
                  {t("Cada resposta rápida tem no máximo 5 mídias.")}
                </p>
              )}
            </div>
          </div>
          {/*
            O ÁUDIO (#2833) deixou de ser um MODO e virou uma seção ao lado das
            outras (#3009): era o modo que impedia texto+áudio, imagem+áudio e
            texto+imagem+áudio, e é o mesmo arquivo de antes — uma entrada de
            `midias`, gravada pela MESMA rota das imagens.
          */}
          <div className="space-y-2">
            <Label htmlFor="tpl-audio">{t("Arquivo de áudio")}</Label>
            <Input
              id="tpl-audio"
              type="file"
              accept=".ogg,.opus,.mp3,.aac,.amr,.wav"
              onChange={(e) => escolherAudio(e.target.files)}
            />
            {/* A prévia do áudio ATUAL sai da mesma rota das imagens (por
                posição): é o arquivo que o recurso já tem em `midias`. */}
            {audioAtual && !arquivo && !removerAudio && (
              <audio
                controls
                preload="none"
                src={urlDaGravada(audioAtual)}
                className="h-9 w-full"
                aria-label={t("Áudio da resposta rápida")}
              />
            )}
            {audioAtual && !arquivo && (
              <Button type="button" variant="ghost" size="sm" disabled={pending}
                onClick={() => setRemoverAudio((atual) => !atual)}>
                {removerAudio ? t("Desfazer remoção do áudio") : t("Remover áudio")}
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              {removerAudio && !arquivo
                ? t("O áudio será removido ao salvar.")
                : audioAtual && !arquivo
                  ? t("Áudio carregado nesta edição. Escolha outro arquivo para substituir.")
                  : t("O áudio fica na biblioteca e entra no Inbox na fila de anexos, como o `/`.")}
            </p>
          </div>
          {/* O GRUPO (#3245) — campo só existe quando a organização tem grupo.
              Sem grupo cadastrado, o formulário é o de sempre: o "opcional"
              vale também para o desenho, não só para o dado. */}
          {grupos.length > 0 && (
            <div className="space-y-2">
              <Label htmlFor="tpl-grupo">{t("Grupo (opcional)")}</Label>
              <Select value={grupoId} onValueChange={setGrupoId}>
                <SelectTrigger id="tpl-grupo">
                  <SelectValue placeholder={t("Sem grupo")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={SEM_GRUPO}>{t("Sem grupo")}</SelectItem>
                  {grupos.map((grupo) => (
                    <SelectItem key={grupo.id} value={grupo.id}>
                      {grupo.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t("Organize as respostas por etapa da venda. Sem grupo, ela continua na lista de sempre.")}
              </p>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="tpl-shortcut">{t("Atalho (opcional)")}</Label>
            <Input
              id="tpl-shortcut"
              value={shortcut}
              onChange={(e) => setShortcut(e.target.value)}
              placeholder={t("oi")}
              maxLength={40}
            />
          </div>
          {canShare && (
            <div className="flex items-center gap-2">
              <Switch
                id="tpl-shared"
                checked={shared}
                onCheckedChange={setShared}
                disabled={isEdit}
              />
              <Label htmlFor="tpl-shared">{t("Compartilhar com a equipe")}</Label>
            </div>
          )}
          {/*
            "MOSTRAR NA BARRA DO INBOX" (#3282) — o liga/desliga por resposta
            rápida. Nasce LIGADO (default da coluna e da tela): quem já usava o
            produto continua vendo tudo na barra. Desmarcado, o botão sai da
            barra e a resposta CONTINUA no atalho `/` — a dica abaixo diz isso,
            porque a confusão natural é achar que apagar da barra apaga a resposta.
          */}
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Switch
                id="tpl-na-barra"
                checked={mostrarNaBarra}
                onCheckedChange={setMostrarNaBarra}
              />
              <Label htmlFor="tpl-na-barra">{t("Mostrar na barra do Inbox")}</Label>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("Desmarcado, a resposta sai da barra do Inbox e continua no atalho /.")}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => mudarAbertura(false)}>
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={pending || estourou}>
              {isEdit ? t("Salvar") : t("Criar resposta rápida")}
            </Button>
          </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
