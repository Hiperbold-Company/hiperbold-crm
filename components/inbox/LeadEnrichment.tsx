"use client";

import { useState } from "react";
import Link from "next/link";
import { useT } from "@/hooks/i18n/useT";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AuditoriaDoSite } from "@/components/prospecting/AuditoriaDoSite";
import { safePublicLink, type ProspectEnrichment } from "@/lib/prospecting/schema";
import { ArrowsClockwise, Buildings, CircleNotch } from "@/lib/ui/icons";
import { estadoDaTela, minutosDeEspera, type ErroDaBusca } from "@/components/inbox/enriquecimento/estadoDaTela";
import type { StatusDoEnriquecimento } from "@/lib/enriquecimento/regras";

/** O dado da empresa como a tela o recebe: o da Prospecção, mais o que a busca nova traz. */
export type DadoDaEmpresaNaTela = ProspectEnrichment & {
  collected_at: string;
  fonte?: "site" | "busca";
  coletado_em?: string;
  descricao?: string | null;
  setor?: string | null;
  cidade?: string | null;
  telefone?: string | null;
  parcial?: boolean;
};

const ERRO_GENERICO: ErroDaBusca = { codigo: "falhou" };

type Tom = "neutro" | "info" | "alerta" | "erro";

const CLASSE_DO_TOM: Record<Tom, string> = {
  neutro: "border bg-muted",
  info: "bg-primary/10",
  alerta: "bg-warning-bg",
  erro: "bg-destructive/10",
};

function Descricao({ texto }: { texto: string }) {
  const t = useT();
  const [aberta, setAberta] = useState(false);
  return (
    <div>
      <p
        data-testid="enriquecimento-descricao"
        className={`break-words ${aberta ? "" : "line-clamp-4"}`}
      >
        {texto}
      </p>
      {texto.length > 160 && (
        <button
          type="button"
          className="mt-1 text-primary underline underline-offset-2"
          aria-expanded={aberta}
          onClick={() => setAberta((v) => !v)}
        >
          {aberta ? t("Ver menos") : t("Ver mais")}
        </button>
      )}
    </div>
  );
}

function BusinessLink({ value, label }: { value: string | null; label?: string }) {
  const href = safePublicLink(value);
  if (!href) return null;
  const host = new URL(href).hostname.replace(/^www\./, "");
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="block break-all underline underline-offset-2"
    >
      {label ?? host}
    </a>
  );
}

