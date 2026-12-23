"use client";

/**
 * O interruptor que LIGA DE VERDADE em Recursos opcionais — só para as funções
 * sem tela própria (`ligaAqui` no catálogo) e só montado para quem pode mudar.
 * A action confere tudo de novo.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { definirFuncaoOpcional } from "@/app/actions/settings/definirFuncaoOpcional";
import { Switch } from "@/components/ui/switch";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { FuncaoOpcional } from "@/lib/recursos-opcionais/catalogo";

const ERRO: Record<string, string> = {
  unauthenticated: "Sua sessão expirou. Entre de novo.",
  forbidden_tenant: "Você não está em nenhuma organização ativa.",
  forbidden_role: "Só um administrador da organização pode mudar esta opção.",
  mfa_required: "Confirme o segundo fator para salvar esta mudança.",
};

export function InterruptorDaFuncao({
  funcao,
  nome,
  ligado,
  idioma,
  redesign = false,
}: {
  funcao: FuncaoOpcional;
  /** Já traduzido: é o nome acessível do interruptor. */
  nome: string;
  ligado: boolean;
  idioma: Idioma;
  redesign?: boolean;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const router = useRouter();
  const [valor, setValor] = useState(ligado);
  const [doServidor, setDoServidor] = useState(ligado);
  const [salvando, startTransition] = useTransition();

  // A tela relida (outra aba, outro administrador) manda no que está desenhado.
  if (ligado !== doServidor) {
    setDoServidor(ligado);
    setValor(ligado);
  }

  function trocar() {
    // `aria-disabled`, e não `disabled`: o foco do teclado não se perde ao salvar.
    if (salvando) return;
    const novo = !valor;
    setValor(novo);
    startTransition(async () => {
      const r = await definirFuncaoOpcional({ id: funcao, ligado: novo }).catch(() => null);
      if (r?.ok) {
        toast.success(t("Opção salva."));
        router.refresh();
        return;
      }
      setValor(!novo);
      toast.error(t((r && ERRO[r.error]) ?? "Não consegui salvar agora."));
      // Sem resposta, o servidor pode ter gravado: a tela relê em vez de supor.
      router.refresh();
    });
  }

  const comum = { "aria-label": nome, "aria-busy": salvando, "aria-disabled": salvando } as const;
  if (!redesign) {
    return <Switch {...comum} checked={valor} onCheckedChange={trocar} className="aria-disabled:opacity-50" />;
  }
  return (
    <button
      type="button"
      role="switch"
      {...comum}
      aria-checked={valor}
      onClick={trocar}
      data-rd-ajustes="interruptor"
      data-liga-aqui=""
    >
      <span />
    </button>
  );
}
