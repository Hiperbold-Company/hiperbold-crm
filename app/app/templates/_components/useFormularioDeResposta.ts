"use client";

import { useT } from "@/hooks/i18n/useT";
import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import type { MessageTemplate } from "@/hooks/inbox/useMessageTemplates";
import { lerRespostaRapida } from "@/lib/inbox/resposta-rapida";
import { useUploadTemplateMedia } from "@/hooks/templates/useUploadTemplateMedia";
import {
  MAXIMO_DE_MIDIAS,
  TAMANHO_MAXIMO_DA_MIDIA,
  TAMANHO_MAXIMO_DO_AUDIO,
  TAMANHO_MAXIMO_DO_VIDEO,
  ehMidiaDeAudio,
  ehMidiaDeVideo,
  midiaDeAudioDe,
  type MidiaDeTemplate,
} from "@/lib/templates/midias";

const TEMPLATES_KEY = ["message-templates"];

/** O valor do seletor para "sem grupo" — o Radix não aceita item de valor vazio. */
export const SEM_GRUPO = "__sem_grupo__";

interface CreateInput {
  title: string;
  body: string;
  shortcut?: string;
  shared?: boolean;
  /** "Mostrar na barra do Inbox" (#3282) — ausente é ligado. */
  mostrar_na_barra?: boolean;
  /** O grupo (#3245) — `null` é sem grupo, a lista plana. */
  grupo_id?: string | null;
}

interface UpdateInput {
  id: string;
  title: string;
  body: string;
  shortcut: string | null;
  midias?: MidiaDeTemplate[];
  midias_esperadas: MidiaDeTemplate[];
  /** "Mostrar na barra do Inbox" (#3282). */
  mostrar_na_barra?: boolean;
  /** O grupo (#3245): `null` desvincula. */
  grupo_id?: string | null;
}

/** O atalho como o redesign o mostra: com a barra do `/`, sem duplicá-la. */
function comBarra(atalho: string | null | undefined): string {
  const limpo = (atalho ?? "").trim().replace(/^\/+/, "");
  return limpo ? `/${limpo}` : "";
}

export interface OpcoesDoFormulario {
  /** O formulário está à vista (o diálogo aberto; o editor do redesign, sempre). */
  ativo: boolean;
  canShare: boolean;
  template?: MessageTemplate | null;
  /** O que, ao mudar, reinicia os campos a partir de `template`. */
  reiniciarPor: unknown;
  /**
   * Fim de um salvar. Na CRIAÇÃO recebe a linha criada (com as mídias que
   * subiram), inclusive quando um upload falhou: a linha já existe, e quem
   * chamou tem de sair do modo "nova" para o próximo clique não criar outra.
   */
  aoConcluir: (criado?: MessageTemplate) => void;
  /**
   * O redesign mostra o atalho com a barra (`/oi`) e a tira ao gravar — o
   * banco guarda sem barra, como sempre. Desligado, o campo é o de antes.
   */
  atalhoComBarra?: boolean;
}

/**
 * O ESTADO E O SALVAR DA RESPOSTA RÁPIDA, compartilhados pelo diálogo de
 * sempre (`TemplateFormDialog`) e pelo editor inline do redesign (onda 7).
 * O código é o do diálogo, movido sem mudar a ordem das escritas (ver o
 * comentário de `TemplateFormDialog`).
 */
