"use client";

import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { ApiError } from "@/lib/api/types";
import { iniciaisDoNome } from "@/lib/ui/iniciais";
import { ArrowsClockwise, Trash, UploadSimple } from "@/lib/ui/icons";

/**
 * Foto de perfil do contato, com o caminho de troca pela equipe (oficial #5751,
 * migration 1238). Nome próprio porque `AvatarDoContato` já é o avatar do
 * cabeçalho do Chat no redesign (`components/inbox/redesign/AvatarDoContato.tsx`).
 *
 * A foto vinha só do WhatsApp; quem não tem foto lá (prospecção, formulário,
 * fornecedor) ficava com as iniciais. O selo "Enviada pela equipe" lê a COLUNA
 * (`avatar_source`), nunca a presença de arquivo. Não recorta nem redimensiona;
 * a validação de verdade (tipo pelos bytes, 2 MB) é do servidor.
 *
 * Três peças, porque o redesign as põe em lugares diferentes da ficha (a foto
 * no lugar das iniciais, as ações embaixo) e o visual de sempre as junta:
 * `useFotoDoContato` (estado e chamadas), `ImagemDaFoto` e `AcoesDaFoto`. O
 * componente `FotoDoContatoEditavel` é o visual de sempre.
 */

const TAMANHO_MAXIMO = 2 * 1024 * 1024;

interface OpcoesDaFoto {
  contactId: string;
  /** `contacts.avatar_source`: 'whatsapp' (padrão) | 'manual'. */
  origem: string | null | undefined;
  /**
   * `contacts.avatar_updated_at`, a versão da foto. É o SERVIDOR que a muda;
   * nulo = nunca houve foto ou ela foi removida.
   */
  versao: string | null | undefined;
  /** Chamado depois de enviar/remover, para a ficha recarregar o contato. */
  onMudou?: () => void;
}

export interface EstadoDaFoto {
  /** URL versionada da foto, ou null quando não há o que pedir. */
  src: string | null;
  /** A URL atual já respondeu sem arquivo (404 ou remoção): mostrar iniciais. */
  semArquivo: boolean;
  marcarSemArquivo: () => void;
  manual: boolean;
  ocupado: boolean;
  enviar: (file: File) => Promise<void>;
  remover: () => Promise<void>;
  /** Pede a foto do WhatsApp de novo, sem apagar a atual. */
  atualizarDoWhatsapp: () => Promise<void>;
}

async function erroDaResposta(res: Response): Promise<ApiError> {
  const corpo = (await res.json().catch(() => null)) as {
    error?: { code?: string; message?: string; details?: Record<string, unknown> };
  } | null;
  return new ApiError(
    res.status,
    corpo?.error?.code ?? "internal_error",
    corpo?.error?.details,
    res.headers.get("x-request-id") ?? "",
    corpo?.error?.message,
  );
}

export function useFotoDoContato({ contactId, origem, versao, onMudou }: OpcoesDaFoto): EstadoDaFoto {
  const t = useT();
  const [ocupado, setOcupado] = useState(false);
  // A URL leva a versão do SERVIDOR: a rota responde 307 com cache privado por
  // URL, então toda troca de foto precisa ser uma URL que o browser nunca viu.
  const src = versao ? `/api/v1/contacts/${contactId}/avatar?v=${encodeURIComponent(versao)}` : null;
  // A falha fica presa à URL que falhou: quando a versão muda, tenta de novo.
  const [srcSemArquivo, setSrcSemArquivo] = useState<string | null>(null);

  async function enviar(file: File) {
    if (file.size > TAMANHO_MAXIMO) {
      toast.error(t("A imagem precisa ter até 2 MB."));
      return;
    }
    setOcupado(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`/api/v1/contacts/${contactId}/avatar`, { method: "POST", body: form });
      if (!res.ok) throw await erroDaResposta(res);
      toast.success(t("Imagem do contato atualizada."));
      onMudou?.();
    } catch (err) {
      showApiError(err);
    } finally {
      setOcupado(false);
    }
  }

  async function remover() {
    setOcupado(true);
    try {
      const res = await fetch(`/api/v1/contacts/${contactId}/avatar`, { method: "DELETE" });
      if (!res.ok) throw await erroDaResposta(res);
      // Iniciais já, sem esperar a releitura: a URL atual não tem mais arquivo.
      setSrcSemArquivo(src);
      toast.success(t("Imagem removida. O contato volta a usar a foto do WhatsApp."));
      onMudou?.();
    } catch (err) {
      showApiError(err);
    } finally {
      setOcupado(false);
    }
  }

  async function atualizarDoWhatsapp() {
    setOcupado(true);
    try {
      const res = await fetch(`/api/v1/contacts/${contactId}/avatar`, { method: "DELETE" });
      if (!res.ok) throw await erroDaResposta(res);
      toast.success(t("Atualização pedida. A foto do WhatsApp será buscada em breve."));
      onMudou?.();
    } catch (err) {
      showApiError(err);
    } finally {
      setOcupado(false);
    }
  }

  return {
    src,
    atualizarDoWhatsapp,
    semArquivo: src === null || srcSemArquivo === src,
    marcarSemArquivo: () => setSrcSemArquivo(src),
    manual: origem === "manual",
    ocupado,
    enviar,
    remover,
  };
}

