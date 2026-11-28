"use client";
/**
 * Extensões da instalação no padrão lista do v49 (só com o redesign ligado; a
 * página de servidor decide). Os dados já vêm lidos e formatados pela página:
 * esta peça só filtra o que chegou (busca e chips) e desenha. Nenhum dado novo.
 */
import Link from "next/link";
import { useState } from "react";

import { useT } from "@/hooks/i18n/useT";

import { iniciaisDe, PlataformaBusca, PlataformaTela, PlataformaVazio } from "./PlataformaTela";

export interface CatalogoDaLista {
  id: string;
  origin: string;
  revision: string;
  admitidoEm: string;
  digest: string;
}

export interface InstaladaDaLista {
  id: string;
  publisher: string;
  name: string;
  version: string;
  instaladaEm: string;
  ligadas: number;
  total: number;
}

export function ExtensoesDaInstalacao({
  titulo,
  descricao,
  catalogos,
  instaladas,
}: {
  titulo: string;
  descricao: string;
  catalogos: CatalogoDaLista[];
  instaladas: InstaladaDaLista[];
}) {
  const t = useT();
  const [busca, setBusca] = useState("");
  const [chip, setChip] = useState("todas");

  const emUso = (e: InstaladaDaLista) => e.ligadas > 0;
  const q = busca.trim().toLowerCase();
  const visiveis = instaladas.filter(
    (e) =>
      (chip === "todas" || (chip === "uso" ? emUso(e) : !emUso(e))) &&
      (!q || `${e.publisher}/${e.name}`.toLowerCase().includes(q)),
  );
  const usadas = instaladas.filter(emUso).length;

  return (
    <div data-testid="tela-extensoes-da-instalacao">
      <PlataformaTela
        titulo={titulo}
        subtitulo={descricao}
        kpis={[
          { rotulo: t("Instaladas neste servidor"), valor: String(instaladas.length) },
          { rotulo: t("Em uso"), valor: String(usadas) },
          { rotulo: t("De onde vêm as extensões"), valor: String(catalogos.length) },
        ]}
        barra={
          <PlataformaBusca
            placeholder={t("Buscar por extensão")}
            valor={busca}
            onChange={setBusca}
            chips={[
              { id: "todas", rotulo: t("Todos"), contagem: instaladas.length },
              { id: "uso", rotulo: t("Em uso"), contagem: usadas },
              { id: "parada", rotulo: t("Sem uso"), contagem: instaladas.length - usadas },
            ]}
            ativo={chip}
            onChip={setChip}
            contador={`${visiveis.length} ${t("de")} ${instaladas.length} ${t("extensões")}`}
          />
        }
      >
        <section aria-label={t("Instaladas neste servidor")}>
          <h2 className="m-0 mb-2 text-base font-semibold">{t("Instaladas neste servidor")}</h2>
          <div data-rd-plataforma="tabela">
            {instaladas.length === 0 ? (
              <PlataformaVazio>
                <span data-testid="extensoes-sem-instalacao">{t("Nenhuma extensão instalada ainda.")}</span>
              </PlataformaVazio>
            ) : (
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr>
                    <th scope="col">{t("Extensão")}</th>
                    <th scope="col">{t("Empresas")}</th>
                    <th scope="col">{t("instalada em")}</th>
                  </tr>
                </thead>
                <tbody>
                  {visiveis.map((e) => (
                    <tr key={e.id} data-testid={`extensao-${e.publisher}-${e.name}`}>
                      <td>
                        <span data-rd-plataforma="nome">
                          <span data-rd-plataforma="avatar" aria-hidden="true">
                            {iniciaisDe(e.name)}
                          </span>
                          <span>
                            {e.publisher}/{e.name}{" "}
                            <span className="font-normal text-text-muted">v{e.version}</span>
                          </span>
                        </span>
                      </td>
                      <td>
                        <span data-rd-plataforma="selo-estado" data-tom={e.ligadas > 0 ? "ok" : "neutro"}>
                          {e.total === 0
                            ? t("Nenhuma empresa usa esta extensão")
                            : `${e.ligadas} ${t("de")} ${e.total} ${t("empresa(s) com ela ligada")}`}
                        </span>
                      </td>
                      <td className="text-text-muted">{e.instaladaEm}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {instaladas.length > 0 && visiveis.length === 0 ? (
              <PlataformaVazio>{t("Nenhum resultado")}</PlataformaVazio>
            ) : null}
          </div>
        </section>

        <section aria-label={t("De onde vêm as extensões")}>
          <h2 className="m-0 mb-1 text-base font-semibold">{t("De onde vêm as extensões")}</h2>
          <p className="m-0 mb-2 text-sm text-text-muted">
            {t("O catálogo admitido neste servidor. É a origem que o instalador aceita.")}
          </p>
          <div data-rd-plataforma="tabela">
            {catalogos.length === 0 ? (
              <PlataformaVazio>
                <span data-testid="extensoes-sem-catalogo">
                  {t("Nenhum catálogo admitido ainda — enquanto não houver, não há extensão para instalar.")}
                </span>
              </PlataformaVazio>
            ) : (
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr>
                    <th scope="col">{t("Origem")}</th>
                    <th scope="col">{t("Revisão")}</th>
                    <th scope="col">{t("admitido em")}</th>
                    <th scope="col">{t("impressão digital")}</th>
                  </tr>
                </thead>
                <tbody>
                  {catalogos.map((c) => (
                    <tr key={c.id} data-testid={`catalogo-${c.id}`}>
                      <td className="break-all font-semibold">{c.origin}</td>
                      <td>{c.revision}</td>
                      <td className="text-text-muted">{c.admitidoEm}</td>
                      <td className="font-mono text-xs text-text-muted">{c.digest}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <p className="m-0 text-sm text-text-muted">
          {t("Para instalar ou configurar uma extensão, entre na empresa:")}{" "}
          <Link
            href="/app/extensions"
            data-testid="ponteiro-extensoes-da-empresa"
            className="font-medium text-text underline underline-offset-4"
          >
            {t("Extensões da empresa →")}
          </Link>
        </p>
      </PlataformaTela>
    </div>
  );
}