export function LeadEnrichment({
  data,
  loading,
  error,
  onRetry,
  sobrescritaVocabulario,
  status = null,
  buscando = false,
  erroDaBusca = null,
  onBuscar,
  onAtualizar,
  podeConfigurarChave = false,
  onPreencherEmpresa,
  onde = "lateral",
}: {
  data: DadoDaEmpresaNaTela | null;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  sobrescritaVocabulario?: Record<string, string> | null;
  status?: StatusDoEnriquecimento | null;
  buscando?: boolean;
  erroDaBusca?: ErroDaBusca | null;
  onBuscar?: () => void;
  onAtualizar?: () => void;
  podeConfigurarChave?: boolean;
  onPreencherEmpresa?: () => void;
  onde?: "lateral" | "ficha";
}) {
  const t = useT();
  const rd = useMarcaDoChat();
  const locale = useLocaleDeData();
  // Hora em que a tela abriu: o botão do "não encontrado" destrava passada a data.
  const [agora] = useState(() => Date.now());
  const estado = estadoDaTela({
    anonimizado: false,
    carregando: loading,
    erroAoCarregar: error,
    enrichment: data,
    status,
    buscando,
    erroDaBusca,
  });
  const comMarcas = rd("empresa-aviso") !== undefined;
  const dia = (iso: string | null | undefined) => {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : format(d, "P", { locale });
  };
  const dataEHora = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : format(d, "P p", { locale });
  };
  const aPartirDe = (iso: string | null) =>
    iso ? t("Nova busca a partir de {data}.").replace("{data}", dia(iso)) : t("Nova busca em breve.");

  const botaoBuscar = (ocupado: boolean, travado = false) => (
    <Button
      size="sm"
      variant="outline"
      data-testid="btn-buscar-dados-da-empresa"
      data-rd-chat={rd("empresa-buscar")}
      disabled={ocupado || travado}
      onClick={onBuscar}
    >
      {ocupado ? (
        <CircleNotch size={14} className="animate-spin" aria-hidden="true" />
      ) : (
        <Buildings size={14} aria-hidden="true" />
      )}
      {ocupado ? t("Buscando…") : t("Buscar dados da empresa")}
    </Button>
  );

  const linkDaChave = podeConfigurarChave ? (
    <Link
      data-testid="link-configurar-prospeccao"
      data-rd-chat={rd("empresa-aviso-acao")}
      href="/app/prospecting"
      className="mt-1 block underline underline-offset-2"
    >
      {t("Configurar a chave em CRM › Prospecção")}
    </Link>
  ) : null;

  const aviso = (tom: Tom, texto: string, acao?: React.ReactNode) => (
    <div
      data-testid="enriquecimento-aviso"
      data-rd-chat={rd("empresa-aviso")}
      data-tom={comMarcas ? tom : undefined}
      className={`mt-3 rounded-md p-2 text-xs ${CLASSE_DO_TOM[tom]}`}
    >
      <p>{texto}</p>
      {acao}
    </div>
  );

  const botaoDeNovo = (aoClicar?: () => void) => (
    <Button
      size="sm"
      variant="outline"
      className="mt-2"
      data-testid="btn-tentar-busca-de-novo"
      data-rd-chat={rd("empresa-aviso-acao")}
      onClick={aoClicar}
    >
      {t("Tentar novamente")}
    </Button>
  );

  /** Limite por hora: com o prazo da rota diz os minutos; sem ele, "mais tarde". */
  const textoLimiteHora = (minutos: number | null) =>
    minutos === null
      ? t("Muitas buscas na última hora. Tente de novo mais tarde.")
      : t("Muitas buscas na última hora. Tente de novo em {n} min.").replace("{n}", String(minutos));

  /** O aviso de um erro de busca: o texto e a ação dependem do código. */
  const avisoDoErro = (erro: ErroDaBusca, aoTentar?: () => void) => {
    if (erro.codigo === "limite_org") return aviso("alerta", t("A empresa atingiu o limite de buscas de hoje. Tente amanhã."));
    if (erro.codigo === "limite_hora") return aviso("alerta", textoLimiteHora(minutosDeEspera(erro)));
    if (erro.codigo === "limite_contato") return aviso("alerta", aPartirDe(erro.proxima_busca_em ?? null));
    return aviso("erro", t("Não foi possível buscar agora."), botaoDeNovo(aoTentar));
  };

  const semComoBuscar = (motivo: "sem_email_corporativo_nem_empresa" | "sem_chave_e_sem_email" | null) =>
    motivo === "sem_chave_e_sem_email"
      ? aviso(
          "neutro",
          t("Não há como buscar: sem e-mail de empresa e sem a chave de busca configurada em CRM › Prospecção."),
          linkDaChave,
        )
      : aviso(
          "neutro",
          t("Não há como buscar: o contato não tem e-mail de empresa nem o campo Empresa preenchido."),
          onPreencherEmpresa ? (
            <Button
              size="sm"
              variant="link"
              className="mt-1 h-auto p-0"
              data-testid="btn-preencher-empresa"
              data-rd-chat={rd("empresa-aviso-acao")}
              onClick={onPreencherEmpresa}
            >
              {t("Preencher Empresa")}
            </Button>
          ) : null,
        );

  if (estado.tipo === "oculto") return null;
  return (
    // Sem caixa (patch 2.10.x, nos dois visuais): a lateral já separa as
    // seções por linha, e a borda arredondada aqui era caixa dentro de caixa.
    <section
      data-testid="inbox-enrichment"
      data-onde={onde}
      data-rd-chat={rd("empresa")}
      aria-live="polite"
      className="min-w-0 text-xs"
    >
      <h3 className="font-semibold text-text">{t("Sobre a empresa")}</h3>
      {estado.tipo === "erro_ao_carregar" ? (
        <div className="mt-2 space-y-2">
          <p className="text-muted-foreground">
            {t("Não foi possível carregar o enriquecimento.")}
          </p>
          <Button size="sm" variant="outline" onClick={onRetry}>
            {t("Tentar novamente")}
          </Button>
        </div>
      ) : estado.tipo === "carregando" ? (
        <Skeleton className="mt-2 h-20 w-full" />
      ) : estado.tipo !== "resultado" && !onBuscar ? (
        <p className="mt-2 text-muted-foreground">
          {t("Sem dados de enriquecimento para este contato.")}
        </p>
      ) : estado.tipo === "vazio" ? (
        <div className="mt-2">
          <p data-rd-chat={rd("empresa-vazio")} className="text-muted-foreground">
            {t("Busque setor, site, endereço e redes desta empresa pelo e-mail corporativo ou pelo campo Empresa.")}
          </p>
          <div className="mt-2">{botaoBuscar(false)}</div>
        </div>
      ) : estado.tipo === "buscando" ? (
        <div className="mt-2">
          {botaoBuscar(true)}
          <div data-testid="enriquecimento-buscando" data-rd-chat={rd("empresa-carregando")} className="mt-3 space-y-2">
            <Skeleton className="h-3 w-4/5" />
            <Skeleton className="h-3 w-3/5" />
            <Skeleton className="h-3 w-[70%]" />
            <p className="text-muted-foreground">{t("Pode levar até 1 minuto.")}</p>
          </div>
        </div>
      ) : estado.tipo === "sem_como_buscar" ? (
        semComoBuscar(estado.motivo)
      ) : estado.tipo === "limite_org" ? (
        aviso("alerta", t("A empresa atingiu o limite de buscas de hoje. Tente amanhã."))
      ) : estado.tipo === "limite_hora" ? (
        aviso(
          "alerta",
          textoLimiteHora(estado.minutos),
          <div className="mt-2">{botaoBuscar(false)}</div>,
        )
      ) : estado.tipo === "limite_contato" ? (
        aviso("alerta", aPartirDe(estado.proxima_busca_em))
      ) : estado.tipo === "nao_encontrado" ? (
        aviso(
          "neutro",
          `${t("Não encontramos dados da empresa.")} ${t("Você pode tentar de novo em")} ${dataEHora(estado.proxima_busca_em)}.`,
          <div className="mt-2">{botaoBuscar(false, Date.parse(estado.proxima_busca_em) > agora)}</div>,
        )
      ) : estado.tipo === "erro_da_busca" ? (
        avisoDoErro(ERRO_GENERICO, onBuscar)
      ) : data ? (
        <div className="mt-3 space-y-3">
          <div className={`space-y-3 ${estado.atualizando ? "opacity-60" : ""}`}>
          <div>
            <p className="font-medium break-words">{data.name}</p>
            {data.category && <p className="mt-1 text-muted-foreground">{data.category}</p>}
            {(data.setor || data.cidade) && (
              <p className="mt-1 text-muted-foreground">
                {[data.setor, data.cidade].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>
          {data.descricao && <Descricao texto={data.descricao} />}
          {data.telefone && (
            <div>
              <h4 className="text-muted-foreground">{t("Telefone")}</h4>
              <p className="mt-1 break-words">{data.telefone}</p>
            </div>
          )}
          {data.address && (
            <div>
              <h4 className="text-muted-foreground">{t("Endereço")}</h4>
              <p className="mt-1 break-words">{data.address}</p>
            </div>
          )}
          {(data.rating !== null || data.reviews !== null) && (
            <div>
              <h4 className="text-muted-foreground">{t("Avaliações no Google")}</h4>
              <p className="mt-1">
                {data.rating !== null && <span>{data.rating} / 5</span>}
                {data.rating !== null && data.reviews !== null && " · "}
                {data.reviews !== null && (
                  <span>
                    {data.reviews} {t("avaliações")}
                  </span>
                )}
              </p>
            </div>
          )}
          {safePublicLink(data.website) && (
            <div>
              <h4 className="mb-1 text-muted-foreground">{t("Site")}</h4>
              <BusinessLink value={data.website} />
            </div>
          )}
          {data.emails.length > 0 && (
            <div>
              <h4 className="mb-1 text-muted-foreground">{t("E-mails comerciais")}</h4>
              {Array.from(new Set(data.emails)).map((email) => (
                <p className="break-all" key={email}>
                  {email}
                </p>
              ))}
            </div>
          )}
          {data.socials.some((url) => safePublicLink(url)) && (
            <div>
              <h4 className="mb-1 text-muted-foreground">{t("Redes sociais")}</h4>
              {Array.from(new Set(data.socials)).map((url) => (
                <BusinessLink
                  key={url}
                  value={url}
                  label={
                    safePublicLink(url)
                      ? new URL(url).hostname.replace(/^www\./, "") +
                        new URL(url).pathname.replace(/\/$/, "")
                      : undefined
                  }
                />
              ))}
            </div>
          )}
          {data.site && (
            <AuditoriaDoSite
              site={data.site}
              nota={data.rating}
              numAvaliacoes={data.reviews}
              temInstagram={/instagram/i.test(data.socials.join(","))}
              ofertas={["site"]}
              nicho={data.category ?? ""}
              status=""
              sobrescritaVocabulario={sobrescritaVocabulario ?? null}
            />
          )}
          </div>
          <div className="space-y-1 text-muted-foreground">
            <div
              data-testid="enriquecimento-rodape"
              data-rd-chat={rd("empresa-rodape")}
              className="flex flex-wrap items-center justify-between gap-2 border-t pt-2"
            >
              <span data-rd-chat={rd("empresa-fonte")}>
                {(dia(estado.coletado_em)
                  ? t("Coletado em {data}").replace("{data}", dia(estado.coletado_em))
                  : t("Coletado")) +
                  " · " +
                  (estado.fonte === "site" ? t("pelo site da empresa") : t("pela pesquisa de empresas"))}
              </span>
              {estado.atualizando ? (
                <span className="inline-flex items-center gap-1">
                  <CircleNotch size={12} className="animate-spin" aria-hidden="true" />
                  {t("Atualizando…")}
                </span>
              ) : estado.podeAtualizar ? (
                <Button
                  size="sm"
                  variant="link"
                  className="h-auto p-0 text-xs"
                  data-testid="btn-atualizar-enriquecimento"
                  data-rd-chat={rd("empresa-atualizar")}
                  onClick={onAtualizar}
                >
                  <ArrowsClockwise size={12} aria-hidden="true" />
                  {t("Atualizar")}
                </Button>
              ) : estado.proxima_busca_em ? (
                <span>{aPartirDe(estado.proxima_busca_em)}</span>
              ) : null}
            </div>
            <BusinessLink value={data.maps_url} label={t("Ver no Google Maps")} />
            <p>{t("Dados públicos; podem ter mudado.")}</p>
          </div>
          {estado.erroAoAtualizar
            ? avisoDoErro(estado.erroAoAtualizar, onAtualizar)
            : estado.parcial
              ? aviso(
                  "info",
                  t("Buscamos só pelo site do e-mail. Para buscar também pelo nome da empresa, configure a chave em CRM › Prospecção."),
                  podeConfigurarChave ? (
                    linkDaChave
                  ) : (
                    <p className="mt-1">{t("Peça a um administrador para configurar a chave em CRM › Prospecção.")}</p>
                  ),
                )
              : null}
        </div>
      ) : null}
    </section>
  );
}
