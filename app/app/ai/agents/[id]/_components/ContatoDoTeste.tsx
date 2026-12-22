"use client";
/**
 * O seletor de contato cadastrado da aba Teste (item 99).
 *
 * A busca vai a `GET /api/v1/ai/agents/:id/contatos-do-teste`, que já tira
 * anonimizado, bloqueado, pessoal e grupo e devolve o telefone mascarado. Esta
 * tela não filtra nada por conta própria: quem decide é o servidor, que repete a
 * regra quando o teste roda (`resolverContatoDoTeste`).
 */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiClient } from "@/lib/api/client";
import { termoDaBuscaDoTesteVale } from "@/lib/ai/agents/termo-da-busca-do-teste";
import { useMarcaDoAgente } from "@/lib/redesign/agente";
import { ShieldCheck, X } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import { useAbaixoDeMd } from "@/hooks/useAbaixoDeMd";

export interface ContatoEscolhidoDoTeste {
  id: string;
  nome: string | null;
  telefone_mascarado: string | null;
}

function iniciais(nome: string | null): string {
  const partes = (nome ?? "").trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "?";
  return ((partes[0]?.[0] ?? "") + (partes.length > 1 ? (partes.at(-1)?.[0] ?? "") : "")).toUpperCase();
}

export function ContatoDoTeste({
  agentId,
  value,
  onChange,
  disabled,
}: {
  agentId: string;
  value: ContatoEscolhidoDoTeste | null;
  onChange: (contato: ContatoEscolhidoDoTeste | null) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const rda = useMarcaDoAgente();
  const celular = useAbaixoDeMd();
  const [busca, setBusca] = React.useState("");
  const [termo, setTermo] = React.useState("");
  const [aberta, setAberta] = React.useState(false);

  React.useEffect(() => {
    const timer = setTimeout(() => setTermo(busca.trim()), 300);
    return () => clearTimeout(timer);
  }, [busca]);

  const vale = termoDaBuscaDoTesteVale(termo);
  const query = useQuery({
    queryKey: ["ai-agent", agentId, "contatos-do-teste", termo],
    enabled: !value && vale && !disabled,
    queryFn: () =>
      apiClient.get<{ data: ContatoEscolhidoDoTeste[] }>(
        `/api/v1/ai/agents/${agentId}/contatos-do-teste?${new URLSearchParams({ q: termo })}`,
      ),
    staleTime: 30_000,
  });

  if (value) {
    return (
      <div className="space-y-2">
        <div
          data-rd-agente={rda("teste-contato")}
          data-testid="teste-contato-escolhido"
          className="flex w-full items-center gap-2 rounded-md border border-border p-2"
        >
          <Avatar className="h-6 w-6">
            <AvatarFallback className="text-2xs">{iniciais(value.nome)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm">{value.nome ?? value.telefone_mascarado ?? "—"}</p>
            {value.telefone_mascarado ? (
              <p className="font-mono text-xs text-muted-foreground">{value.telefone_mascarado}</p>
            ) : null}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("Trocar contato")}
            title={t("Trocar contato")}
            disabled={disabled}
            onClick={() => {
              onChange(null);
              setBusca("");
              setTermo("");
            }}
          >
            <X aria-hidden className="h-4 w-4" />
          </Button>
        </div>
        <p
          data-rd-agente={rda("teste-aviso")}
          data-testid="teste-contato-aviso"
          className="flex items-start gap-2 rounded-md border border-border/60 bg-muted/40 p-2 text-xs text-muted-foreground"
        >
          <ShieldCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          {t(
            "O teste lê nome, telefone, e-mail e etiquetas da ficha deste contato e os envia ao modelo de IA do agente para montar a resposta. Nada é enviado ao contato e nada muda na ficha.",
          )}
        </p>
      </div>
    );
  }

  const opcoes = query.data?.data ?? [];
  const mostrarLista = aberta && vale;

  return (
    <div className="space-y-2">
      <Label htmlFor="test-contact-search">{t("Contato")}</Label>
      <div className="relative">
        <Input
          id="test-contact-search"
          value={busca}
          onChange={(e) => {
            setBusca(e.target.value);
            setAberta(true);
          }}
          onFocus={() => setAberta(true)}
          onBlur={() => setTimeout(() => setAberta(false), 150)}
          placeholder={t("Busque pelo nome ou telefone")}
          disabled={disabled}
          autoComplete="off"
          role="combobox"
          aria-expanded={mostrarLista}
          aria-controls="test-contact-results"
        />
        {mostrarLista ? (
          <div
            id="test-contact-results"
            data-rd-agente={rda("teste-busca")}
            data-testid="teste-contato-busca"
            className={
              celular
                ? "mt-1 w-full rounded-md border border-border bg-popover p-1 shadow-sm"
                : "absolute z-20 mt-1 w-full rounded-md border border-border bg-popover p-1 shadow-md"
            }
          >
            {query.isFetching ? (
              <p role="status" className="p-2 text-xs text-muted-foreground">
                {t("Buscando…")}
              </p>
            ) : query.isError ? (
              <p role="alert" className="p-2 text-xs text-destructive">
                {t("Não foi possível buscar. Tente de novo.")}
              </p>
            ) : query.isSuccess && opcoes.length === 0 ? (
              <p className="p-2 text-xs text-muted-foreground">{t("Nenhum contato encontrado.")}</p>
            ) : (
              <ul role="listbox" aria-label={t("Contato")}>
                {opcoes.map((c) => (
                  <li key={c.id} role="option" aria-selected={false}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-hidden"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        onChange(c);
                        setAberta(false);
                      }}
                    >
                      <Avatar className="h-6 w-6">
                        <AvatarFallback className="text-2xs">{iniciais(c.nome)}</AvatarFallback>
                      </Avatar>
                      <span className="min-w-0 flex-1 truncate text-sm">
                        {c.nome ?? c.telefone_mascarado ?? "—"}
                      </span>
                      {c.telefone_mascarado ? (
                        <span className="font-mono text-xs text-muted-foreground">
                          {c.telefone_mascarado}
                        </span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
