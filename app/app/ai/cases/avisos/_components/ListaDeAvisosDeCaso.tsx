"use client";
/**
 * IA › Casos › Aviso no WhatsApp, no padrão lista do v49 (`AvisoCasos.dc.html`).
 *
 * Só é montada com o redesign ligado (a página decide). As linhas são os DOIS
 * avisos que a configuração de verdade tem — o de caso e o de transferência —,
 * e o que cada linha mostra vem de `config_aviso_de_caso` e do interruptor das
 * transferências. O formulário, os alertas, o teste e os últimos avisos seguem
 * logo abaixo da tabela, os mesmos de sempre.
 *
 * "Avisos no mês" conta as entregas `enviado` do mês corrente (fuso da empresa)
 * e é do aviso INTEIRO: a tabela de entregas não separa por regra, então o
 * número fica no cabeçalho, rotulado como "todos os avisos", e não por linha.
 * Fora, por falta de dado: "pessoas recebendo" e regras de aviso por tipo de caso.
 */
import { AvatarIniciais } from "@/components/redesign/AvatarIniciais";
import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { SeloDeStatus, type TomDoSelo } from "@/components/redesign/SeloDeStatus";
import { useAvisoDeCaso } from "@/hooks/ai/useAvisoDeCaso";
import { useT } from "@/hooks/i18n/useT";

import { AvisoDeTransferencia } from "./AvisoDeTransferencia";
import { AvisoNoWhatsApp } from "./AvisoNoWhatsApp";

type Estado = "ligado" | "desligado";

interface LinhaDeAviso {
  id: "caso" | "transferencia";
  titulo: string;
  detalhe: string;
  estado: Estado;
  configurado: boolean;
}

export function ListaDeAvisosDeCaso({ transferenciasLigadas }: { transferenciasLigadas: boolean }) {
  const t = useT();
  const { data: estado } = useAvisoDeCaso();
  const config = estado?.config ?? null;
  const ligadoDeCaso = config?.ligado === true;

  const linhas: LinhaDeAviso[] = [
    {
      id: "caso",
      titulo: t("Aviso de caso"),
      detalhe: t("Quando o assistente abre um caso"),
      estado: ligadoDeCaso ? "ligado" : "desligado",
      configurado: config !== null,
    },
    {
      id: "transferencia",
      titulo: t("Aviso de transferência"),
      detalhe: t("Quando o assistente passa o cliente a uma pessoa"),
      estado: ligadoDeCaso && transferenciasLigadas ? "ligado" : "desligado",
      configurado: config !== null,
    },
  ];
  const ligados = linhas.filter((l) => l.estado === "ligado").length;
  const quemRecebe = config
    ? (config.rotulo?.trim() ||
        (config.destino_modo === "responsavel" ? t("Responsável pelo caso") : t("Número da empresa")))
    : null;
  const tomDe = (l: LinhaDeAviso): TomDoSelo => (l.estado === "ligado" ? "ok" : "neutro");
  const rotuloDe = (l: LinhaDeAviso) =>
    l.estado === "ligado" ? t("Ligado") : l.configurado ? t("Desligado") : t("Sem configurar");

  return (
    <ListaPadrao<LinhaDeAviso>
      rotulo={t("Aviso no WhatsApp")}
      descricao={t("Receber no WhatsApp quando o assistente abrir um caso.")}
      pontaAPonta
      resumoNoCabecalho
      resumo={[
        { rotulo: t("Avisos ligados"), valor: String(ligados) },
        { rotulo: t("Últimos avisos"), valor: String(estado?.entregas.length ?? 0) },
        {
          rotulo: t("Avisos no mês (todos os avisos)"),
          valor: typeof estado?.avisos_no_mes === "number" ? String(estado.avisos_no_mes) : "—",
        },
      ]}
      contador={(n, total) => t("{n} de {total} avisos").replace("{n}", String(n)).replace("{total}", String(total))}
      busca={{ placeholder: t("Buscar por aviso ou pessoa") }}
      pilulas={[
        { id: "todos", rotulo: t("Todos"), contagem: linhas.length },
        { id: "ligado", rotulo: t("Ligado"), contagem: ligados },
        { id: "desligado", rotulo: t("Desligado"), contagem: linhas.length - ligados },
      ]}
      colunas={[
        {
          id: "aviso",
          titulo: t("Regra de aviso"),
          celula: (l) => (
            <span className="flex flex-col">
              <span className="font-semibold">{l.titulo}</span>
              <span className="text-xs text-[var(--color-text-muted)]">{l.detalhe}</span>
            </span>
          ),
        },
        {
          id: "quem",
          titulo: t("Quem recebe"),
          celula: () =>
            quemRecebe ? (
              <span className="flex items-center gap-2.5">
                <AvatarIniciais nome={quemRecebe} />
                <span className="font-semibold">{quemRecebe}</span>
              </span>
            ) : (
              "—"
            ),
        },
        { id: "numero", titulo: t("Número"), celula: () => config?.telefone ?? "—" },
        {
          id: "status",
          titulo: t("Status"),
          celula: (l) => <SeloDeStatus tom={tomDe(l)}>{rotuloDe(l)}</SeloDeStatus>,
        },
      ]}
      linhas={linhas}
      chave={(l) => l.id}
      filtrar={(l, { busca, pilula }) => {
        if (pilula !== "todos" && l.estado !== pilula) return false;
        const q = busca.trim().toLowerCase();
        if (!q) return true;
        return [l.titulo, l.detalhe, quemRecebe ?? "", config?.telefone ?? ""].some((x) => x.toLowerCase().includes(q));
      }}
      vazio={t("Nenhum aviso encontrado.")}
      rodape={
        <div className="flex w-full flex-col gap-4 text-left" data-rd-avisos="configuracao">
          <AvisoNoWhatsApp />
          <AvisoDeTransferencia ligada={transferenciasLigadas} />
        </div>
      }
    />
  );
}
