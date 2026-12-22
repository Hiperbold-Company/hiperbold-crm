"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import { TIPOS_DE_NEGOCIO, respostasDoTipo, semBarra } from "@/lib/onboarding/respostas-prontas";
import { useMarcaDeEntrar } from "@/lib/redesign/entrar";
import { cn } from "@/lib/utils";

interface Cartao {
  titulo: string;
  texto: string;
  atalho: string;
  escolhida: boolean;
}

function cartoesDo(tipo: string, idioma: string): Cartao[] {
  return respostasDoTipo(tipo, idioma).map((m) => ({ ...m, escolhida: true }));
}

/** Acima disto o texto pode passar de três linhas e o "ver tudo" aparece. */
const TEXTO_LONGO = 120;

type Aplicar = (
  escolhidas: Array<{ titulo: string; texto: string; atalho: string }>,
) => Promise<{ ok: true; criadas: number; semAtalho: number } | { ok: false }>;

export function EscolherRespostas({
  tipoInicial,
  idioma,
  aplicar: criar,
  dispensar: aoDispensar,
  aoSair,
  emJanela = false,
}: {
  tipoInicial: string;
  idioma: string;
  aplicar: Aplicar;
  /** O que "Agora não" registra antes de sair; ausente, só sai. */
  dispensar?: () => Promise<unknown>;
  aoSair: () => void;
  /** Dentro de um diálogo: título e descrição são os dele. */
  emJanela?: boolean;
}) {
  const t = useT();
  const rd = useMarcaDeEntrar();
  const [tipo, setTipo] = useState(tipoInicial);
  const [cartoes, setCartoes] = useState(() => cartoesDo(tipoInicial, idioma));
  const [falhou, setFalhou] = useState(false);
  const [pendente, startTransition] = useTransition();
  const [aplicando, setAplicando] = useState(false);

  const tipos = TIPOS_DE_NEGOCIO.map((x) => ({ id: x.id as string, nome: t(x.rotulo) }));
  const titulo = t("Respostas prontas para {tipo}").replace(
    "{tipo}",
    tipos.find((x) => x.id === tipo)?.nome ?? t("Outro"),
  );
  const subtitulo = t("Marque as que quer usar. Dá para editar agora ou depois, em Respostas rápidas.");
  const escolhidas = cartoes.filter((c) => c.escolhida);
  const incompleta = escolhidas.some((c) => !c.titulo.trim() || !c.texto.trim());

  const mudar = (i: number, campo: Partial<Cartao>) =>
    setCartoes((atuais) => atuais.map((c, j) => (j === i ? { ...c, ...campo } : c)));

  function aplicar() {
    setFalhou(false);
    setAplicando(true);
    startTransition(async () => {
      const r = await criar(
        escolhidas.map(({ titulo, texto, atalho }) => ({ titulo, texto, atalho: semBarra(atalho) })),
      ).catch(() => ({ ok: false as const }));
      setAplicando(false);
      if (!r.ok) {
        setFalhou(true);
        return;
      }
      if (r.criadas > 0) {
        const criadas =
          r.criadas === 1
            ? t("1 resposta rápida criada.")
            : t("{n} respostas rápidas criadas.").replace("{n}", String(r.criadas));
        const semAtalho =
          r.semAtalho === 0
            ? ""
            : r.semAtalho === 1
              ? ` ${t("1 ficou sem atalho porque ele já existia.")}`
              : ` ${t("{k} ficaram sem atalho porque ele já existia.").replace("{k}", String(r.semAtalho))}`;
        toast.success(criadas + semAtalho);
      }
      aoSair();
    });
  }

  function dispensar() {
    startTransition(async () => {
      await aoDispensar?.();
      aoSair();
    });
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        {emJanela ? (
          <>
            <DialogTitle>{titulo}</DialogTitle>
            <DialogDescription>{subtitulo}</DialogDescription>
          </>
        ) : (
          <>
            <h2 className="text-2xl font-semibold tracking-tight">{titulo}</h2>
            <p className="text-sm text-muted-foreground">{subtitulo}</p>
          </>
        )}
      </header>

      <div className="max-w-xs space-y-2">
        <Label htmlFor="tipo-de-negocio">{t("Tipo de negócio")}</Label>
        <Select
          value={tipo}
          disabled={pendente}
          onValueChange={(novo) => {
            setTipo(novo);
            setCartoes(cartoesDo(novo, idioma));
          }}
        >
          <SelectTrigger id="tipo-de-negocio" className="max-md:min-h-11">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {tipos.map((x) => (
              <SelectItem key={x.id} value={x.id}>
                {x.nome}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <ul className="space-y-3" data-rd-entrar={rd("respostas-lista")}>
        {cartoes.map((c, i) => (
          <CartaoDaResposta
            key={`${tipo}-${i}`}
            id={`resposta-${i}`}
            cartao={c}
            desabilitado={pendente}
            aoMudar={(campo) => mudar(i, campo)}
          />
        ))}
      </ul>

      <div
        data-rd-entrar={rd("respostas-rodape")}
        className={cn(
          "sticky bottom-0 z-10 flex items-center justify-between gap-3 border-t bg-background p-4 max-md:flex-col max-md:items-stretch",
          emJanela && "-mx-6 -mb-6 px-6",
        )}
      >
        <div>
          <p className="text-sm text-muted-foreground tabular-nums" aria-live="polite">
            {t("{n} de {total} escolhidas")
              .replace("{n}", String(escolhidas.length))
              .replace("{total}", String(cartoes.length))}
          </p>
          {falhou ? (
            <p role="alert" className="text-sm text-destructive">
              {t("Não foi possível criar as respostas. Tente de novo.")}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2 max-md:flex-col-reverse max-md:items-stretch">
          <Button type="button" variant="ghost" className="max-md:min-h-11" disabled={pendente} onClick={dispensar}>
            {t("Agora não")}
          </Button>
          <Button
            type="button"
            className="max-md:min-h-11"
            disabled={pendente || escolhidas.length === 0 || incompleta}
            onClick={aplicar}
          >
            {aplicando ? t("Criando…") : t("Usar estas respostas")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function CartaoDaResposta({
  id,
  cartao,
  desabilitado,
  aoMudar,
}: {
  id: string;
  cartao: Cartao;
  desabilitado: boolean;
  aoMudar: (campo: Partial<Cartao>) => void;
}) {
  const t = useT();
  const rd = useMarcaDeEntrar();
  const [editando, setEditando] = useState(false);
  const [aberta, setAberta] = useState(false);
  const atalho = semBarra(cartao.atalho);

  return (
    <li className="flex items-start gap-3 rounded-lg border bg-background p-4" data-rd-entrar={rd("respostas-cartao")}>
      <label className="flex shrink-0 cursor-pointer items-start max-md:min-h-11 max-md:min-w-11">
        <Checkbox
          checked={cartao.escolhida}
          disabled={desabilitado}
          aria-label={cartao.titulo}
          onChange={(e) => aoMudar({ escolhida: e.target.checked })}
        />
      </label>
      {editando ? (
        <div className="min-w-0 flex-1 space-y-3">
          <div className="space-y-1">
            <Label htmlFor={`${id}-titulo`}>{t("Título")}</Label>
            <Input
              id={`${id}-titulo`}
              value={cartao.titulo}
              maxLength={80}
              disabled={desabilitado}
              onChange={(e) => aoMudar({ titulo: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-texto`}>{t("Texto")}</Label>
            <Textarea
              id={`${id}-texto`}
              value={cartao.texto}
              maxLength={4096}
              rows={4}
              disabled={desabilitado}
              onChange={(e) => aoMudar({ texto: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-atalho`}>{t("Atalho")}</Label>
            <Input
              id={`${id}-atalho`}
              value={cartao.atalho}
              maxLength={40}
              disabled={desabilitado}
              onChange={(e) => aoMudar({ atalho: e.target.value })}
            />
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-md:min-h-11"
            disabled={!cartao.titulo.trim() || !cartao.texto.trim()}
            onClick={() => setEditando(false)}
          >
            {t("Concluir")}
          </Button>
        </div>
      ) : (
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">{cartao.titulo}</p>
            {atalho ? (
              <span className="rounded-full border px-2 py-0.5 font-mono text-xs text-muted-foreground">/{atalho}</span>
            ) : null}
          </div>
          <p className={cn("text-sm whitespace-pre-line text-muted-foreground", !aberta && "line-clamp-3")}>
            {cartao.texto}
          </p>
          <div className="flex gap-3">
            {cartao.texto.length > TEXTO_LONGO && !aberta ? (
              <Button type="button" variant="link" size="sm" className="px-0 max-md:min-h-11" onClick={() => setAberta(true)}>
                {t("ver tudo")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="link"
              size="sm"
              className="px-0 max-md:min-h-11"
              disabled={desabilitado}
              onClick={() => setEditando(true)}
            >
              {t("Editar")}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
