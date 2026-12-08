"use client";
/**
 * A imagem da campanha: uma caixa com quatro estados (vazio, carregando, erro,
 * prévia), todos em estado React — o erro é um CÓDIGO (tipo | tamanho | rede) e
 * a caixa escolhe o texto.
 *
 * O arquivo sobe pela rota da campanha assim que é escolhido, mas a campanha só
 * GUARDA a imagem no PATCH ao salvar: quem usa este componente recebe os dados
 * por `onChange` e os manda junto com o resto.
 *
 * Sem `campanhaId` (a criação: a campanha ainda não existe e a rota de upload
 * precisa do id) o arquivo NÃO sobe: fica na memória, entregue por
 * `onArquivoLocal`, com a miniatura local, e quem cria o envia depois do POST.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDaCampanha } from "@/lib/redesign/campanha";
import { ImageSquare, Trash, UploadSimple, Warning } from "@/lib/ui/icons";

export interface ImagemDaCampanhaValor {
  storage_path: string;
  mime: string;
  filename: string;
  size_bytes: number;
}

interface Props {
  /** `null` = a campanha ainda não existe: o arquivo fica na memória (`onArquivoLocal`). */
  campanhaId: string | null;
  valor: ImagemDaCampanhaValor | null;
  editavel: boolean;
  onChange: (valor: ImagemDaCampanhaValor | null) => void;
  /** A URL da miniatura (blob local ou assinada), para a prévia da mensagem ao lado. */
  onMiniatura?: (url: string | null) => void;
  /** Ajuda extra, abaixo da regra de tipo e tamanho. */
  ajudaExtra?: string;
  /** Sem `campanhaId`: o arquivo escolhido, ainda não enviado. */
  arquivoLocal?: File | null;
  onArquivoLocal?: (arquivo: File | null) => void;
  /** Travada (passo fechado ou gravando): nem o arrastar-e-soltar escolhe arquivo. */
  disabled?: boolean;
}

type CodigoDeErro = "tipo" | "tamanho" | "rede";

const TETO_BYTES = 5 * 1024 * 1024;
const TIPOS = ["image/jpeg", "image/png"];


