"use client";

import { useEffect, useRef, useState } from "react";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import {
  calcularNovoValorNegocio,
  formatarPrecoProduto,
  montarMensagemDoProduto,
} from "@/lib/catalogo/mensagem-do-produto";
import { ORIGEM_DO_WHATSAPP } from "@/lib/catalogo/origem";
import {
  MAXIMO_DE_PRODUTOS_POR_ENVIO,
  type DesfechoDoProduto,
  type EnvioDeProdutos,
  type ResultadoDoEnvioDeProdutos,
} from "@/lib/schemas/envio-de-produtos";
import type { Produto } from "@/lib/schemas/produtos";
import { CheckCircle, ImageSquare, MagnifyingGlass, Storefront, Warning, X } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface ProductSendPayload {
  envio: EnvioDeProdutos;
  atualizarNegocio?: {
    leadId: string;
    valueCents: number;
  };
}

/** O produto como a lista o recebe: a capa já vem assinada pelo servidor. */
type ProdutoNaLista = Omit<Produto, "custo_cents"> & { capa_url?: string | null };

interface NegocioAberto {
  id: string;
  title: string;
  status: string;
  value_cents: number | null;
  currency: string | null;
  /** Com venda registrada o valor é a soma das vendas e o PATCH de `value_cents` é ignorado. */
  valor_pelas_vendas?: boolean;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contactId?: string | null;
  sending?: boolean;
  /** O canal da conversa aceita imagem? Sem isso, vai só o texto e a tela avisa. */
  aceitaImagem?: boolean;
  onInsertText: (texto: string) => void;
  /**
   * `null` = o pedido foi recusado inteiro, e quem envia já avisou. `"incerto"` = não dá para saber se
   * saiu (rede, prazo).
   */
  onSendProduct: (payload: ProductSendPayload) => Promise<ResultadoDoEnvioDeProdutos | "incerto" | null>;
}

function buscarPagina(termo: string, numero: number) {
  const qs = new URLSearchParams({ pagina: String(numero), ativos: "1", capa: "1" });
  if (termo) qs.set("busca", termo);
  return apiClient.get<{ data: ProdutoNaLista[]; meta?: { has_more?: boolean } }>(
    `/api/v1/products?${qs.toString()}`,
  );
}

const OPCOES_DE_FOTO = ["capa", "todas"] as const;

const saiuInteiro = (d: DesfechoDoProduto) =>
  d.situacao === "enviado" && !d.na_fila && d.fotos_enviadas >= d.fotos_previstas;

function tituloDoResultado(resultado: DesfechoDoProduto[]): string {
  if (resultado.some((d) => d.situacao === "nao_enviado" || d.situacao === "parcial")) return "Nem tudo foi enviado";
  if (resultado.some((d) => d.situacao === "incerto")) return "Confira a conversa";
  if (resultado.some((d) => d.na_fila)) return "O número está desconectado";
  return "Enviado, mas faltou foto";
}

