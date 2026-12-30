"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useRecebeAtendimento, useUser } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";
import { useMarcaDoInicio } from "@/lib/redesign/inicio";
import { cn } from "@/lib/utils";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import {
  periodicidadeDaRegra,
  type EdicaoDaTarefa,
  type NovaTarefa,
  type PeriodicidadeDaSerie,
  type PrioridadeDaTarefa,
  type SituacaoDaTarefa,
  type Tarefa,
} from "@/lib/tarefas/tipos";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";
import { quemPodeSerEscolhido } from "@/lib/team/recebe-atendimento";

interface Props {
  aberto: boolean;
  aoMudarAbertura: (aberto: boolean) => void;
  /** `null` = criar. Na edição, `aoSalvar` recebe só os campos que a pessoa mudou. */
  tarefa?: Tarefa | null;
  /** `YYYY-MM-DD` vindo do clique numa célula do calendário. */
  prazoSugerido?: string;
  aoSalvar: (entrada: NovaTarefa) => Promise<unknown>;
  leadId?: string | null;
  contactId?: string | null;
  /**
   * A demanda do atendimento a que a tarefa nova fica presa (#2818). Quem cria
   * de dentro do inbox passa a demanda vigente da conversa: a tarefa nasce no
   * assunto que a originou, e volta para a lista de quem precisa cumpri-la.
   */
  demandaId?: string | null;
  /**
   * Quem nasce como responsável numa tarefa NOVA. O dossiê do negócio passa o
   * próprio usuário: quem anota "ligar sexta" no card quase sempre é quem vai
   * ligar. Ausente = ninguém, como antes.
   */
  responsavelPadrao?: string | null;
  /**
   * Quem pode ser responsável (Hiperbold, painel do negócio). Mantido para os
   * chamadores: desde o merge com o upstream o campo "Responsável" aparece
   * sempre, com a equipe que pode receber tarefa (`useAssignableMembers`).
   */
  responsaveis?: Array<{ id: string; nome: string }>;
  /** Esconde prioridade e situação: o formulário curto do painel do negócio. */
  compacto?: boolean;
}

/** O valor do "ninguém" no Select — o Radix não aceita item com valor vazio. */
const NINGUEM = "__ninguem__";

/**
 * O valor do "não repete" na régua da repetição (migration 1055).
 *
 * Não é `PeriodicidadeDaSerie`: "não repete" não é uma periodicidade, é a
 * AUSÊNCIA de série. Misturar as duas faria a tela gravar `recurrence` com um
 * tipo que o banco não conhece.
 */
const NAO_REPETE = "nenhuma";
type EscolhaDaRepeticao = PeriodicidadeDaSerie | typeof NAO_REPETE;

/**
 * Um dia da semana no seletor da série (migration 1055).
 *
 * O rótulo chega JÁ traduzido — `t()` é de quem conhece o idioma, e um
 * `t(rotulo)` aqui seria chave montada em runtime, que o gate de espanhol
 * recusa. Este componente só desenha; a regra de marcar/desmarcar fica no
 * formulário, que é quem conhece o estado.
 */
function BotaoDeDia({
  rotulo,
  marcado,
  aoClicar,
  chip = false,
}: {
  rotulo: string;
  marcado: boolean;
  aoClicar: () => void;
  /** Redesign ligado: o dia vira o chip arredondado do v49. */
  chip?: boolean;
}) {
  if (chip) {
    return (
      <button
        type="button"
        aria-pressed={marcado}
        onClick={aoClicar}
        className={cn(
          "h-8 rounded-full border px-3 text-sm",
          marcado
            ? "border-primary bg-primary/10 font-semibold text-primary"
            : "border-input bg-background text-muted-foreground",
        )}
      >
        {rotulo}
      </button>
    );
  }
  return (
    <Button
      type="button"
      size="sm"
      variant={marcado ? "primary" : "outline"}
      aria-pressed={marcado}
      onClick={aoClicar}
    >
      {rotulo}
    </Button>
  );
}