export function useFormularioDeResposta({
  ativo,
  canShare,
  template,
  reiniciarPor,
  aoConcluir,
  atalhoComBarra = false,
}: OpcoesDoFormulario) {
  const t = useT();
  const isEdit = !!template;
  const [title, setTitle] = React.useState("");
  const [body, setBody] = React.useState("");
  const [shortcut, setShortcut] = React.useState("");
  const [shared, setShared] = React.useState(false);
  /** O atalho que vai ao banco: sem a barra quando o campo a mostra. */
  const atalhoParaGravar = () =>
    atalhoComBarra ? shortcut.trim().replace(/^\/+/, "").trim() : shortcut.trim();
  /**
   * "Mostrar na barra do Inbox" (#3282). Nasce LIGADO — o default da coluna e o
   * comportamento de quem já usava o produto.
   */
  const [mostrarNaBarra, setMostrarNaBarra] = React.useState(true);
  /** O grupo escolhido (#3245). `SEM_GRUPO` = lista plana, o estado de sempre. */
  const [grupoId, setGrupoId] = React.useState<string>(SEM_GRUPO);
  // O arquivo de áudio escolhido NESTA edição; quando null, o recurso continua
  // com o áudio que já tem em `midias` (`audioAtual`).
  const [arquivo, setArquivo] = React.useState<File | null>(null);
  const [removerAudio, setRemoverAudio] = React.useState(false);
  /**
   * A LISTA persistida da resposta rápida e as mudanças ainda pendentes:
   * motivo:
   *
   *  `midiasGravadas` o snapshot completo, atualizado pela resposta de CADA
   *              escrita. Áudio/preview e o próximo CAS leem essa mesma lista.
   *  `removidas` o que o operador tirou NESTA edição: nada sai do bucket antes
   *              do Salvar — cancelar tem de devolver o template inteiro.
   *  `novas`     os arquivos escolhidos, que só sobem no Salvar (a rota gera o
   *              caminho e devolve a lista gravada).
   */
  const [midiasGravadas, setMidiasGravadas] = React.useState<MidiaDeTemplate[]>([]);
  const [removidas, setRemovidas] = React.useState<string[]>([]);
  const [novas, setNovas] = React.useState<File[]>([]);

  const qc = useQueryClient();
  const create = useMutation({
    mutationFn: async (input: CreateInput) =>
      apiClient.post<{ data: MessageTemplate }>("/api/v1/message-templates", input),
    onError: showApiError,
    onSuccess: () => qc.invalidateQueries({ queryKey: TEMPLATES_KEY }),
  });
  const update = useMutation({
    mutationFn: async ({ id, ...input }: UpdateInput) =>
      apiClient.patch<{ data: MessageTemplate & { midias: MidiaDeTemplate[] } }>(`/api/v1/message-templates/${id}`, input),
    onError: showApiError,
    onSuccess: () => qc.invalidateQueries({ queryKey: TEMPLATES_KEY }),
  });
  const upload = useUploadTemplateMedia();
  /**
   * O salvar INTEIRO, da primeira escrita ao último upload. Somar o `isPending`
   * de cada mutação deixava vãos entre uma e outra: o formulário destravava no
   * meio, e o que se digitava ali não era gravado.
   */
  const [pending, setPending] = React.useState(false);
  const salvandoRef = React.useRef(false);

  /** A LISTA da linha, na ordem gravada — a posição é a URL da prévia. */
  const listaDa = midiasGravadas;
  const gravadas = midiasGravadas.filter((m) => !ehMidiaDeAudio(m));
  /** A entrada de áudio do recurso editado, se houver (#2833). */
  const audioAtual = midiaDeAudioDe(listaDa);

  const urlsNovas = React.useMemo(() => novas.map((file) => URL.createObjectURL(file)), [novas]);
  React.useEffect(
    () => () => {
      for (const url of urlsNovas) URL.revokeObjectURL(url);
    },
    [urlsNovas],
  );

  // O template lido NA HORA do reinício, sem entrar nas dependências: quem
  // decide quando reiniciar é `reiniciarPor` (o diálogo passa o objeto, como
  // sempre; o editor do redesign passa o id, para um refetch não apagar o que
  // o operador está digitando). O efeito que copia vem antes do que reinicia.
  const templateRef = React.useRef(template);
  React.useEffect(() => {
    templateRef.current = template;
  });
  React.useEffect(() => {
    if (!ativo) return;
    const alvo = templateRef.current;
    setTitle(alvo?.title ?? "");
    setBody(alvo?.body ?? "");
    setShortcut(atalhoComBarra ? comBarra(alvo?.shortcut) : (alvo?.shortcut ?? ""));
    setShared(alvo ? alvo.owner_user_id === null : false);
    // Ausente = ligado: linha anterior à coluna (e template recém-criado) aparece.
    setMostrarNaBarra(alvo ? alvo.mostrar_na_barra !== false : true);
    setGrupoId(alvo?.grupo_id ?? SEM_GRUPO);
    setArquivo(null);
    setRemoverAudio(false);
    setMidiasGravadas((alvo?.midias ?? []) as MidiaDeTemplate[]);
    setRemovidas([]);
    setNovas([]);
  }, [ativo, reiniciarPor, atalhoComBarra]);

  const mantidas = gravadas.filter((m) => !removidas.includes(m.storage_path));
  /** Oficial #5764 — quantos VÍDEOS a resposta leva (File ainda sem linha + gravados pelo caminho). */
  const videosFinais = mantidas.filter(ehMidiaDeVideo).length + novas.filter((file) => file.type === "video/mp4").length;
  const outrosAudios = midiasGravadas.filter((m) => ehMidiaDeAudio(m) && m.storage_path !== audioAtual?.storage_path);
  const audiosFinais = outrosAudios.length + (arquivo || (audioAtual && !removerAudio) ? 1 : 0);
  /**
   * O TETO DE 5 MÍDIAS (#2526) conta TUDO o que a resposta leva. Desde a #3009 o
   * áudio é uma mídia como as imagens, não um modo à parte: 5 imagens + 1 áudio
   * estouraria o CHECK do banco, e a tela tem de dizer isso ANTES do upload.
   * Áudio escolhido para TROCAR o atual ocupa uma vaga, não duas.
   */
  const total = mantidas.length + novas.length + audiosFinais;
  const estourou = total > MAXIMO_DE_MIDIAS;

  /**
   * O preview da mídia JÁ gravada sai da própria rota de leitura. O índice é a
   * POSIÇÃO na linha — inclusive quando há uma entrada de áudio antes das
   * imagens: `gravadas` filtra o áudio, mas a rota serve por posição na lista
   * do banco.
   */
  function urlDaGravada(midia: MidiaDeTemplate): string {
    const indice = listaDa.findIndex((m) => m.storage_path === midia.storage_path);
    return `/api/v1/message-templates/${template?.id}/midias/${indice}`;
  }

  function escolherArquivos(lista: FileList | readonly File[] | null) {
    if (!lista) return;
    const aceitas: File[] = [];
    for (const file of Array.from(lista)) {
      // A MESMA régua da rota (que confere pela ASSINATURA dos bytes): aqui é
      // só o aviso honesto antes do upload, não a autorização.
      // O vídeo é MP4 (oficial #5764) e tem teto próprio — o de imagem não serve para ele.
      const ehVideo = file.type === "video/mp4";
      const ehImagem = /^image\/(jpeg|png)$/.test(file.type);
      if (!ehVideo && !ehImagem) {
        toast.error(t("A mídia precisa ser uma imagem JPG/PNG ou um vídeo MP4."));
        continue;
      }
      if (ehVideo && file.size > TAMANHO_MAXIMO_DO_VIDEO) {
        toast.error(t("O vídeo precisa ter até 16 MB."));
        continue;
      }
      if (ehImagem && file.size > TAMANHO_MAXIMO_DA_MIDIA) {
        toast.error(t("A imagem precisa ter até 5 MB."));
        continue;
      }
      aceitas.push(file);
    }
    if (aceitas.length) setNovas((atual) => [...atual, ...aceitas]);
  }

  function escolherAudio(lista: FileList | readonly File[] | null) {
    const file = lista?.[0] ?? null;
    if (!file) {
      setArquivo(null);
      return;
    }
    // Aviso antes do upload; quem decide é a rota, pelos bytes. O teto é o do
    // ÁUDIO (16 MB), não o da imagem.
    if (!/^audio\//.test(file.type)) {
      toast.error(t("O arquivo precisa ser de áudio."));
      return;
    }
    // M4A (o padrão do gravador do iPhone e do Mac) e WebM a rota recusa com
    // 415. Recusar AQUI, antes de o template existir, é o que impede a criação
    // de deixar uma resposta rápida sem o conteúdo que o operador escolheu.
    if (/^audio\/(mp4|x-m4a|m4a|webm)$/.test(file.type)) {
      toast.error(t("O áudio precisa ser OGG, MP3, AAC, AMR ou WAV."));
      return;
    }
    if (file.size > TAMANHO_MAXIMO_DO_AUDIO) {
      toast.error(t("O áudio precisa ter até 16 MB."));
      return;
    }
    setArquivo(file);
  }

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (salvandoRef.current || estourou) return;
    /**
     * A RÉGUA, ANTES DE QUALQUER ESCRITA (#3009). As três seções são opcionais,
     * então o formulário pode chegar aqui sem conteúdo nenhum — e salvar isso
     * criaria o botão que não prepara nada na barra do Inbox. A contagem sai dos
     * CAMPOS (no cadastro o template ainda não existe; um arquivo escolhido
     * ainda é `File`) e a pergunta é a mesma que a barra e o envio fazem.
     */
    const leitura = lerRespostaRapida({
      texto: body,
      imagens: mantidas.length + novas.length - videosFinais,
      videos: videosFinais,
      audios: audiosFinais,
    });
    if (!leitura.ok) {
      toast.error(t(leitura.motivo));
      return;
    }

    salvandoRef.current = true;
    setPending(true);
    try {
      if (isEdit) {
        let persistidas = midiasGravadas;
        const receberLista = (lista: MidiaDeTemplate[]) => {
          persistidas = lista;
          setMidiasGravadas(lista);
        };
        let audioPendente = arquivo;
        // A troca é uma única escrita da lista pela rota de upload, mesmo no
        // teto5. Recusa anterior à escrita conserva a versão anterior; perda
        // da confirmação exige recarregar, sem apagar objetos por hipótese.
        if (audioPendente && audioAtual) {
          receberLista(await upload.mutateAsync({
            templateId: template.id,
            file: audioPendente,
            midiasEsperadas: persistidas,
            substituirAudio: audioAtual.storage_path,
          }));
          setArquivo(null);
          setRemoverAudio(false);
          audioPendente = null;
        }

        const listaFinal = persistidas.filter((m) =>
          !removidas.includes(m.storage_path) &&
          !(removerAudio && !arquivo && m.storage_path === audioAtual?.storage_path),
        );
        const resposta = await update.mutateAsync({
          id: template.id,
          title,
          body,
          shortcut: atalhoParaGravar() || null,
          mostrar_na_barra: mostrarNaBarra,
          grupo_id: grupoId === SEM_GRUPO ? null : grupoId,
          midias_esperadas: persistidas,
          ...(listaFinal.length !== persistidas.length ? { midias: listaFinal } : {}),
        });
        receberLista(resposta.data.midias);
        setRemovidas([]);
        setRemoverAudio(false);

        // Sem áudio anterior, o PATCH pode abrir a vaga de uma imagem removida.
        if (audioPendente) {
          receberLista(await upload.mutateAsync({
            templateId: template.id, file: audioPendente, midiasEsperadas: persistidas,
          }));
          setArquivo(null);
        }

        // Cada upload usa a resposta do anterior, inclusive no retry parcial.
        for (const file of novas) {
          receberLista(await upload.mutateAsync({
            templateId: template.id, file, midiasEsperadas: persistidas,
          }));
          setNovas((atual) => atual.filter((f) => f !== file));
        }
        toast.success(t("Resposta rápida atualizada."));
      } else {
        const criado = await create.mutateAsync({
          title,
          body,
          shortcut: atalhoParaGravar() || undefined,
          shared: canShare ? shared : false,
          mostrar_na_barra: mostrarNaBarra,
          grupo_id: grupoId === SEM_GRUPO ? null : grupoId,
        });
        // A partir daqui o template JÁ existe: deixar o diálogo aberto faria o
        // próximo clique criar um segundo. O `finally` fecha mesmo quando o
        // upload falha — a mídia que não subiu entra pela edição, que é onde
        // ela aparece de qualquer forma.
        const subir = [...novas, ...(arquivo ? [arquivo] : [])];
        let persistidas = criado.data.midias ?? [];
        try {
          for (const file of subir) {
            persistidas = await upload.mutateAsync({
              templateId: criado.data.id, file, midiasEsperadas: persistidas,
            });
          }
        } catch (erro) {
          toast.error(t("A resposta já foi criada. Confira a lista antes de tentar novamente."));
          throw erro;
        } finally {
          // Ausência de confirmação não prova ausência de conteúdo. Inclusive
          // um 409 pode ter preservado a mídia de outro escritor. Sem rollback
          // atômico comprovado, conservar é preferível a apagar essa referência.
          qc.invalidateQueries({ queryKey: TEMPLATES_KEY });
          aoConcluir({ ...criado.data, midias: persistidas });
        }
        toast.success(t("Resposta rápida criada."));
        return;
      }
      aoConcluir();
    } catch {
      /* erro já mostrado pelo showApiError */
    } finally {
      salvandoRef.current = false;
      setPending(false);
    }
  };

  return {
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
  };
}
