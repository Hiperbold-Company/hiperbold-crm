"use client";

import type { ReactNode } from "react";

import { AnuncioCard } from "@/components/inbox/AnuncioCard";
import { useT } from "@/hooks/i18n/useT";
import { useOrigemDoNegocio } from "@/hooks/leads/useOrigemDoNegocio";
import type {
  OrigemDoNegocio as Origem,
  ProcedenciaDaOrigem,
  RastreioDaOrigem,
} from "@/lib/leads/bloco-de-origem";

/** Nome de marca não se traduz: fica fora do `t()`. */
const NOME_DA_REDE = { facebook: "Facebook", instagram: "Instagram" } as const;

/**
 * Uma linha do bloco, ou nada. Campo vazio não aparece: uma coluna de
 * travessões leria como cadastro quebrado, não como "não veio por aqui".
 */
function Linha({ rotulo, children }: { rotulo: ReactNode; children: ReactNode }) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <div className="flex gap-2 text-xs">
      <dt className="w-28 shrink-0 text-text-muted">{rotulo}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}

/** Nome com o id ao lado; só o id quando não há nome. */
function NomeEId({ nome, id }: { nome: string | null; id: string | null }) {
  if (!nome && !id) return null;
  return (
    <>
      {nome}
      {id && <span className={nome ? "ml-1 font-mono text-2xs text-text-muted" : "font-mono"}>{nome ? `(${id})` : id}</span>}
    </>
  );
}

function SeloDoContato({ de }: { de: ProcedenciaDaOrigem }) {
  const t = useT();
  if (de !== "contato") return null;
  return (
    <span
      data-testid="origem-do-contato"
      title={t("Este negócio não tem origem própria registrada: estes dados são de quando a pessoa chegou pela primeira vez.")}
      className="rounded-sm bg-muted px-1.5 py-0.5 text-2xs font-medium text-text-muted"
    >
      {t("Do contato")}
    </span>
  );
}

/**
 * Um grupo de rastreamento (UTMs, cliques, página). Com último e primeiro toque
 * diferentes, o bloco desenha dois, cada um com o seu rótulo; com um só, nenhum
 * rótulo — não há o que distinguir.
 */
function Rastreio({
  r,
  rotulo,
  toque,
}: {
  r: RastreioDaOrigem;
  rotulo: string | null;
  toque: "ultimo" | "primeiro";
}) {
  const t = useT();
  return (
    <div
      className={toque === "primeiro" ? "space-y-2 border-t border-border pt-2 opacity-80" : "space-y-2"}
      data-origem-grupo="rastreio"
      data-origem-de={r.de}
      data-origem-toque={toque}
    >
      {rotulo && (
        <p className="text-2xs font-semibold uppercase tracking-wide text-text-muted" data-testid={`origem-rotulo-${toque}`}>
          {rotulo}
        </p>
      )}
      <SeloDoContato de={r.de} />
      <dl className="space-y-1">
        <Linha rotulo="utm_source">{r.utm_source}</Linha>
        <Linha rotulo="utm_medium">{r.utm_medium}</Linha>
        <Linha rotulo="utm_campaign">{r.utm_campaign}</Linha>
        <Linha rotulo="utm_content">{r.utm_content}</Linha>
        <Linha rotulo="utm_term">{r.utm_term}</Linha>
        <Linha rotulo="fbclid">{r.fbclid && <span className="font-mono text-2xs">{r.fbclid}</span>}</Linha>
        <Linha rotulo="gclid">{r.gclid && <span className="font-mono text-2xs">{r.gclid}</span>}</Linha>
        <Linha rotulo={t("Página de captura")}>
          {r.pagina && (
            <a href={r.pagina} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
              {r.pagina}
            </a>
          )}
        </Linha>
      </dl>
    </div>
  );
}

/**
 * O conteúdo do bloco "Origem", só de leitura — separado do pedido à rede para
 * o teste desenhar os três estados (completo, só UTMs, vazio) sem servidor.
 */
export function BlocoDeOrigem({ origem }: { origem: Origem }) {
  const t = useT();

  if (origem.vazio) {
    return (
      <p className="text-xs text-text-muted" data-testid="origem-vazia">
        {t("Origem não registrada")}
      </p>
    );
  }

  const a = origem.anuncio;
  const r = origem.rastreio;

  return (
    <div className="space-y-3" data-testid="origem-do-negocio">
      {a && (
        <div className="space-y-2" data-origem-grupo="anuncio" data-origem-de={a.de}>
          <SeloDoContato de={a.de} />
          {(a.titulo || a.texto || a.url || a.miniatura) && (
            <AnuncioCard anuncio={{ titulo: a.titulo, texto: a.texto, url: a.url, miniatura: a.miniatura }} />
          )}
          <dl className="space-y-1">
            <Linha rotulo={t("Anúncio")}>
              {a.ad_nome || a.ad_id ? <NomeEId nome={a.ad_nome} id={a.ad_id} /> : null}
            </Linha>
            <Linha rotulo={t("Conjunto")}>
              {a.conjunto_nome || a.conjunto_id ? <NomeEId nome={a.conjunto_nome} id={a.conjunto_id} /> : null}
            </Linha>
            <Linha rotulo={t("Campanha")}>
              {a.campanha_nome || a.campanha_id ? <NomeEId nome={a.campanha_nome} id={a.campanha_id} /> : null}
            </Linha>
            <Linha rotulo={t("Rede")}>{a.rede ? NOME_DA_REDE[a.rede] : null}</Linha>
            <Linha rotulo={t("Mídia")}>
              {a.midia === "video" ? t("Vídeo") : a.midia === "image" ? t("Imagem") : null}
            </Linha>
            <Linha rotulo="ctwa_clid">
              {a.ctwa_clid && <span className="font-mono text-2xs">{a.ctwa_clid}</span>}
            </Linha>
          </dl>
        </div>
      )}
      {r && (
        <Rastreio r={r} rotulo={origem.primeiro_rastreio ? t("Mais recente") : null} toque="ultimo" />
      )}
      {r && origem.primeiro_rastreio && (
        <Rastreio r={origem.primeiro_rastreio} rotulo={t("Primeiro contato")} toque="primeiro" />
      )}
    </div>
  );
}

/** O bloco "Origem" do dossiê: pede a origem do negócio e desenha. */
export function OrigemDoNegocio({ leadId }: { leadId: string | null }) {
  const t = useT();
  const q = useOrigemDoNegocio(leadId);
  if (q.isLoading) return <p className="text-xs text-text-muted">{t("Carregando…")}</p>;
  if (q.isError || !q.data) return <p className="text-xs text-text-muted">{t("Não foi possível carregar.")}</p>;
  return <BlocoDeOrigem origem={q.data} />;
}
