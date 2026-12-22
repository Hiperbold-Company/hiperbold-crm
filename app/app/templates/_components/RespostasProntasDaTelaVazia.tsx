"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { criarRespostasProntas } from "@/app/actions/templates/criarRespostasProntas";
import { ConviteDeRespostas } from "@/components/respostas/ConviteDeRespostas";
import { EscolherRespostas } from "@/components/respostas/EscolherRespostas";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useT } from "@/hooks/i18n/useT";
import { CHAVE_DOS_TEMPLATES } from "@/hooks/inbox/useMessageTemplates";

/**
 * O convite na tela Respostas rápidas sem nenhuma resposta. A escolha abre em janela, e não em
 * `/onboarding/respostas`: aquela tela só existe enquanto o primeiro acesso não foi concluído.
 */
export function RespostasProntasDaTelaVazia({ tipo, idioma }: { tipo: string; idioma: string }) {
  const t = useT();
  const qc = useQueryClient();
  const [aberta, setAberta] = useState(false);
  return (
    <>
      <ConviteDeRespostas
        acao={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-md:min-h-11 max-md:w-full"
            onClick={() => setAberta(true)}
          >
            {t("Ver as respostas")}
          </Button>
        }
      />
      <Dialog open={aberta} onOpenChange={setAberta}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
          <EscolherRespostas
            emJanela
            tipoInicial={tipo}
            idioma={idioma}
            aplicar={criarRespostasProntas}
            aoSair={() => {
              setAberta(false);
              void qc.invalidateQueries({ queryKey: CHAVE_DOS_TEMPLATES });
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
