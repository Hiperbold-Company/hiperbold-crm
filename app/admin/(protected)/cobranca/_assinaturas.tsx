"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

import { CopiarLinkDePagamento } from "@/components/admin/cobranca/CopiarLinkDePagamento";
import { NomeComAvatar, SeloDeEstado, type TomDoSelo } from "@/components/admin/redesign/PartesDaLista";
import { PlataformaBusca, PlataformaVazio } from "@/components/redesign/PlataformaTela";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useT } from "@/hooks/i18n/useT";
import { ROTULO_DO_ERRO, ROTULO_DO_ESTADO } from "@/lib/cobranca/rotulos";
import type { ErroDeLeitura, EstadoDaAssinatura } from "@/lib/cobranca/vocabulario";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { formatCents } from "@/lib/money";

/** Uma assinatura como a lista a desenha: só dado serializável, montado em page.tsx. */
export interface LinhaDaAssinatura {
  id: string;
  empresa: string;
  plano: string;
  planoAgendado: string | null;
  valorCents: number | null;
  moeda: string;
  intervalo: "mes" | "ano" | null;
  estado: EstadoDaAssinatura;
  trialAte: string | null;
  proximoVencimento: string | null;
  vencidaDesde: string | null;
  provedor: "stripe" | "asaas" | null;
  problema: ErroDeLeitura | null;
  leituraAtrasada: boolean;
  linkDePagamento: string | null;
}

const ESTADOS: EstadoDaAssinatura[] = ["ativa", "trial", "em_atraso", "cancelada"];
const TOM: Record<EstadoDaAssinatura, TomDoSelo> = {
  ativa: "sucesso",
  trial: "info",
  em_atraso: "erro",
  cancelada: "neutro",
};
const MEIO = { stripe: "Stripe", asaas: "Asaas" } as const;
const DIA_MS = 86_400_000;

function normalizar(texto: string): string {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Aba "Clientes" da cobrança com o redesign ligado (v49, PlatCobranca): lista de assinaturas com busca e chips. */
export function AssinaturasDaCobranca({ linhas }: { linhas: LinhaDaAssinatura[] }) {
  const t = useT();
  const idioma = useIdioma();
  const [busca, setBusca] = useState("");
  const [chip, setChip] = useState<string>("todos");
  const agora = useMemo(() => new Date(), []);
  const data = useMemo(() => new Intl.DateTimeFormat(idioma, { dateStyle: "short" }), [idioma]);
  const quando = (v: string | null) => (v ? data.format(new Date(v)) : "—");

  if (linhas.length === 0) {
    return (
      <div data-rd-plataforma="tabela">
        <PlataformaVazio>{t("Nenhuma empresa paga ainda. Atribua um plano no painel da empresa, em Tenants.")}</PlataformaVazio>
      </div>
    );
  }

  const termo = normalizar(busca.trim());
  const visiveis = linhas.filter(
    (l) =>
      (chip === "todos" || l.estado === chip) &&
      (termo === "" || normalizar(l.empresa).includes(termo) || normalizar(l.plano).includes(termo)),
  );

  const proxima = (l: LinhaDaAssinatura) => {
    if (l.estado === "em_atraso") {
      if (!l.vencidaDesde) return <span className="text-error-fg">{t("Em atraso")}</span>;
      const dias = Math.max(1, Math.floor((agora.getTime() - new Date(l.vencidaDesde).getTime()) / DIA_MS));
      return (
        <span className="text-error-fg">
          {dias === 1 ? t("Vencida há 1 dia") : t("Vencida há {n} dias").replace("{n}", String(dias))}
        </span>
      );
    }
    if (l.estado === "trial") return t("Teste até {data}").replace("{data}", quando(l.trialAte));
    if (l.estado === "cancelada") return t("Sem próxima");
    return quando(l.proximoVencimento);
  };

  return (
    <div className="space-y-4">
      <PlataformaBusca
        placeholder={t("Buscar por empresa ou plano")}
        valor={busca}
        onChange={setBusca}
        chips={[
          { id: "todos", rotulo: t("Todos"), contagem: linhas.length },
          ...ESTADOS.map((e) => ({
            id: e,
            rotulo: t(ROTULO_DO_ESTADO[e]),
            contagem: linhas.filter((l) => l.estado === e).length,
          })),
        ]}
        ativo={chip}
        onChip={setChip}
        contador={t("{n} de {total} assinaturas").replace("{n}", String(visiveis.length)).replace("{total}", String(linhas.length))}
      />
      <div data-rd-plataforma="tabela">
        {visiveis.length === 0 ? (
          <PlataformaVazio>{t("Nenhuma assinatura com esse filtro.")}</PlataformaVazio>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Empresa")}</TableHead>
                <TableHead>{t("Plano")}</TableHead>
                <TableHead className="text-right">{t("Valor")}</TableHead>
                <TableHead>{t("Próxima cobrança")}</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead>{t("Meio")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("Ações")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visiveis.map((l) => (
                <TableRow key={l.id}>
                  <TableCell>
                    <Link href={`/admin/tenants/${l.id}`}>
                      <NomeComAvatar nome={l.empresa} />
                    </Link>
                  </TableCell>
                  <TableCell>{l.planoAgendado ? `${l.plano} → ${l.planoAgendado}` : l.plano}</TableCell>
                  <TableCell className="text-right">
                    {l.valorCents === null
                      ? "—"
                      : `${formatCents(l.valorCents, l.moeda)}${l.intervalo ? t(l.intervalo === "ano" ? "/ano" : "/mês") : ""}`}
                  </TableCell>
                  <TableCell>{proxima(l)}</TableCell>
                  <TableCell>
                    <SeloDeEstado tom={TOM[l.estado]}>{t(ROTULO_DO_ESTADO[l.estado])}</SeloDeEstado>
                    {l.problema ? <div className="text-xs text-error-fg">{t(ROTULO_DO_ERRO[l.problema])}</div> : null}
                    {l.leituraAtrasada ? <div className="text-xs text-error-fg">{t("Leitura atrasada")}</div> : null}
                  </TableCell>
                  <TableCell>{l.provedor ? MEIO[l.provedor] : "—"}</TableCell>
                  <TableCell>{l.linkDePagamento ? <CopiarLinkDePagamento link={l.linkDePagamento} /> : null}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </div>
  );
}
