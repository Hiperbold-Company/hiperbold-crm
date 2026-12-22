"use client";

/**
 * A foto do perfil: enviar, trocar e remover, no topo do cartão de Configurações › Perfil.
 * O envio é imediato e não espera o "Salvar" do formulário; `router.refresh()` troca a foto do
 * menu na hora. Colar um link continua possível, recolhido em "Usar um link em vez disso".
 */
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import {
  FALHA_AO_ENVIAR,
  FALHA_AO_REMOVER,
  RECUSA_DE_FORMATO,
  RECUSA_DE_TAMANHO,
  RECUSA_POR_EXCESSO,
  SESSAO_EXPIRADA,
  TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL,
  TIPOS_DE_AVATAR_DO_PERFIL,
} from "@/lib/profile/avatar";
import { useMarcaDasConfiguracoes } from "@/lib/redesign/configuracoes";
import { iniciaisDoNome } from "@/lib/ui/iniciais";
import { CircleNotch, Trash, UploadSimple } from "@/lib/ui/icons";

const ROTA = "/api/v1/profile/avatar";

/** A resposta da rota em frase nossa: pelo código HTTP, nunca pelo texto cru. */
function motivo(status: number, padrao: string, t: (texto: string) => string): string {
  if (status === 401) return t(SESSAO_EXPIRADA);
  if (status === 413) return t(RECUSA_DE_TAMANHO);
  if (status === 415) return t(RECUSA_DE_FORMATO);
  if (status === 429) return t(RECUSA_POR_EXCESSO);
  return padrao;
}

export function FotoDoPerfil({
  nome,
  email,
  foto,
  aoTrocarFoto,
  link,
  aoMudarLink,
}: {
  nome: string | null;
  email: string;
  foto: string | null;
  aoTrocarFoto: (url: string | null) => void;
  /** O link em edição; só vai ao servidor no "Salvar" do formulário. */
  link: string;
  aoMudarLink: (link: string) => void;
}) {
  const t = useT();
  const rd = useMarcaDasConfiguracoes();
  const router = useRouter();
  const entrada = useRef<HTMLInputElement>(null);
  const [ocupado, setOcupado] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function pedir(init: RequestInit, falha: string, sucesso: string) {
    setErro(null);
    setOcupado(true);
    try {
      const r = await fetch(ROTA, init);
      if (!r.ok) {
        setErro(motivo(r.status, falha, t));
        return;
      }
      const corpo = (await r.json()) as { data: { avatar_url: string | null } };
      aoTrocarFoto(corpo.data.avatar_url);
      toast.success(sucesso);
      router.refresh();
    } catch {
      setErro(falha);
    } finally {
      setOcupado(false);
      setConfirmando(false);
      if (entrada.current) entrada.current.value = "";
    }
  }

  function enviar(arquivo: File) {
    // Aviso cedo, antes de gastar o envio; quem decide é a rota, pelos bytes.
    const recusa = !(TIPOS_DE_AVATAR_DO_PERFIL as readonly string[]).includes(arquivo.type)
      ? t(RECUSA_DE_FORMATO)
      : arquivo.size > TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL
        ? t(RECUSA_DE_TAMANHO)
        : null;
    if (recusa) {
      setErro(recusa);
      if (entrada.current) entrada.current.value = "";
      return;
    }
    const corpo = new FormData();
    corpo.set("file", arquivo);
    void pedir({ method: "POST", body: corpo }, t(FALHA_AO_ENVIAR), t("Foto atualizada."));
  }

  const abrir = () => entrada.current?.click();

  return (
    <div className="space-y-3">
      <div
        data-rd-configuracoes={rd("foto")}
        className="flex items-center gap-4 max-md:flex-col max-md:text-center"
      >
        <button
          type="button"
          onClick={abrir}
          disabled={ocupado}
          aria-label={t("Enviar foto")}
          data-rd-configuracoes={rd("foto-avatar")}
          className="relative shrink-0 cursor-pointer rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <Avatar className="size-16">
            {foto ? <AvatarImage src={foto} alt="" className="object-cover" /> : null}
            <AvatarFallback>{iniciaisDoNome(nome) ?? email.slice(0, 2).toUpperCase()}</AvatarFallback>
          </Avatar>
          {ocupado ? (
            <span className="absolute inset-0 flex items-center justify-center rounded-full bg-background/70">
              <CircleNotch size={20} className="animate-spin" aria-hidden />
            </span>
          ) : null}
        </button>
        <div className="space-y-2 max-md:w-full">
          <div>
            <p className="text-sm font-medium">{t("Foto do perfil")}</p>
            <p className="text-xs text-muted-foreground">{t("PNG, JPG ou WebP, até 2 MB.")}</p>
          </div>
          <input
            ref={entrada}
            type="file"
            accept={TIPOS_DE_AVATAR_DO_PERFIL.join(",")}
            aria-label={t("Foto do perfil")}
            className="sr-only"
            tabIndex={-1}
            onChange={(e) => {
              const arquivo = e.target.files?.[0];
              if (arquivo) enviar(arquivo);
            }}
          />
          <div data-rd-configuracoes={rd("foto-acoes")} className="flex flex-wrap items-center gap-2 max-md:flex-col">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={abrir}
              disabled={ocupado}
              className="max-md:min-h-11 max-md:w-full"
            >
              <UploadSimple size={16} aria-hidden />
              {ocupado ? t("Enviando…") : t("Enviar foto")}
            </Button>
            {foto && !confirmando ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setConfirmando(true)}
                disabled={ocupado}
                className="max-md:min-h-11 max-md:w-full"
              >
                <Trash size={16} aria-hidden />
                {t("Remover")}
              </Button>
            ) : null}
            {foto && confirmando ? (
              <span className="flex items-center gap-1 text-sm">
                {t("Remover?")}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={ocupado}
                  className="max-md:min-h-11"
                  onClick={() => void pedir({ method: "DELETE" }, t(FALHA_AO_REMOVER), t("Foto removida."))}
                >
                  {t("Sim")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={ocupado}
                  className="max-md:min-h-11"
                  onClick={() => setConfirmando(false)}
                >
                  {t("Não")}
                </Button>
              </span>
            ) : null}
          </div>
          {erro ? (
            <p role="alert" className="text-xs text-destructive">
              {erro}
            </p>
          ) : null}
        </div>
      </div>
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground max-md:min-h-11">
          {t("Usar um link em vez disso")}
        </summary>
        <div className="mt-2 space-y-2">
          <Label htmlFor="avatar_url">{t("Avatar URL")}</Label>
          <Input
            id="avatar_url"
            type="url"
            placeholder="https://…"
            value={link}
            onChange={(e) => aoMudarLink(e.target.value)}
          />
        </div>
      </details>
    </div>
  );
}
