"use client";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Plus } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import { NewFlowDialog } from "./NewFlowDialog";

/**
 * "+ Nova régua" na faixa do título (protótipo v49). Abre o mesmo diálogo "Novo fluxo" de sempre;
 * só a página com a chave do redesign ligada e quem pode escrever monta este botão.
 */
export function NovaReguaRd() {
  const t = useT();
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <Button onClick={() => setAberto(true)} data-rd-ia="acoes">
        <Plus size={14} aria-hidden className="mr-2" /> {t("Nova régua")}
      </Button>
      <NewFlowDialog open={aberto} onOpenChange={setAberto} />
    </>
  );
}