export function ProductPickerDialog({
  open,
  onOpenChange,
  contactId,
  sending,
  aceitaImagem = true,
  onInsertText,
  onSendProduct,
}: Props) {
  const t = useT();
  const locale = useTagDeIdioma();
  const [busca, setBusca] = useState("");
  const [debounced, setDebounced] = useState("");
  const [produtos, setProdutos] = useState<ProdutoNaLista[]>([]);
  const [chaveCarregada, setChaveCarregada] = useState<string | null>(null);
  const [pagina, setPagina] = useState(1);
  const [temMais, setTemMais] = useState(false);
  const [carregandoMais, setCarregandoMais] = useState(false);
  // Os produtos, e não só os ids: a escolha sobrevive a uma busca nova.
  const [selecionados, setSelecionados] = useState<ProdutoNaLista[]>([]);
  const [fotos, setFotos] = useState<"capa" | "todas">("capa");
  const [resultado, setResultado] = useState<DesfechoDoProduto[] | null>(null);
  const [quantidade, setQuantidade] = useState(1);
  const [negocioAberto, setNegocioAberto] = useState<NegocioAberto | null>(null);
  const [atualizarNegocio, setAtualizarNegocio] = useState(false);
  const [modoValor, setModoValor] = useState<"somar" | "substituir">("somar");

  // Zera pelo `open`, e não no `onOpenChange`: o pai fecha sem passar por ele
  // (o onSuccess do envio no Composer), e o diálogo reabria com o produto e a
  // caixa "Atualizar valor do negócio" marcados — um clique somava de novo.
  // Ajuste no render, não em `useEffect` (`react-hooks/set-state-in-effect`).
  const [abertoAntes, setAbertoAntes] = useState(open);
  if (open !== abertoAntes) {
    setAbertoAntes(open);
    if (!open) {
      setBusca("");
      setDebounced("");
      setChaveCarregada(null);
      setSelecionados([]);
      setQuantidade(1);
      setFotos("capa");
      setResultado(null);
      setNegocioAberto(null);
      setAtualizarNegocio(false);
    }
  }

  /** Muda a cada lista nova: a página seguinte de uma busca antiga não entra na lista atual. */
  const lista = useRef(0);
  /** Trava do clique duplo: o `sending` do pai só chega no render seguinte. */
  const enviando = useRef(false);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => setDebounced(busca.trim()), 250);
    return () => clearTimeout(timer);
  }, [busca, open]);

  useEffect(() => {
    if (!open) return;
    let ativo = true;
    lista.current += 1;
    buscarPagina(debounced, 1)
      .then((res) => {
        if (!ativo) return;
        setProdutos((res.data ?? []).filter((p) => p.ativo));
        setPagina(1);
        setTemMais(res.meta?.has_more === true);
      })
      .catch(() => {
        if (!ativo) return;
        setProdutos([]);
        setTemMais(false);
      })
      .finally(() => {
        if (ativo) setChaveCarregada(debounced);
      });
    return () => {
      ativo = false;
    };
  }, [open, debounced]);

  async function carregarMais() {
    const desta = lista.current;
    setCarregandoMais(true);
    try {
      const res = await buscarPagina(debounced, pagina + 1);
      if (lista.current !== desta) return;
      setProdutos((atuais) => {
        const vistos = new Set(atuais.map((p) => p.id));
        return [...atuais, ...(res.data ?? []).filter((p) => p.ativo && !vistos.has(p.id))];
      });
      setPagina(pagina + 1);
      setTemMais(res.meta?.has_more === true);
    } catch (erro) {
      if (lista.current === desta) showApiError(erro);
    } finally {
      setCarregandoMais(false);
    }
  }

  useEffect(() => {
    if (!open || !contactId) return;
    let ativo = true;
    apiClient
      .get<{ data: { leads?: NegocioAberto[] } }>(`/api/v1/contacts/${contactId}/crm-summary`)
      .then((res) => {
        if (!ativo) return;
        const aberto =
          (res.data?.leads ?? []).find(
            (l) => l.status === "open" && !l.valor_pelas_vendas,
          ) ?? null;
        setNegocioAberto(aberto);
        setModoValor(aberto && (aberto.value_cents ?? 0) > 0 ? "somar" : "substituir");
      })
      .catch(() => {
        if (!ativo) return;
        setNegocioAberto(null);
      });
    return () => {
      ativo = false;
    };
  }, [open, contactId]);

  const carregando = open && chaveCarregada !== debounced;
  const negocioVisivel = open && contactId ? negocioAberto : null;

  // Quantidade, valor do negócio, "Inserir no campo" e "Todas as fotos" só existem com UM produto.
  const selecionado = selecionados.length === 1 ? selecionados[0]! : null;
  const noLimite = selecionados.length >= MAXIMO_DE_PRODUTOS_POR_ENVIO;

  function alternar(produto: ProdutoNaLista) {
    setSelecionados((atuais) =>
      atuais.some((p) => p.id === produto.id)
        ? atuais.filter((p) => p.id !== produto.id)
        : [...atuais, produto],
    );
    setQuantidade(1);
    setFotos("capa");
    setAtualizarNegocio(false);
  }

  const mensagem = selecionado
    ? montarMensagemDoProduto(selecionado, quantidade, locale, t)
    : "";

  // O preço do produto está na moeda da organização; somar ao negócio só quando as moedas batem.
  const mesmaMoeda =
    !!selecionado &&
    !!negocioVisivel &&
    (negocioVisivel.currency ?? "BRL").toUpperCase() === selecionado.moeda.toUpperCase();

  const novoValorCents =
    selecionado && selecionado.preco_cents != null && negocioVisivel && mesmaMoeda
      ? calcularNovoValorNegocio(
          negocioVisivel.value_cents,
          selecionado.preco_cents,
          quantidade,
          modoValor,
        )
      : null;

  async function enviar() {
    if (selecionados.length === 0 || sending || enviando.current) return;
    enviando.current = true;
    const res = await onSendProduct({
      envio: {
        product_ids: selecionados.map((p) => p.id),
        ...(selecionado ? { quantidade } : {}),
        fotos: !aceitaImagem ? "nenhuma" : selecionado ? fotos : "capa",
      },
      ...(negocioVisivel && atualizarNegocio && novoValorCents !== null
        ? { atualizarNegocio: { leadId: negocioVisivel.id, valueCents: novoValorCents } }
        : {}),
    }).finally(() => {
      enviando.current = false;
    });
    if (!res) return;
    if (res === "incerto") {
      setResultado(
        selecionados.map((p) => ({
          product_id: p.id,
          nome: p.nome,
          situacao: "incerto",
          na_fila: false,
          fotos_previstas: 0,
          fotos_enviadas: 0,
          motivo: null,
          mensagem: null,
        })),
      );
      setSelecionados([]);
      return;
    }
    if (res.produtos.every(saiuInteiro)) {
      onOpenChange(false);
      return;
    }
    // Só o que não saiu continua escolhido: a nova tentativa nunca repete o que o cliente já recebeu.
    const faltam = new Set(
      res.produtos.filter((d) => d.situacao === "nao_enviado").map((d) => d.product_id),
    );
    setSelecionados((atuais) => atuais.filter((p) => faltam.has(p.id)));
    setResultado(res.produtos);
  }

  /** Fechar no meio do envio esconderia o que saiu e o que não saiu. */
  function mudarAberto(aberto: boolean) {
    if (!aberto && sending) return;
    onOpenChange(aberto);
  }

  if (resultado) {
    return (
      <Dialog open={open} onOpenChange={mudarAberto}>
        <DialogContent className="max-w-lg">
          <DialogHeader className="min-w-0">
            <DialogTitle>{t(tituloDoResultado(resultado))}</DialogTitle>
            <DialogDescription>{t("Veja o que chegou ao cliente e o que não chegou.")}</DialogDescription>
          </DialogHeader>
          <ul className="max-h-72 min-w-0 divide-y overflow-x-hidden overflow-y-auto rounded-md border" role="status">
            {resultado.map((d) => (
              <LinhaDoResultado key={d.product_id} desfecho={d} />
            ))}
          </ul>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" disabled={sending} onClick={() => onOpenChange(false)}>
              {t("Fechar")}
            </Button>
            {selecionados.length > 0 && (
              <Button type="button" disabled={sending} onClick={() => void enviar()}>
                {sending ? t("Enviando...") : t("Enviar os que faltam")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={mudarAberto}>
      <DialogContent className="max-w-lg">
        <DialogHeader className="min-w-0">
          <DialogTitle className="flex items-center gap-2">
            <Storefront size={20} weight="duotone" className="shrink-0 text-primary" aria-hidden />
            {t("Produto do catálogo")}
          </DialogTitle>
          <DialogDescription>
            {t("Escolha um ou mais produtos. O cliente recebe a foto com o nome, o preço e a descrição.")}
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-3">
          <div className="relative">
            <MagnifyingGlass
              size={16}
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
              aria-hidden
            />
            <Input
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder={t("Buscar por nome, código, marca ou categoria...")}
              aria-label={t("Buscar produto")}
              className="pl-9"
              autoFocus
            />
          </div>

          <div className="max-h-56 min-w-0 divide-y overflow-x-hidden overflow-y-auto rounded-md border">
            {carregando ? (
              <p className="text-muted-foreground p-4 text-center text-sm">
                {t("Carregando produtos...")}
              </p>
            ) : produtos.length === 0 ? (
              <p className="text-muted-foreground p-4 text-center text-sm">
                {t("Nenhum produto ativo encontrado.")}
              </p>
            ) : (
              <>
                {produtos.map((produto) => {
                  const marcado = selecionados.some((p) => p.id === produto.id);
                  // O código de quem veio do WhatsApp é um número interno, sem uso para quem atende.
                  const detalhes = [
                    produto.origem === ORIGEM_DO_WHATSAPP ? null : produto.codigo,
                    produto.marca,
                    produto.controla_estoque ? `${produto.quantidade} ${t("em estoque")}` : null,
                  ].filter(Boolean);
                  return (
                    <button
                      key={produto.id}
                      type="button"
                      aria-pressed={marcado}
                      disabled={sending || (noLimite && !marcado)}
                      onClick={() => alternar(produto)}
                      className={cn(
                        "flex w-full min-w-0 items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-50",
                        marcado && "bg-primary/10",
                      )}
                    >
                      <Miniatura url={produto.capa_url} />
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-sm font-medium break-words">{produto.nome}</p>
                        <p className="text-muted-foreground truncate text-xs">{detalhes.join(" · ")}</p>
                        {/* No celular o preço desce: ao lado, ele deixava o nome cortado. */}
                        <p className="text-sm font-semibold tabular-nums sm:hidden">
                          {formatarPrecoProduto(produto.preco_cents, produto.moeda, locale)}
                        </p>
                      </div>
                      <span className="shrink-0 max-sm:hidden text-sm font-semibold tabular-nums">
                        {formatarPrecoProduto(produto.preco_cents, produto.moeda, locale)}
                      </span>
                      <CheckCircle
                        size={18}
                        weight="fill"
                        className={cn("shrink-0 text-primary", !marcado && "invisible")}
                        aria-hidden
                      />
                    </button>
                  );
                })}
                {temMais && (
                  <div className="p-2 text-center">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={carregandoMais}
                      onClick={() => void carregarMais()}
                    >
                      {carregandoMais ? t("Carregando...") : t("Carregar mais")}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>

          {selecionados.length > 0 && (
            <p role="status" className="text-muted-foreground text-xs">
              {(selecionado ? t("1 produto escolhido") : t("{n} produtos escolhidos")).replace(
                "{n}",
                String(selecionados.length),
              )}
              {noLimite
                ? ` · ${t("O máximo por envio é {n}.").replace("{n}", String(MAXIMO_DE_PRODUTOS_POR_ENVIO))}`
                : ""}
            </p>
          )}

          {selecionados.length > 0 && !aceitaImagem && (
            <p className="text-xs text-warning-fg">
              {t("Este canal não aceita foto: vai só o texto.")}
            </p>
          )}

          {selecionados.length > 1 && (
            <div className="space-y-2 rounded-md border bg-muted/30 p-3">
              <p className="text-xs">
                {aceitaImagem
                  ? t("Cada produto vai em uma mensagem, com a foto da capa. O que não tem foto vai só com o texto.")
                  : t("Cada produto vai em uma mensagem.")}
              </p>
              <ul className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                {selecionados.map((p) => (
                  <li
                    key={p.id}
                    className="bg-background flex max-w-full min-w-0 items-center gap-1 rounded-md border py-0.5 pr-1 pl-2 text-xs"
                  >
                    <span className="truncate">{p.nome}</span>
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => alternar(p)}
                      aria-label={t("Tirar {nome}").replace("{nome}", () => p.nome)}
                      className="shrink-0 rounded-sm p-0.5 hover:bg-muted max-md:flex max-md:size-9 max-md:items-center max-md:justify-center"
                    >
                      <X size={12} aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {selecionado && (
            <div className="space-y-2.5 rounded-md border bg-muted/30 p-3">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="qtd-produto-chat" className="text-xs font-medium">
                  {t("Quantidade")}
                </Label>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 w-7 p-0 max-md:size-11"
                    onClick={() => setQuantidade((q) => Math.max(1, q - 1))}
                    aria-label={t("Diminuir quantidade")}
                  >
                    -
                  </Button>
                  <Input
                    id="qtd-produto-chat"
                    type="number"
                    min={1}
                    max={9999}
                    value={quantidade}
                    onChange={(e) => setQuantidade(Math.max(1, Number(e.target.value) || 1))}
                    className="h-7 w-16 text-center text-sm tabular-nums"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 w-7 p-0 max-md:size-11"
                    onClick={() => setQuantidade((q) => q + 1)}
                    aria-label={t("Aumentar quantidade")}
                  >
                    +
                  </Button>
                </div>
              </div>

              {aceitaImagem &&
                (selecionado.fotos.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    {t("Este produto não tem foto: vai só o texto.")}
                  </p>
                ) : selecionado.fotos.length === 1 ? (
                  <p className="text-muted-foreground text-xs">{t("Vai com a foto do produto.")}</p>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="mr-1 font-medium">{t("Fotos")}</span>
                    {OPCOES_DE_FOTO.map((opcao) => (
                      <button
                        key={opcao}
                        type="button"
                        aria-pressed={fotos === opcao}
                        onClick={() => setFotos(opcao)}
                        className={cn(
                          "rounded-md border px-2 py-0.5 max-md:min-h-11 max-md:px-3",
                          fotos === opcao
                            ? "border-primary bg-primary/10 font-medium text-primary"
                            : "text-muted-foreground",
                        )}
                      >
                        {opcao === "capa"
                          ? t("Só a capa")
                          : `${t("Todas as fotos")} (${selecionado.fotos.length})`}
                      </button>
                    ))}
                  </div>
                ))}

              <pre className="bg-background max-h-28 overflow-y-auto rounded-md border p-2 font-sans text-xs whitespace-pre-wrap wrap-anywhere">
                {mensagem}
              </pre>

              {negocioVisivel && novoValorCents !== null && (
                <div className="space-y-1.5 border-t pt-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium max-md:min-h-11">
                    <input
                      type="checkbox"
                      checked={atualizarNegocio}
                      onChange={(e) => setAtualizarNegocio(e.target.checked)}
                      className="h-3.5 w-3.5 rounded-sm"
                    />
                    <span>
                      {t("Atualizar valor do negócio")} ({negocioVisivel.title})
                    </span>
                  </label>
                  {atualizarNegocio && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pl-5 text-xs">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          aria-pressed={modoValor === "somar"}
                          onClick={() => setModoValor("somar")}
                          className={cn(
                            "rounded-md border px-2 py-0.5",
                            modoValor === "somar"
                              ? "border-primary bg-primary/10 font-medium text-primary"
                              : "text-muted-foreground",
                          )}
                        >
                          {t("Somar ao atual")}
                        </button>
                        <button
                          type="button"
                          aria-pressed={modoValor === "substituir"}
                          onClick={() => setModoValor("substituir")}
                          className={cn(
                            "rounded-md border px-2 py-0.5",
                            modoValor === "substituir"
                              ? "border-primary bg-primary/10 font-medium text-primary"
                              : "text-muted-foreground",
                          )}
                        >
                          {t("Substituir")}
                        </button>
                      </div>
                      <span className="font-semibold tabular-nums">
                        {t("Novo valor")}:{" "}
                        {formatarPrecoProduto(
                          novoValorCents,
                          selecionado.moeda,
                          locale,
                        )}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!selecionado || sending}
            onClick={() => {
              if (!mensagem) return;
              onInsertText(mensagem);
              onOpenChange(false);
            }}
          >
            {t("Inserir no campo")}
          </Button>
          <Button type="button" disabled={selecionados.length === 0 || sending} onClick={() => void enviar()}>
            {sending ? t("Enviando...") : t("Enviar no chat")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A capa do produto, ou o lugar dela quando não há foto (ou a foto não abriu). */
function Miniatura({ url }: { url?: string | null }) {
  const [quebrou, setQuebrou] = useState(false);
  if (!url || quebrou) {
    return (
      <span className="flex size-11 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
        <ImageSquare size={18} aria-hidden />
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- URL assinada de bucket privado
    <img
      src={url}
      alt=""
      loading="lazy"
      onError={() => setQuebrou(true)}
      className="size-11 shrink-0 rounded-md border object-cover"
    />
  );
}

function LinhaDoResultado({ desfecho: d }: { desfecho: DesfechoDoProduto }) {
  const t = useT();
  const certo = saiuInteiro(d);
  const titulo =
    d.situacao === "enviado"
      ? d.na_fila
        ? t("Na fila")
        : t("Enviado")
      : d.situacao === "parcial"
        ? t("Enviado em parte")
        : d.situacao === "incerto"
          ? t("Sem confirmação")
          : t("Não enviado");
  const faltouFoto = () =>
    t("O texto foi, mas faltou foto: saíram {n} de {total}.")
      .replace("{n}", String(d.fotos_enviadas))
      .replace("{total}", String(d.fotos_previstas));
  const detalhe = d.na_fila
    ? t("O número está desconectado. A mensagem sai quando ele reconectar.")
    : d.situacao === "incerto"
      ? t("Pode ter chegado ao cliente. Confira a conversa antes de mandar de novo.")
      : d.situacao === "parcial"
        ? d.motivo === "tempo"
          ? faltouFoto()
          : t("Uma parte já chegou ao cliente. Confira a conversa antes de mandar de novo.")
        : d.situacao === "enviado"
          ? certo
            ? null
            : faltouFoto()
          : d.motivo === "tempo"
            ? t("O envio demorou demais e parou antes deste.")
            : d.motivo === "interrompido"
              ? t("Não foi tentado, porque o anterior falhou.")
              : (d.mensagem ?? t("O canal recusou o envio. O motivo aparece na mensagem, na conversa."));
  const Icone = certo ? CheckCircle : Warning;
  return (
    <li className="flex min-w-0 items-start gap-2 px-3 py-2.5 text-sm">
      <Icone
        size={18}
        weight="fill"
        className={cn("mt-0.5 shrink-0", certo ? "text-success-fg" : "text-warning-fg")}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium break-words">{d.nome}</p>
        <p className="text-muted-foreground text-xs">
          {titulo}
          {detalhe ? ` · ${detalhe}` : ""}
        </p>
      </div>
    </li>
  );
}