/**
 * O controle segmentado do v49 (Prioridade e Repetir com o redesign ligado):
 * os mesmos valores do Select, desenhados como botões lado a lado.
 */
function Segmentado<V extends string>({
  rotulo,
  valor,
  opcoes,
  aoEscolher,
}: {
  rotulo: string;
  valor: V;
  opcoes: Array<{ valor: V; texto: string }>;
  aoEscolher: (v: V) => void;
}) {
  return (
    <div role="group" aria-label={rotulo} className="inline-flex gap-0.5 rounded-[9px] bg-muted p-[3px]">
      {opcoes.map((o) => (
        <button
          key={o.valor}
          type="button"
          aria-pressed={valor === o.valor}
          onClick={() => aoEscolher(o.valor)}
          className={cn(
            "rounded-[7px] px-3.5 py-1.5 text-sm font-medium text-muted-foreground",
            valor === o.valor && "bg-background font-semibold text-foreground shadow-sm",
          )}
        >
          {o.texto}
        </button>
      ))}
    </div>
  );
}

/**
 * ISO → os dois campos que a pessoa preenche, no fuso DELA.
 *
 * ⚠️ `toISOString().slice(0,10)` para a data era o do original, e ele lê o dia
 * em UTC: 31/12 às 21h em Brasília voltava como 01/01. A pessoa abriria para
 * editar e veria outro dia.
 */
function separaPrazo(iso: string | null | undefined): { dia: string; hora: string } {
  if (!iso) return { dia: "", hora: "09:00" };
  const d = new Date(iso);
  const dois = (n: number) => String(n).padStart(2, "0");
  return {
    dia: `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`,
    hora: `${dois(d.getHours())}:${dois(d.getMinutes())}`,
  };
}

