"use client";

import { useRouter } from "next/navigation";

import { aplicarRespostasProntas, dispensarRespostasProntas } from "@/app/actions/onboarding/respostasProntas";
import { EscolherRespostas } from "@/components/respostas/EscolherRespostas";

/** A escolha das respostas no primeiro acesso: aplicar ou dispensar volta à tela final. */
export function RespostasClient({ tipoInicial, idioma }: { tipoInicial: string; idioma: string }) {
  const router = useRouter();
  const voltar = () => {
    router.push("/onboarding/done");
    router.refresh();
  };
  return (
    <EscolherRespostas
      tipoInicial={tipoInicial}
      idioma={idioma}
      aplicar={aplicarRespostasProntas}
      // Não gravar a dispensa só faz o convite reaparecer: nunca prende a pessoa aqui.
      dispensar={() => dispensarRespostasProntas().catch(() => undefined)}
      aoSair={voltar}
    />
  );
}
