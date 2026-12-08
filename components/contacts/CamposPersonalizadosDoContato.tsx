"use client";
import { PencilSimple } from "@/lib/ui/icons";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useMarcaDoRedesign } from "@/components/contacts/useMarcaDoRedesign";
import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { roleAtLeast } from "@/lib/auth/types";
import { valorDoCampoParaLeitura } from "@/lib/contacts/campos-personalizados-leitura";
import { camposVisiveisAoPapel } from "@/lib/leads/campos-do-funil";
import { MOEDA_PADRAO } from "@/lib/money";
import { camposVisiveis } from "@/lib/schemas/mostrar-quando";
import type { CustomFieldDef } from "@/lib/schemas/settings";
import { cn } from "@/lib/utils";

interface Props {
  /** As definições do contato, na ordem em que o editor as recebe. */
  campos: CustomFieldDef[];
  /** `contact.custom_fields` — já recortado pelo servidor para o papel de quem lê. */
  valores: Record<string, unknown>;
  /** Abre o diálogo de edição da ficha. Ausente = sem o botão. */
  onEditar?: () => void;
  /** Layout do painel lateral (uma coluna), igual ao cartão de dados. */
  emPainel?: boolean;
  className?: string;
}

/**
 * Os campos personalizados do contato, SÓ LEITURA, na Visão geral da ficha.
 *
 * Mesma régua de visibilidade do `CustomFieldsEditor`: `publico: false` só para
 * administrador e a condição `mostrar_quando`. O servidor já tira o VALOR dos
 * campos restritos de quem não é admin (`recortarLinha` no GET do contato); aqui
 * o rótulo também some, para o campo restrito nem existir para o papel menor.
 * Sem campo para mostrar, a seção inteira some.
 */
export function CamposPersonalizadosDoContato({ campos, valores, onEditar, emPainel = false, className }: Props) {
  const t = useT();
  const rd = useMarcaDoRedesign();
  const org = useActiveOrg();
  const moedaDaOrg = org?.currency ?? MOEDA_PADRAO;
  const ehAdmin = org ? roleAtLeast(org.role, "admin") : false;

  const visiveis = camposVisiveisAoPapel(camposVisiveis(campos, valores), ehAdmin).filter(
    // Arquivo é do NEGÓCIO (o anexo pendura em `lead_id`); o editor também não o oferece no contato.
    (campo) => campo.type !== "file",
  );
  if (visiveis.length === 0) return null;

  const rotulos = { sim: t("Sim"), nao: t("Não") };

  return (
    <Card className={cn("p-4", className)} data-rd-contatos={rd("cartao")} data-testid="campos-personalizados-do-contato">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("Campos personalizados do contato")}</h2>
        {onEditar && (
          <Button variant="ghost" size="sm" onClick={onEditar} className="shrink-0">
            <PencilSimple size={14} weight="bold" aria-hidden />
            <span>{t("Editar")}</span>
          </Button>
        )}
      </div>
      <dl
        className={cn("grid grid-cols-1 gap-4 text-sm", !emPainel && "md:grid-cols-2")}
        data-rd-contatos={rd("dados")}
      >
        {visiveis.map((campo) => {
          const v = valorDoCampoParaLeitura(campo, valores[campo.key], moedaDaOrg, rotulos);
          return (
            <div key={campo.key} data-testid={`campo-personalizado-${campo.key}`}>
              <dt className="text-xs uppercase text-muted-foreground">{campo.label}</dt>
              <dd className="mt-1 break-words">
                {v.tipo === "vazio" ? (
                  "—"
                ) : v.tipo === "link" ? (
                  <a href={v.href} target="_blank" rel="noopener noreferrer" className="text-primary underline">
                    {v.texto}
                  </a>
                ) : (
                  v.texto
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </Card>
  );
}
