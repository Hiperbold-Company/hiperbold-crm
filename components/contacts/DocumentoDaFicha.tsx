"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { MOTIVO_MAX, motivoValido } from "@/lib/contacts/motivo-da-leitura";
import { formatarCpf } from "@/lib/contacts/formatar-cpf";
import { tipoDeDocumento, tipoGravaComoCpf } from "@/lib/legal/tipos-de-documento";
import { useRedesign } from "@/lib/redesign/contexto";

/**
 * A linha do DOCUMENTO do titular na ficha do contato (CPF no Brasil, NIF em
 * Portugal, o tipo escolhido nos EUA). Porte do upstream (#4865), adaptado ao
 * tipo de documento do fork (migration 1020) e ao MOTIVO obrigatório.
 *
 * Não recebe o número: a ficha só sabe `cpf_available`. "Mostrar" pede um
 * motivo e chama `POST /api/v1/contacts/:id/documento` com ele no CORPO (no
 * cabeçalho, o navegador recusava aspas curvas, travessão e chinês); quem decide
 * é o servidor (organização, papel gerente+, acompanhamento só-leitura) e a
 * leitura vai à auditoria com o motivo na própria linha. O valor decifrado fica
 * só no estado deste componente, fora do cache do React Query.
 *
 * O TIPO do documento tem a visibilidade do número: antes de revelar, o rótulo
 * é o do país (ou "Documento" onde há seletor de tipo); depois, o do tipo
 * devolvido junto com o número.
 */
type Estado = "oculto" | "pedindo_motivo" | "verificando" | "revelado" | "negado" | "indisponivel";

interface RespostaDoDocumento {
  data?: { cpf_decrypted?: unknown; document_type?: unknown };
}

interface Props {
  contatoId: string;
  /** `contact.cpf_available` — se a ficha tem documento gravado. */
  temDocumento: boolean;
  /** O rótulo antes de revelar: o documento do país, ou "Documento" onde há seletor. */
  rotulo: string;
  /** Gerente ou acima, fora de acompanhamento só-leitura — a mesma régua do servidor. */
  podeVer: boolean;
  /** Organização brasileira: o documento sem tipo é CPF e ganha a máscara. */
  paisComCpf: boolean;
}

export function DocumentoDaFicha({ contatoId, temDocumento, rotulo, podeVer, paisComCpf }: Props) {
  const t = useT();
  // Redesign (v49): marcas só com a chave ligada; o visual de antes não muda.
  const redesign = useRedesign();
  const rd = (peca: "etiqueta" | "acao" | "motivo") => (redesign ? peca : undefined);
  const [estado, setEstado] = useState<Estado>("oculto");
  const [motivo, setMotivo] = useState("");
  const [valor, setValor] = useState<string | null>(null);
  const [rotuloRevelado, setRotuloRevelado] = useState<string | null>(null);

  const mostrar = async () => {
    if (!motivoValido(motivo)) return;
    setEstado("verificando");
    try {
      const resposta = await apiClient.post<RespostaDoDocumento>(`/api/v1/contacts/${contatoId}/documento`, {
        purpose: motivo.trim(),
      });
      const decifrado = resposta.data?.cpf_decrypted;
      const tipo = typeof resposta.data?.document_type === "string" ? resposta.data.document_type : null;
      if (typeof decifrado === "string" && decifrado.trim()) {
        const ehCpf = tipo ? tipo === "br_cpf" : paisComCpf && tipoGravaComoCpf(tipo);
        setValor(ehCpf ? formatarCpf(decifrado) : decifrado.trim());
        const def = tipoDeDocumento(tipo);
        setRotuloRevelado(def ? t(def.rotulo) : null);
        setMotivo("");
        setEstado("revelado");
        return;
      }
      setEstado("indisponivel");
    } catch (err) {
      // 403: papel abaixo de gerente ou acompanhamento só-leitura (o servidor decide).
      setEstado(err instanceof ApiError && err.status === 403 ? "negado" : "indisponivel");
    }
  };

  const ocultar = () => {
    setValor(null);
    setRotuloRevelado(null);
    setEstado("oculto");
  };

  const idDoMotivo = `motivo-documento-${contatoId}`;
  const cancelar = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      onClick={() => {
        setMotivo("");
        setEstado("oculto");
      }}
    >
      {t("Cancelar")}
    </Button>
  );

  return (
    <div>
      <dt className="text-xs uppercase text-muted-foreground">
        {estado === "revelado" && rotuloRevelado ? rotuloRevelado : rotulo}
      </dt>
      <dd className="mt-1">
        {!temDocumento ? (
          "—"
        ) : estado === "revelado" && valor ? (
          <span className="flex flex-wrap items-center gap-2">
            <span data-testid="documento-revelado" className="tabular-nums">
              {valor}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-xs"
              data-rd-documento={rd("acao")}
              onClick={ocultar}
            >
              {t("Ocultar")}
            </Button>
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-2">
            <span data-rd-documento={rd("etiqueta")}>{t("Cadastrado")}</span>
            {podeVer && (estado === "oculto" || estado === "negado" || estado === "indisponivel") && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs"
                data-rd-documento={rd("acao")}
                onClick={() => setEstado("pedindo_motivo")}
              >
                {t("Mostrar")}
              </Button>
            )}
          </span>
        )}
      </dd>
      {temDocumento && podeVer && estado === "pedindo_motivo" && (
        <form
          className="mt-2 space-y-2"
          data-rd-documento={rd("motivo")}
          onSubmit={(e) => {
            e.preventDefault();
            void mostrar();
          }}
        >
          <label htmlFor={idDoMotivo} className="block text-xs text-muted-foreground">
            {t("Por que você precisa ver o documento? O motivo fica registrado na auditoria.")}
          </label>
          <Input
            id={idDoMotivo}
            value={motivo}
            maxLength={MOTIVO_MAX}
            autoFocus
            onChange={(e) => setMotivo(e.target.value)}
            placeholder={t("Ex.: emitir a nota fiscal do pedido")}
            aria-describedby={`${idDoMotivo}-dica`}
          />
          <p id={`${idDoMotivo}-dica`} className="text-xs text-muted-foreground">
            {t("Não escreva dados pessoais no motivo.")}
          </p>
          <span className="flex gap-2">
            {/* No v49 o "Cancelar" vem antes e as ações ficam à direita. */}
            {redesign ? cancelar : null}
            <Button type="submit" size="sm" disabled={!motivoValido(motivo)}>
              {t("Ver documento")}
            </Button>
            {redesign ? null : cancelar}
          </span>
        </form>
      )}
      {temDocumento && estado === "verificando" && (
        <p role="status" className="mt-0.5 text-xs text-muted-foreground">
          {t("Verificando permissão…")}
        </p>
      )}
      {temDocumento && estado === "negado" && (
        <p role="status" className="mt-0.5 text-xs text-muted-foreground">
          {t("Você não tem permissão para ver este documento.")}
        </p>
      )}
      {temDocumento && estado === "indisponivel" && (
        <p role="status" className="mt-0.5 text-xs text-muted-foreground">
          {t("Não foi possível mostrar agora. Tente de novo.")}
        </p>
      )}
      {temDocumento && !podeVer && (
        <p className="mt-0.5 text-xs text-muted-foreground">{t("Só gerente ou administrador vê o número.")}</p>
      )}
    </div>
  );
}
