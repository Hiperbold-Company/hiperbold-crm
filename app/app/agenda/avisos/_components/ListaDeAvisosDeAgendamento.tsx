"use client";
/**
 * Agenda › Aviso de agendamento, no padrão lista do v49
 * (`AvisoAgendamento.dc.html`). Só é montada com o redesign ligado.
 *
 * As quatro linhas são os quatro avisos que o sistema manda — horário marcado,
 * remarcado, cancelado e o resumo das 7h. A configuração é UMA só para os
 * quatro (um número, uma conexão, um interruptor), então todas mostram o mesmo
 * destino e o mesmo status: nada aqui é inventado. O formulário, o teste e os
 * últimos avisos seguem abaixo da tabela, os mesmos de sempre.
 *
 * "Para quem vai" mostra o número mascarado (quatro últimos dígitos) e, se
 * houver, o nome do grupo que também recebe. "Enviados na semana" conta as
 * entregas `enviado` dos últimos 7 dias, por aviso (a rota conta no banco; a
 * lista de 20 entregas não serve para isso). Fora, por falta de dado: nome de
 * quem recebe (a configuração só guarda o número) e "pessoas recebendo".
 */
import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { SeloDeStatus } from "@/components/redesign/SeloDeStatus";
import { useAvisoDeAgendamento, useGruposDaConexao } from "@/hooks/agenda/useAvisoDeAgendamento";
import { useT } from "@/hooks/i18n/useT";

import { AvisoDeAgendamento } from "./AvisoDeAgendamento";

interface LinhaDeAviso {
  id: "marcado" | "remarcado" | "cancelado" | "resumo";
  titulo: string;
  detalhe: string;
}

export function ListaDeAvisosDeAgendamento() {
  const t = useT();
  const { data: estado } = useAvisoDeAgendamento();
  const config = estado?.config ?? null;
  const ligado = config?.ligado === true;

  const linhas: LinhaDeAviso[] = [
    { id: "marcado", titulo: t("Horário marcado"), detalhe: t("Quando alguém marca um horário") },
    { id: "remarcado", titulo: t("Horário remarcado"), detalhe: t("Quando muda o dia ou a hora") },
    { id: "cancelado", titulo: t("Horário cancelado"), detalhe: t("Quando alguém cancela") },
    { id: "resumo", titulo: t("Resumo das 7h"), detalhe: t("Lista do dia, todo dia às 7h") },
  ];

  const usaCaso = config?.usa_numero_do_aviso_de_caso === true;
  const numero = config
    ? usaCaso
      ? (estado?.aviso_de_caso?.destino_mascarado ?? null)
      : (config.telefone_mascarado ?? null)
    : null;
  const idDaConexao = usaCaso ? estado?.aviso_de_caso?.channel_session_id : config?.channel_session_id;
  // O nome do grupo vem da conexão que envia — a mesma consulta do formulário.
  const grupoSalvo = config?.grupo ?? null;
  const grupos = useGruposDaConexao(grupoSalvo ? (idDaConexao ?? null) : null);
  const grupo = grupoSalvo
    ? (grupos.data?.find((g) => g.chatId === grupoSalvo)?.subject?.trim() || t("Grupo salvo"))
    : null;
  const semana = estado?.enviados_na_semana;
  const enviadosNaSemana = (id: LinhaDeAviso["id"]) => {
    const n = semana?.[id];
    return typeof n === "number" ? String(n) : "—";
  };
  const conexao = estado?.conexoes.find((c) => c.id === idDaConexao)?.nome ?? null;
  const rotuloDoStatus = ligado ? t("Ligado") : config ? t("Desligado") : t("Sem configurar");
  const total = linhas.length;
  const ligados = ligado ? total : 0;

  return (
    <ListaPadrao<LinhaDeAviso>
      rotulo={t("Aviso de agendamento")}
      descricao={t("Receber no WhatsApp cada horário marcado, remarcado ou cancelado, e o resumo das 7h.")}
      pontaAPonta
      resumoNoCabecalho
      resumo={[
        { rotulo: t("Avisos ligados"), valor: String(ligados) },
        { rotulo: t("Últimos avisos"), valor: String(estado?.entregas.length ?? 0) },
      ]}
      contador={(n, tot) => t("{n} de {total} avisos").replace("{n}", String(n)).replace("{total}", String(tot))}
      busca={{ placeholder: t("Buscar por aviso ou pessoa") }}
      pilulas={[
        { id: "todos", rotulo: t("Todos"), contagem: total },
        { id: "ligado", rotulo: t("Ligado"), contagem: ligados },
        { id: "desligado", rotulo: t("Desligado"), contagem: total - ligados },
      ]}
      colunas={[
        {
          id: "aviso",
          titulo: t("Aviso"),
          celula: (l) => (
            <span className="flex flex-col">
              <span className="font-semibold">{l.titulo}</span>
              <span className="text-xs text-[var(--color-text-muted)]">{l.detalhe}</span>
            </span>
          ),
        },
        {
          id: "quem",
          titulo: t("Para quem vai"),
          celula: () => (
            <span className="flex flex-col">
              <span>{numero ?? "—"}</span>
              {grupo ? (
                <span className="text-xs text-[var(--color-text-muted)]">
                  {t("Grupo")}: {grupo}
                </span>
              ) : null}
            </span>
          ),
        },
        { id: "whatsapp", titulo: t("WhatsApp"), celula: () => conexao ?? "—" },
        { id: "semana", titulo: t("Enviados na semana"), celula: (l) => enviadosNaSemana(l.id) },
        {
          id: "status",
          titulo: t("Status"),
          celula: () => <SeloDeStatus tom={ligado ? "ok" : "neutro"}>{rotuloDoStatus}</SeloDeStatus>,
        },
      ]}
      linhas={linhas}
      chave={(l) => l.id}
      filtrar={(l, { busca, pilula }) => {
        if (pilula === "ligado" && !ligado) return false;
        if (pilula === "desligado" && ligado) return false;
        const q = busca.trim().toLowerCase();
        if (!q) return true;
        return [l.titulo, l.detalhe, numero ?? "", grupo ?? "", conexao ?? ""].some((x) => x.toLowerCase().includes(q));
      }}
      vazio={t("Nenhum aviso encontrado.")}
      rodape={
        <div className="w-full text-left" data-rd-avisos="configuracao">
          <AvisoDeAgendamento />
        </div>
      }
    />
  );
}