export function FormularioDeTarefa({
  aberto,
  aoMudarAbertura,
  tarefa,
  prazoSugerido,
  aoSalvar,
  leadId,
  contactId,
  demandaId,
  responsavelPadrao,
  compacto = false,
}: Props) {
  const t = useT();
  const rd = useMarcaDoInicio();
  const redesign = useRedesign();
  const usuario = useUser();
  const editando = Boolean(tarefa);
  // As opções vêm da MESMA régua que a rota usa para aceitar o responsável
  // (`lib/tarefas/responsavel.ts`): o que a lista oferece, o servidor grava.
  const membros = useAssignableMembers(aberto);

  // ⚠️ O ESTADO NASCE DAS PROPS, e não de um `useEffect` que dá setState no
  // corpo — que era o do original e o que o `react-hooks/set-state-in-effect`
  // acusa. Quem garante que o formulário reflete a tarefa certa é a `key` que o
  // pai passa: ela muda a cada abertura, então o componente REMONTA e o
  // inicializador roda de novo. Efeito para sincronizar props com estado é
  // render em cascata e uma janela em que a tela mostra a tarefa anterior.
  const prazoInicial = separaPrazo(tarefa?.due_date);
  const [titulo, setTitulo] = useState(tarefa?.title ?? "");
  const [descricao, setDescricao] = useState(tarefa?.description ?? "");
  const [dia, setDia] = useState(tarefa?.due_date ? prazoInicial.dia : (prazoSugerido ?? ""));
  const [hora, setHora] = useState(prazoInicial.hora);
  const [prioridade, setPrioridade] = useState<PrioridadeDaTarefa>(tarefa?.priority ?? "medium");
  const [situacao, setSituacao] = useState<SituacaoDaTarefa>(tarefa?.status ?? "pending");
  // Quem não recebe atendimento anota a tarefa sem ficar com ela (migration 1322).
  const naoRecebo = !useRecebeAtendimento();
  const padraoDaNova = naoRecebo && responsavelPadrao === usuario.id ? null : responsavelPadrao;
  const responsavelInicial = (editando ? tarefa?.assigned_to : padraoDaNova) ?? NINGUEM;
  const [responsavel, setResponsavel] = useState<string>(responsavelInicial);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  // ═══ A TAREFA QUE SE REPETE (migration 1055) ═══
  //
  // `diasDaSerie` é dia da semana LOCAL (domingo = 0, a mesma régua do banco) e
  // a HORA da série é o campo "Horário" acima: a pessoa já escolheu a hora da
  // tarefa, e pedir a mesma hora outra vez seria um campo a mais para errar.
  const regraDaTarefa = tarefa?.recurrence ?? null;
  const ocorrenciaDeRotina = Boolean(tarefa?.recurrence_source_id);
  const repeticaoInicial = regraDaTarefa?.ativa ? periodicidadeDaRegra(regraDaTarefa) : NAO_REPETE;
  const [repeticao, setRepeticao] = useState<EscolhaDaRepeticao>(repeticaoInicial);
  const [diasDaSerie, setDiasDaSerie] = useState<number[]>(regraDaTarefa?.dias ?? []);
  const [diaDoMes, setDiaDoMes] = useState<number>(regraDaTarefa?.dia_do_mes ?? 1);

  function alternarDia(dia: number) {
    setDiasDaSerie((atuais) =>
      atuais.includes(dia) ? atuais.filter((d) => d !== dia) : [...atuais, dia].sort((a, b) => a - b),
    );
  }

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (!titulo.trim()) {
      setErro(t("Escreva um título para a tarefa."));
      return;
    }
    // Prazo é OPCIONAL — a coluna é nullable de propósito (migration 0210).
    // Sem dia não há hora que valha, e uma hora solta viraria "hoje às 9h" sem
    // ninguém ter pedido.
    const prazo = dia ? new Date(`${dia}T${hora || "00:00"}:00`).toISOString() : null;

    // Série sem dia escolhido não gera nada — recusar aqui é melhor que gravar
    // uma tarefa que a pessoa acredita que vai voltar na semana que vem.
    if (repeticao === "semanal" && diasDaSerie.length === 0) {
      setErro(t("Escolha ao menos um dia da semana para a tarefa se repetir."));
      return;
    }
    if (repeticao === "mensal" && (diaDoMes < 1 || diaDoMes > 31)) {
      setErro(t("Escolha um dia do mês entre 1 e 31."));
      return;
    }

    let recurrence: NovaTarefa["recurrence"];
    if (repeticao === NAO_REPETE) {
      if (regraDaTarefa?.ativa) recurrence = null;
    } else {
      // The deadline input uses the operator's clock. The series stores the
      // organization's wall hour, which can differ even for the same instant.
      const horaEscolhida = Number((hora || "09:00").slice(0, 2));
      const horaMudou = horaEscolhida !== Number(prazoInicial.hora.slice(0, 2));
      if (
        repeticao !== repeticaoInicial ||
        horaMudou ||
        (repeticao === "semanal" && diasDaSerie.join() !== regraDaTarefa?.dias.join()) ||
        (repeticao === "mensal" && diaDoMes !== regraDaTarefa?.dia_do_mes)
      ) {
        recurrence = {
          tipo: repeticao,
          dias: repeticao === "semanal" ? diasDaSerie : [],
          dia_do_mes: repeticao === "mensal" ? diaDoMes : null,
          hora: regraDaTarefa?.ativa && !horaMudou ? regraDaTarefa.hora : horaEscolhida,
          ativa: true,
        };
      }
    }

    setSalvando(true);
    setErro(null);
    try {
      const assignedTo = responsavel === NINGUEM ? null : responsavel;
      if (tarefa) {
        // Só o que mudou: mandar o formulário inteiro reabria a tarefa que outra
        // pessoa concluiu e prendia a tarefa solta ao negócio aberto na tela.
        // O prazo compara o que a tela mostra, para não arredondar os segundos
        // de um instante intocado e rearmar o lembrete.
        const patch: EdicaoDaTarefa = {};
        if (titulo.trim() !== tarefa.title.trim()) patch.title = titulo.trim();
        if (descricao.trim() !== (tarefa.description ?? "").trim()) {
          patch.description = descricao.trim() || null;
        }
        if (dia !== prazoInicial.dia || (dia && hora !== prazoInicial.hora)) {
          patch.due_date = prazo;
        }
        if (prioridade !== tarefa.priority) patch.priority = prioridade;
        if (situacao !== tarefa.status) patch.status = situacao;
        if (recurrence !== undefined) patch.recurrence = recurrence;
        // Quem saiu da equipe segue gravado: reenviar o mesmo id faria a rota
        // recusar a edição do título.
        if (responsavel !== responsavelInicial) patch.assigned_to = assignedTo;
        // Os chamadores repassam ao PATCH, que aceita corpo parcial.
        if (Object.keys(patch).length) await aoSalvar(patch as NovaTarefa);
      } else {
        await aoSalvar({
          title: titulo.trim(),
          description: descricao.trim() || null,
          due_date: prazo,
          priority: prioridade,
          status: situacao,
          ...(recurrence !== undefined ? { recurrence } : {}),
          lead_id: leadId ?? null,
          contact_id: contactId ?? null,
          demanda_id: demandaId ?? null,
          assigned_to: assignedTo,
        });
      }
      aoMudarAbertura(false);
    } catch (falha) {
      // A mensagem do servidor quando ela existe: ela nomeia o campo recusado.
      setErro(falha instanceof Error ? falha.message : t("Não foi possível salvar a tarefa."));
    } finally {
      setSalvando(false);
    }
  }

  const rotuloCampo = redesign ? "text-sm font-semibold" : undefined;
  const opcoesDeRepeticao: Array<{ valor: EscolhaDaRepeticao; texto: string }> = [
    { valor: NAO_REPETE, texto: t("Não repete") },
    { valor: "diaria", texto: t("Diária") },
    { valor: "semanal", texto: t("Semanal") },
    { valor: "mensal", texto: t("Mensal") },
  ];
  const opcoesDePrioridade: Array<{ valor: PrioridadeDaTarefa; texto: string }> = [
    { valor: "low", texto: t("Baixa") },
    { valor: "medium", texto: t("Média") },
    { valor: "high", texto: t("Alta") },
    { valor: "urgent", texto: t("Urgente") },
  ];
  const dias: Array<[number, string]> = [
    [0, t("Dom")],
    [1, t("Seg")],
    [2, t("Ter")],
    [3, t("Qua")],
    [4, t("Qui")],
    [5, t("Sex")],
    [6, t("Sáb")],
  ];

  const seletorDeSituacao = (
    <div className="space-y-1.5">
      <Label htmlFor="tarefa-situacao" className={rotuloCampo}>{t("Situação")}</Label>
      <Select value={situacao} onValueChange={(v) => setSituacao(v as SituacaoDaTarefa)}>
        <SelectTrigger id="tarefa-situacao">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="pending">{t("Pendente")}</SelectItem>
          <SelectItem value="in_progress">{t("Em andamento")}</SelectItem>
          <SelectItem value="done">{t("Concluída")}</SelectItem>
          <SelectItem value="cancelled">{t("Cancelada")}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );

  const campos = (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="tarefa-titulo" className={rotuloCampo}>{t("O que precisa ser feito")}</Label>
        <Input
          id="tarefa-titulo"
          value={titulo}
          onChange={(e) => setTitulo(e.target.value)}
          placeholder={t("Ex.: ligar de volta para fechar a proposta")}
          autoFocus
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="tarefa-descricao" className={rotuloCampo}>{t("Detalhes")}</Label>
        <Textarea
          id="tarefa-descricao"
          rows={2}
          className="resize-none"
          value={descricao}
          onChange={(e) => setDescricao(e.target.value)}
          placeholder={t("O que você vai querer lembrar quando chegar a hora")}
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="tarefa-dia" className={rotuloCampo}>{t("Prazo")}</Label>
          <Input
            id="tarefa-dia"
            type="date"
            value={dia}
            onChange={(e) => setDia(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="tarefa-hora" className={rotuloCampo}>{t("Horário")}</Label>
          <Input
            id="tarefa-hora"
            type="time"
            value={hora}
            disabled={!dia}
            onChange={(e) => setHora(e.target.value)}
          />
        </div>
      </div>

      {/* ═══ A TAREFA QUE SE REPETE ═══
          A hora da série é o campo "Horário" acima: quem escolhe "toda
          segunda às 9h" já digitou as 9h ali, e um segundo campo de hora
          seria mais um lugar para divergir. Os dias são os do relógio da
          EMPRESA (o servidor converte com o fuso da organização), e nenhum
          dia marcado é recusado no envio, não silenciado aqui.

          O TIPO vai gravado, não inferido: "diária" e "semanal com os sete
          dias" produzem as mesmas datas, e sem o tipo a edição não saberia
          qual mostrar. */}
      {/* A OCORRÊNCIA de uma rotina não carrega a regra (quem repete é a
          primeira tarefa da rotina): oferecer "Repetir" aqui criaria uma
          segunda rotina por engano. O formulário curto do painel do
          negócio também não mostra a repetição. */}
      {compacto ? null : ocorrenciaDeRotina ? (
        <p className="rounded-md border border-border p-3 text-xs text-muted-foreground">
          {t("Esta tarefa faz parte de uma rotina. Para mudar a repetição, edite a primeira tarefa da rotina.")}
        </p>
      ) : (
        <div className={cn("space-y-2", !redesign && "rounded-md border border-border p-3")}>
          <div className="space-y-1.5">
            {redesign ? (
              <>
                <Label className={rotuloCampo}>{t("Repetir")}</Label>
                <div>
                  <Segmentado
                    rotulo={t("Repetir")}
                    valor={repeticao}
                    opcoes={opcoesDeRepeticao}
                    aoEscolher={setRepeticao}
                  />
                </div>
              </>
            ) : (
              <>
                <Label htmlFor="tarefa-repetir">{t("Repetir")}</Label>
                <Select
                  value={repeticao}
                  onValueChange={(v) => setRepeticao(v as EscolhaDaRepeticao)}
                >
                  <SelectTrigger id="tarefa-repetir">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NAO_REPETE}>{t("Não repete")}</SelectItem>
                    <SelectItem value="diaria">{t("Diária")}</SelectItem>
                    <SelectItem value="semanal">{t("Semanal")}</SelectItem>
                    <SelectItem value="mensal">{t("Mensal")}</SelectItem>
                  </SelectContent>
                </Select>
              </>
            )}
          </div>
          {repeticao === "diaria" ? (
            <p className="text-xs text-muted-foreground">
              {t("A tarefa volta todo dia, no horário acima, no fuso da empresa.")}
            </p>
          ) : null}
          {repeticao === "semanal" ? (
            <>
              <p className="text-xs text-muted-foreground">
                {t("A tarefa volta nos dias escolhidos, no horário acima, no fuso da empresa.")}
              </p>
              <div
                className="flex flex-wrap gap-1.5"
                {...(redesign ? { role: "group", "aria-label": t("Dias da semana") } : {})}
              >
                {dias.map(([numero, rotulo]) => (
                  <BotaoDeDia
                    key={numero}
                    rotulo={rotulo}
                    marcado={diasDaSerie.includes(numero)}
                    aoClicar={() => alternarDia(numero)}
                    chip={redesign}
                  />
                ))}
              </div>
            </>
          ) : null}
          {repeticao === "mensal" ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="tarefa-dia-do-mes" className={rotuloCampo}>{t("Dia do mês")}</Label>
                <Input
                  id="tarefa-dia-do-mes"
                  type="number"
                  min={1}
                  max={31}
                  value={String(diaDoMes)}
                  onChange={(e) => setDiaDoMes(Number(e.target.value))}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                {t("A tarefa volta todo mês nesse dia, no horário acima, no fuso da empresa.")}
              </p>
            </>
          ) : null}
        </div>
      )}

      {compacto ? null : redesign ? (
        <>
          <div className="space-y-1.5">
            <Label className={rotuloCampo}>{t("Prioridade")}</Label>
            <div>
              <Segmentado
                rotulo={t("Prioridade")}
                valor={prioridade}
                opcoes={opcoesDePrioridade}
                aoEscolher={setPrioridade}
              />
            </div>
          </div>
          {seletorDeSituacao}
        </>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="tarefa-prioridade">{t("Prioridade")}</Label>
            <Select
              value={prioridade}
              onValueChange={(v) => setPrioridade(v as PrioridadeDaTarefa)}
            >
              <SelectTrigger id="tarefa-prioridade">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {opcoesDePrioridade.map((o) => (
                  <SelectItem key={o.valor} value={o.valor}>{o.texto}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {seletorDeSituacao}
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="tarefa-responsavel" className={rotuloCampo}>{t("Responsável")}</Label>
        <Select value={responsavel} onValueChange={setResponsavel}>
          <SelectTrigger id="tarefa-responsavel">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NINGUEM}>{t("Ninguém")}</SelectItem>
            {quemPodeSerEscolhido(membros.data, responsavelInicial).map((membro) => (
              <SelectItem key={membro.user_id} value={membro.user_id}>
                {membro.user_id === usuario.id
                  ? t("Eu")
                  : rotuloDoMembro(membro, t)}
              </SelectItem>
            ))}
            {/* O responsável de hoje pode não estar mais na lista (saiu da
                equipe): ele continua como opção para o Select não ficar em
                branco, e quem abre vê que a tarefa tem dono. */}
            {responsavelInicial !== NINGUEM &&
            !(membros.data ?? []).some((m) => m.user_id === responsavelInicial) ? (
              <SelectItem value={responsavelInicial}>
                {responsavelInicial === usuario.id
                  ? t("Eu")
                  : membros.isSuccess
                    ? t("Fora da equipe")
                    : t("Carregando…")}
              </SelectItem>
            ) : null}
          </SelectContent>
        </Select>
      </div>

      {erro ? (
        <p role="alert" className="rounded-md bg-destructive/10 p-2 text-xs font-medium text-destructive">
          {erro}
        </p>
      ) : null}
    </>
  );

  const botoes = (
    <>
      <Button
        type="button"
        variant={redesign ? "outline" : "ghost"}
        disabled={salvando}
        onClick={() => aoMudarAbertura(false)}
      >
        {t("Cancelar")}
      </Button>
      <Button type="submit" disabled={salvando}>
        {salvando ? t("Salvando…") : t("Salvar")}
      </Button>
    </>
  );

  if (redesign) {
    return (
      <Sheet open={aberto} onOpenChange={aoMudarAbertura}>
        <SheetContent
          side="right"
          data-rd-painel-lateral="tarefa"
          className="flex w-full flex-col gap-0 p-0 sm:max-w-[440px]"
        >
          <div className="border-b px-[22px] pt-5 pb-4">
            <SheetTitle className="text-xl font-bold">
              {editando ? t("Editar tarefa") : t("Nova tarefa")}
            </SheetTitle>
          </div>
          <form
            onSubmit={enviar}
            className="flex min-h-0 flex-1 flex-col"
            data-rd-inicio={rd("tarefas-formulario")}
          >
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-[22px] py-[18px]">{campos}</div>
            <div data-rd-painel="rodape" className="flex justify-end gap-2 border-t px-[22px] py-3">
              {botoes}
            </div>
          </form>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Dialog open={aberto} onOpenChange={aoMudarAbertura}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editando ? t("Editar tarefa") : t("Nova tarefa")}</DialogTitle>
        </DialogHeader>

        <form onSubmit={enviar} className="space-y-4" data-rd-inicio={rd("tarefas-formulario")}>
          {campos}
          <DialogFooter className="pt-2">{botoes}</DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