function tamanhoLegivel(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function textoDoErro(codigo: CodigoDeErro, t: (texto: string) => string): string {
  if (codigo === "tipo") return t("Use JPG ou PNG.");
  if (codigo === "tamanho") return t("A imagem passou de 5 MB.");
  return t("Não foi possível enviar a imagem. Tente de novo.");
}

export function ImagemDaCampanha({
  campanhaId,
  valor,
  editavel,
  onChange,
  onMiniatura,
  ajudaExtra,
  arquivoLocal = null,
  onArquivoLocal,
  disabled = false,
}: Props) {
  const t = useT();
  const rd = useMarcaDaCampanha();
  const entrada = useRef<HTMLInputElement>(null);
  const aborto = useRef<AbortController | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<CodigoDeErro | null>(null);
  const [soltando, setSoltando] = useState(false);
  // Miniatura local do que acabou de ser escolhido; a salva vem por URL assinada.
  const [local, setLocal] = useState<string | null>(null);
  const [assinada, setAssinada] = useState<{ caminho: string; url: string } | null>(null);

  const trocarLocal = useCallback((url: string | null) => {
    setLocal((antiga) => {
      if (antiga) URL.revokeObjectURL(antiga);
      return url;
    });
  }, []);

  useEffect(() => () => aborto.current?.abort(), []);

  // Sem campanha, a miniatura é sempre a do arquivo na memória (também depois de remontar).
  // Cria e revoga no MESMO efeito: o blob vive enquanto o arquivo é o mesmo.
  const [urlDoArquivo, setUrlDoArquivo] = useState<string | null>(null);
  useEffect(() => {
    const url = !campanhaId && arquivoLocal ? URL.createObjectURL(arquivoLocal) : null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sincroniza com o blob (recurso do navegador), criado aqui
    setUrlDoArquivo(url);
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [campanhaId, arquivoLocal]);

  // O que a caixa mostra: a imagem no Storage ou, sem campanha, o arquivo na memória.
  const mostrado: ImagemDaCampanhaValor | null =
    valor ??
    (!campanhaId && arquivoLocal
      ? { storage_path: "", mime: arquivoLocal.type, filename: arquivoLocal.name, size_bytes: arquivoLocal.size }
      : null);

  const caminho = valor?.storage_path ?? null;
  useEffect(() => {
    if (!caminho || !campanhaId) return;
    let vivo = true;
    void (async () => {
      try {
        const res = await fetch(
          `/api/v1/campaigns/${campanhaId}/media?path=${encodeURIComponent(caminho)}`,
        );
        if (!res.ok) return;
        const corpo = (await res.json()) as { data?: { url?: string } };
        if (vivo && corpo.data?.url) setAssinada({ caminho, url: corpo.data.url });
      } catch {
        // Sem miniatura a prévia mostra o nome do arquivo: não é motivo de alarme.
      }
    })();
    return () => {
      vivo = false;
    };
  }, [campanhaId, caminho]);

  async function enviar(arquivo: File) {
    if (disabled) return;
    setErro(null);
    if (!TIPOS.includes(arquivo.type)) return setErro("tipo");
    if (arquivo.size > TETO_BYTES) return setErro("tamanho");
    if (!campanhaId) {
      onArquivoLocal?.(arquivo);
      return;
    }

    const controle = new AbortController();
    aborto.current = controle;
    setEnviando(true);
    try {
      const corpo = new FormData();
      corpo.set("file", arquivo);
      const res = await fetch(`/api/v1/campaigns/${campanhaId}/media`, {
        method: "POST",
        body: corpo,
        signal: controle.signal,
      });
      const json = (await res.json().catch(() => null)) as {
        data?: ImagemDaCampanhaValor;
        error?: { details?: { motivo?: string } };
      } | null;
      if (!res.ok || !json?.data) {
        const motivo = json?.error?.details?.motivo;
        setErro(motivo === "tipo" ? "tipo" : motivo === "tamanho" ? "tamanho" : "rede");
        return;
      }
      trocarLocal(URL.createObjectURL(arquivo));
      onChange(json.data);
    } catch {
      if (!controle.signal.aborted) setErro("rede");
    } finally {
      setEnviando(false);
      aborto.current = null;
    }
  }

  function aoEscolher(e: React.ChangeEvent<HTMLInputElement>) {
    const arquivo = e.target.files?.[0];
    e.target.value = "";
    if (arquivo) void enviar(arquivo);
  }

  const escolher = () => entrada.current?.click();
  const miniatura = urlDoArquivo ?? local ?? (assinada && assinada.caminho === caminho ? assinada.url : null);
  const temImagem = mostrado !== null;
  useEffect(() => {
    onMiniatura?.(temImagem ? miniatura : null);
  }, [miniatura, temImagem, onMiniatura]);

  const entradaOculta = (
    <input
      ref={entrada}
      type="file"
      accept="image/jpeg,image/png"
      className="sr-only"
      tabIndex={-1}
      aria-label={t("Escolher imagem")}
      onChange={aoEscolher}
    />
  );

  let caixa: React.ReactNode;
  if (enviando) {
    caixa = (
      <div
        data-rd-campanha={rd("imagem-carregando")}
        className="flex min-h-[104px] flex-col items-center justify-center gap-2 rounded-xl border-[1.5px] border-dashed border-border p-3 sm:min-h-[120px]"
      >
        <p className="text-sm text-muted-foreground">{t("Enviando imagem…")}</p>
        <div className="h-1 w-full max-w-xs overflow-hidden rounded-full bg-surface-elevated" aria-hidden>
          <div className="h-full w-1/3 animate-pulse rounded-full bg-accent-500" />
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={() => aborto.current?.abort()}>
          {t("Cancelar")}
        </Button>
      </div>
    );
  } else if (mostrado) {
    caixa = (
      <div className="space-y-2 rounded-xl border border-border p-3" data-rd-campanha={rd("imagem-previa")}>
        <div
          className="flex items-center justify-center rounded-md bg-surface-elevated"
          data-rd-campanha={rd("imagem-miniatura")}
        >
          {miniatura ? (
            // eslint-disable-next-line @next/next/no-img-element -- URL assinada/blob: o otimizador do Next não serve
            <img src={miniatura} alt={mostrado.filename} className="max-h-40 object-contain" />
          ) : (
            <ImageSquare size={40} aria-hidden className="my-6 text-muted-foreground" />
          )}
        </div>
        <p className="text-sm">
          <span className="break-all">{mostrado.filename}</span>{" "}
          <span className="text-muted-foreground">{tamanhoLegivel(mostrado.size_bytes)}</span>
        </p>
        {editavel && (
          <div className="flex gap-2" data-rd-campanha={rd("imagem-acoes")}>
            <Button type="button" variant="ghost" size="sm" className="min-h-11 flex-1 sm:min-h-0 sm:flex-none" onClick={escolher}>
              <UploadSimple size={16} aria-hidden />
              {t("Trocar")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 flex-1 sm:min-h-0 sm:flex-none"
              aria-label={t("Remover imagem")}
              onClick={() => {
                trocarLocal(null);
                setErro(null);
                if (campanhaId) onChange(null);
                else onArquivoLocal?.(null);
              }}
            >
              <Trash size={16} aria-hidden />
              {t("Remover")}
            </Button>
          </div>
        )}
      </div>
    );
  } else if (!editavel) {
    caixa = null;
  } else {
    caixa = (
      <div
        data-rd-campanha={rd(erro ? "imagem-erro" : "imagem-vazia")}
        onDragOver={(e) => {
          if (disabled) return;
          e.preventDefault();
          setSoltando(true);
        }}
        onDragLeave={() => setSoltando(false)}
        onDrop={(e) => {
          e.preventDefault();
          setSoltando(false);
          if (disabled) return;
          const arquivo = e.dataTransfer.files?.[0];
          if (arquivo) void enviar(arquivo);
        }}
        className={`flex min-h-[104px] flex-col items-center justify-center gap-2 rounded-xl border-[1.5px] border-dashed p-3 text-center sm:min-h-[120px] ${
          erro ? "border-error" : soltando ? "border-accent-500 bg-accent-500/5" : "border-border"
        }`}
      >
        {erro ? (
          <p role="alert" className="flex items-center gap-1 text-sm text-error-fg">
            <Warning size={16} aria-hidden />
            {textoDoErro(erro, t)}
          </p>
        ) : (
          <>
            <ImageSquare size={24} aria-hidden className="text-muted-foreground" />
            <p className="text-sm text-muted-foreground">{t("Arraste uma imagem ou escolha um arquivo")}</p>
          </>
        )}
        <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-0" onClick={escolher}>
          {erro ? t("Escolher outra") : t("Escolher imagem")}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2" aria-live="polite" data-rd-campanha={rd("imagem")} data-estado={enviando ? "carregando" : mostrado ? "previa" : erro ? "erro" : "vazio"}>
      <p className="text-sm font-medium">{editavel ? t("Imagem (opcional)") : t("Imagem")}</p>
      {editavel && <p className="text-sm text-muted-foreground">{t("JPG ou PNG, até 5 MB.")}</p>}
      {editavel && ajudaExtra && <p className="text-sm text-muted-foreground">{ajudaExtra}</p>}
      {entradaOculta}
      {caixa}
      {/* Erro com a prévia na tela (a troca falhou): o texto fica ao lado da miniatura anterior. */}
      {erro && mostrado && !enviando && (
        <p role="alert" className="flex items-center gap-1 text-sm text-error-fg">
          <Warning size={16} aria-hidden />
          {textoDoErro(erro, t)}
        </p>
      )}
    </div>
  );
}