/** A foto, ou as iniciais quando não há arquivo. Sem caixa: quem chama dá o tamanho e a forma. */
export function ImagemDaFoto({ foto, nome }: { foto: EstadoDaFoto; nome: string }): ReactNode {
  const t = useT();
  if (foto.semArquivo || foto.src === null) return iniciaisDoNome(nome) ?? "?";
  return (
    // eslint-disable-next-line @next/next/no-img-element -- imagem pequena vinda de rota autenticada (307 para URL assinada); next/image exigiria otimizador e allowlist
    <img
      src={foto.src}
      alt={t("Foto do contato")}
      className="h-full w-full rounded-full object-cover"
      onError={foto.marcarSemArquivo}
    />
  );
}

/** O selo e os botões. `podeEditar` falso deixa só o selo. */
export function AcoesDaFoto({
  foto,
  podeEditar,
  marca,
  className,
}: {
  foto: EstadoDaFoto;
  podeEditar: boolean;
  /** Marca do redesign (`data-rd-contatos`), quando a ficha está no v2. */
  marca?: string;
  className?: string;
}) {
  const t = useT();
  // O input de arquivo é DESTE componente, e o ref também: devolvido pelo hook
  // dentro de EstadoDaFoto, ele contaminava o objeto inteiro e ler foto.manual
  // no render virava "acesso a ref durante o render" (react-hooks/refs).
  const input = useRef<HTMLInputElement>(null);
  if (!podeEditar && !foto.manual) return null;
  return (
    <div className={className ?? "flex flex-wrap items-center gap-2"} data-rd-contatos={marca}>
      {foto.manual && <Badge variant="secondary">{t("Enviada pela equipe")}</Badge>}
      {podeEditar && (
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={foto.ocupado}
            onClick={() => input.current?.click()}
          >
            <UploadSimple size={14} weight="bold" aria-hidden />
            <span>{foto.manual ? t("Trocar imagem") : t("Enviar imagem")}</span>
          </Button>
          {!foto.manual && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={foto.ocupado}
              onClick={() => void foto.atualizarDoWhatsapp()}
            >
              <ArrowsClockwise size={14} weight="bold" aria-hidden />
              <span>{t("Atualizar foto do WhatsApp")}</span>
            </Button>
          )}
          {foto.manual && (
            <Button type="button" size="sm" variant="ghost" disabled={foto.ocupado} onClick={() => void foto.remover()}>
              <Trash size={14} weight="bold" aria-hidden />
              <span>{t("Remover imagem")}</span>
            </Button>
          )}
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg"
            className="sr-only"
            // O botão acima é o controle; sem isto o leitor de tela e o Tab
            // achavam dois "Enviar imagem".
            aria-hidden
            tabIndex={-1}
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Limpa já: permite escolher o MESMO arquivo de novo depois de uma recusa.
              e.target.value = "";
              if (file) void foto.enviar(file);
            }}
          />
        </>
      )}
    </div>
  );
}

interface Props extends OpcoesDaFoto {
  nome: string;
  /** Falso em contato anonimizado, sessão de suporte só-leitura ou papel abaixo de atendente. */
  podeEditar: boolean;
}

/** O visual de sempre: foto redonda ao lado do rótulo, do selo e dos botões. */
export function FotoDoContatoEditavel({ contactId, nome, origem, versao, podeEditar, onMudou }: Props) {
  const t = useT();
  const foto = useFotoDoContato({ contactId, origem, versao, onMudou });
  return (
    <div className="flex items-center gap-3">
      <div
        className="relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-sm font-semibold text-muted-foreground"
        aria-hidden={foto.semArquivo ? true : undefined}
      >
        <ImagemDaFoto foto={foto} nome={nome} />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t("Foto do contato")}</span>
        <AcoesDaFoto foto={foto} podeEditar={podeEditar} />
      </div>
    </div>
  );
}
