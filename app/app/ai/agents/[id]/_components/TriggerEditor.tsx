"use client";
import { Checkbox } from "@/components/ui/checkbox";
import Link from "next/link";
import * as React from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import { FUSO_PADRAO } from "@/lib/tempo/fusos";
import { Info, Moon } from "@/lib/ui/icons";
import { useMarcaDoAgente } from "@/lib/redesign/agente";
import {
  NOME_DO_DIA,
  ORDEM_DOS_DIAS,
  comGrade,
  diaSeguinte,
  gradeDoHorario,
  gruposDoResumo,
  horarioForaDaJanelaComum,
  tipoDoDia,
  type GradeDeHorario,
  type GrupoDoResumo,
  type HorarioDoDia,
} from "@/lib/ai/agents/horario-por-dia";

export interface BusinessHoursValue {
  timezone: string;
  start: string;
  end: string;
  weekdays: number[];
  /**
   * A grade da semana (chave "0"=domingo … "6"=sábado). Quando existe, é a
   * fonte do horário e `start`/`end`/`weekdays` são espelho
   * (`lib/ai/agents/horario-por-dia.ts`). Ausente = agente gravado antes da
   * grade: a tela a monta do par na hora de mostrar.
   */
  horario_por_dia?: GradeDeHorario | null;
  /**
   * Aviso de fora do horário (#1926) — texto fixo enviado NA HORA quando o
   * cliente escreve fora da janela, uma vez por contato por período fechado.
   * Ausente/vazio = sem aviso (comportamento de antes).
   */
  notice?: string | null;
}

export interface TriggerValue {
  events: ("message")[];
  filters: {
    ignore_groups: boolean;
    ignore_self: boolean;
    keyword_regex: string | null;
    business_hours: BusinessHoursValue | null;
    /**
     * PÚBLICO do agente (#3722). `include_` = só atende quem cumpre;
     * `exclude_` = não atende quem cumpre, e a exclusão vence. Opcionais na
     * INTERFACE porque draft salvo antes desta entrega não tem as chaves — a
     * tela lê com `?? []` e quem grava é o Zod (`lib/ai/agents/validation.ts`),
     * que preenche as quatro.
     */
    include_tags?: string[];
    exclude_tags?: string[];
    include_pipeline_ids?: string[];
    exclude_pipeline_ids?: string[];
  };
  concurrency: "one_per_conversation" | "one_per_contact";
  /**
   * Passar para a equipe quando o cliente mandar áudio (oficial #6498).
   * Ausente = desligado (o padrão); desligar APAGA a chave, para o gatilho
   * voltar a ser o padrão e o agente não reabrir no modo avançado à toa.
   */
  pausar_em_audio?: boolean;
}

interface Props {
  value: TriggerValue;
  onChange: (v: TriggerValue) => void;
  disabled?: boolean;
  organizationTimezone?: string;
  /**
   * Os funis da organização, para o público escolher por FUNIL. Vem por prop
   * pelo mesmo motivo da marcação de escopo (já é server component na página):
   * lista vazia no primeiro render diria "nenhum funil" por engano.
   */
  funis?: readonly { id: string; name: string }[];
  /**
   * A versão PUBLICADA tem um horário com fim antes do início e sem grade: o
   * motor o ignora e a IA responde a qualquer hora. A tela mostra a virada, e a
   * faixa âmbar avisa que ela só vale depois de salvar e publicar.
   */
  horarioPublicadoIgnorado?: boolean;
}

/** Etiquetas digitadas como lista: separa por vírgula, tira vazio e repetida. */
function listaDeEtiquetas(texto: string): string[] {
  const vistas = new Set<string>();
  const saida: string[] = [];
  for (const crua of texto.split(",")) {
    const nome = crua.trim();
    if (nome === "") continue;
    const chave = nome.toLowerCase();
    if (vistas.has(chave)) continue;
    vistas.add(chave);
    saida.push(nome);
  }
  return saida;
}

/**
 * Campo de etiquetas separadas por vírgula. O TEXTO digitado mora aqui, e a
 * lista sai para o pai a cada tecla: se o campo exibisse a lista já limpa, a
 * vírgula e o espaço do fim sumiriam no meio da digitação e "cliente ativo,
 * contrato" viraria "clienteativocontrato".
 */
function CampoDeEtiquetas({
  id,
  valor,
  onChange,
  placeholder,
  disabled,
}: {
  id: string;
  valor: readonly string[];
  onChange: (lista: string[]) => void;
  placeholder: string;
  disabled?: boolean;
}) {
  const [texto, setTexto] = React.useState(() => valor.join(", "));
  // O pai pode trocar a lista por fora (o "Descartar alterações" volta ao
  // salvo): se o texto já não descreve `valor`, a tela mostra `valor`, senão
  // ela exibiria o digitado enquanto o salvar grava outra coisa.
  const exibido =
    JSON.stringify(listaDeEtiquetas(texto)) === JSON.stringify(valor)
      ? texto
      : valor.join(", ");
  return (
    <Input
      id={id}
      value={exibido}
      onChange={(e) => {
        setTexto(e.target.value);
        onChange(listaDeEtiquetas(e.target.value));
      }}
      placeholder={placeholder}
      disabled={disabled}
      spellCheck={false}
    />
  );
}

/**
 * Lista de funis com caixa de seleção — o "só estes" / "não estes" do público
 * (#3722). Sem `t()` aqui de propósito: os rótulos chegam já traduzidos de quem
 * chama, e o nome do funil é DADO do operador (não se traduz).
 */
function ListaDeFunis({
  id,
  rotulo,
  ajuda,
  funis,
  selecionados,
  onChange,
  disabled,
}: {
  id: string;
  rotulo: string;
  ajuda: string;
  funis?: readonly { id: string; name: string }[];
  selecionados: readonly string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  if (!funis || funis.length === 0) return null;
  const marcados = new Set(selecionados);
  return (
    <div className="space-y-1" id={id}>
      <Label>{rotulo}</Label>
      <div className="flex flex-wrap gap-2">
        {funis.map((f) => {
          const marcado = marcados.has(f.id);
          return (
            <label
              key={f.id}
              className="flex cursor-pointer items-center gap-2 rounded-md border border-border/60 px-2 py-1 text-xs"
            >
              <Checkbox
                checked={marcado}
                disabled={disabled}
                aria-label={f.name}
                onChange={() =>
                  onChange(
                    marcado ? selecionados.filter((x) => x !== f.id) : [...selecionados, f.id],
                  )
                }
              />
              {f.name}
            </label>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{ajuda}</p>
    </div>
  );
}

const HORARIO_NOVO: HorarioDoDia = { start: "08:00", end: "18:00" };
const DIAS_UTEIS = [1, 2, 3, 4, 5] as const;

/** "seg a sex", "sáb e dom", "qua" — os dias de um grupo do resumo. */
function diasDoGrupo(dias: number[], t: (s: string) => string): string {
  const nome = (d: number) => t(NOME_DO_DIA[d]!.curto);
  if (dias.length === 1) return nome(dias[0]!);
  if (dias.length === 2) return `${nome(dias[0]!)} ${t("e")} ${nome(dias[1]!)}`;
  return `${nome(dias[0]!)} ${t("a")} ${nome(dias[dias.length - 1]!)}`;
}

function horarioDoGrupo(g: GrupoDoResumo, t: (s: string) => string): string {
  if (g.tipo === "dia-inteiro") return t("o dia inteiro");
  const base = `${t("das")} ${g.horario.start} ${t("às")} ${g.horario.end}`;
  return g.tipo === "vira-o-dia" ? `${base} ${t("do dia seguinte")}` : base;
}

/** "Seg a Sex das 08:00 às 18:00 e Sáb o dia inteiro", ou `null` sem dia ligado. */
export function horariosDaGrade(grade: GradeDeHorario, t: (s: string) => string): string | null {
  const partes = gruposDoResumo(grade).map((g) => `${diasDoGrupo(g.dias, t)} ${horarioDoGrupo(g, t)}`);
  if (partes.length === 0) return null;
  return partes.length === 1
    ? partes[0]!
    : `${partes.slice(0, -1).join(", ")} ${t("e")} ${partes[partes.length - 1]}`;
}

/** A linha de resumo embaixo da grade, ou `null` quando nenhum dia está ligado. */
function resumoDaGrade(grade: GradeDeHorario, t: (s: string) => string): string | null {
  const lista = horariosDaGrade(grade, t);
  return lista === null ? null : `${t("Atende")} ${lista}.`;
}

export function TriggerEditor({
  value,
  onChange,
  disabled,
  organizationTimezone,
  funis,
  horarioPublicadoIgnorado,
}: Props) {
  const t = useT();
  const rda = useMarcaDoAgente();
  const defaultTimezone = organizationTimezone ?? FUSO_PADRAO;

  function patchFilters(p: Partial<TriggerValue["filters"]>) {
    onChange({ ...value, filters: { ...value.filters, ...p } });
  }

  const bh = value.filters.business_hours;

  function setBhEnabled(enabled: boolean) {
    patchFilters({
      business_hours: enabled
        ? bh ?? {
            timezone: defaultTimezone,
            start: "08:00",
            end: "20:00",
            weekdays: [1, 2, 3, 4, 5],
          }
        : null,
    });
  }

  function patchBh(p: Partial<BusinessHoursValue>) {
    if (!bh) return;
    patchFilters({ business_hours: { ...bh, ...p } });
  }

  // A grade que a tela mostra. Agente antigo (sem `horario_por_dia`) a recebe
  // montada do par, SEM gravar no estado: senão o formulário abriria como
  // alterado. Quem grava a grade é a primeira edição (e o salvar, em
  // `horarioParaGravar`).
  const grade = bh ? gradeDoHorario(bh) : {};

  function gravarGrade(nova: GradeDeHorario) {
    if (!bh) return;
    patchFilters({ business_hours: comGrade(bh, nova) });
  }

  /** O horário de onde nasce um dia ligado: a segunda, senão o primeiro dia ligado. */
  function horarioDeReferencia(): HorarioDoDia {
    for (const d of ORDEM_DOS_DIAS) {
      const h = grade[String(d)];
      if (h) return { ...h };
    }
    return { ...HORARIO_NOVO };
  }

  function ligarDia(dia: number, ligado: boolean) {
    const nova = { ...grade };
    if (ligado) nova[String(dia)] = horarioDeReferencia();
    else delete nova[String(dia)];
    gravarGrade(nova);
  }

  function mudarHora(dia: number, campo: keyof HorarioDoDia, hora: string) {
    const atual = grade[String(dia)];
    if (!atual) return;
    gravarGrade({ ...grade, [String(dia)]: { ...atual, [campo]: hora } });
  }

  function copiarSegundaParaDiasUteis() {
    const segunda = grade["1"];
    if (!segunda) return;
    const nova = { ...grade };
    for (const d of DIAS_UTEIS) nova[String(d)] = { ...segunda };
    gravarGrade(nova);
  }

  function mesmoHorarioTodosOsDias() {
    const ref = horarioDeReferencia();
    const nova: GradeDeHorario = {};
    for (const d of ORDEM_DOS_DIAS) nova[String(d)] = { ...ref };
    gravarGrade(nova);
  }

  const resumo = resumoDaGrade(grade, t);
  const avisoDaConexao = horarioForaDaJanelaComum(grade);

  return (
    <div className="space-y-4">
      <div>
        <Label>{t("O que faz ele responder")}</Label>
        <div className="mt-1 flex flex-wrap gap-2">
          {(["message"] as const).map((ev) => {
            const checked = value.events.includes(ev);
            return (
              <label
                key={ev}
                className="flex cursor-pointer items-center gap-2 rounded-md border border-border/60 px-2 py-1 text-xs"
              >
                <Checkbox
                  checked={checked}
                  onChange={() =>
                    onChange({
                      ...value,
                      events: checked
                        ? (value.events.filter((e) => e !== ev) as TriggerValue["events"])
                        : ([...value.events, ev] as TriggerValue["events"]),
                    })
                  }
                  disabled={disabled}
                />
                {/* `message` é o nome do evento no wire; na tela vale o que ele
                    significa para quem lê. */}
                {ev === "message" ? t("Uma mensagem nova do cliente") : ev}
              </label>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="flex items-center gap-2">
          <Switch
            checked={value.filters.ignore_groups}
            onCheckedChange={(v) => patchFilters({ ignore_groups: v })}
            disabled={disabled}
            id="ignore_groups"
          />
          <Label htmlFor="ignore_groups">{t("Não responder em grupos")}</Label>
        </div>
        <div className="flex items-center gap-2">
          <Switch
            checked={value.filters.ignore_self}
            onCheckedChange={(v) => patchFilters({ ignore_self: v })}
            disabled={disabled}
            id="ignore_self"
          />
          <Label htmlFor="ignore_self">{t("Não responder às mensagens que saem do seu próprio número")}</Label>
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="keyword_regex">{t("Só responder quando a mensagem falar de algo específico (opcional)")}</Label>
        <Input
          id="keyword_regex"
          value={value.filters.keyword_regex ?? ""}
          onChange={(e) =>
            patchFilters({ keyword_regex: e.target.value.trim() === "" ? null : e.target.value })
          }
          placeholder={t("Ex.: pedido|status|orçamento")}
          disabled={disabled}
          spellCheck={false}
        />
        <p className="text-xs text-muted-foreground">
          {t(
            "Deixe em branco para o agente responder a tudo. Se preencher, ele só entra quando a mensagem contiver uma dessas palavras — separe por barra vertical (|). Aceita expressão regular, para quem já conhece.",
          )}
        </p>
      </div>

      {/* PÚBLICO DO AGENTE (#3722) — quem este agente atende, no MESMO número
          em que outro atende o resto. Ao lado do filtro de palavra-chave
          porque é a mesma família: uma régua de ENTRADA. A diferença é que ela
          olha o CONTATO (etiquetas e funis dos negócios abertos), não o texto
          da mensagem — é o que permite um agente de vendas e um de clientes
          dividirem o número. */}
      <div className="space-y-3 rounded-md border border-border/60 p-3">
        <div>
          <Label>{t("Público do agente")}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              "Em branco, ele atende todo mundo. Preenchido, ele só atende quem cumpre TODOS os critérios — e quem tem um item de \"não atender\" fica de fora mesmo que cumpra os de \"atender\".",
            )}
          </p>
        </div>

        <div className="space-y-1">
          <Label htmlFor="include_tags">{t("Atender só quem tem estas tags")}</Label>
          <CampoDeEtiquetas
            id="include_tags"
            valor={value.filters.include_tags ?? []}
            onChange={(lista) => patchFilters({ include_tags: lista })}
            placeholder={t("Ex.: cliente ativo, contrato")}
            disabled={disabled}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="exclude_tags">{t("Não atender quem tem estas tags")}</Label>
          <CampoDeEtiquetas
            id="exclude_tags"
            valor={value.filters.exclude_tags ?? []}
            onChange={(lista) => patchFilters({ exclude_tags: lista })}
            placeholder={t("Ex.: cliente ativo, contrato")}
            disabled={disabled}
          />
        </div>

        <ListaDeFunis
          id="include_pipeline_ids"
          rotulo={t("Atender só quem está nestes funis")}
          ajuda={t("Estar no funil é ter um negócio ABERTO nele. Quem ainda não tem card não entra em \"só estes funis\".")}
          funis={funis}
          selecionados={value.filters.include_pipeline_ids ?? []}
          onChange={(ids) => patchFilters({ include_pipeline_ids: ids })}
          disabled={disabled}
        />
        <ListaDeFunis
          id="exclude_pipeline_ids"
          rotulo={t("Não atender quem está nestes funis")}
          ajuda={t("Estar no funil é ter um negócio ABERTO nele. Quem ainda não tem card NÃO é barrado por esta lista.")}
          funis={funis}
          selecionados={value.filters.exclude_pipeline_ids ?? []}
          onChange={(ids) => patchFilters({ exclude_pipeline_ids: ids })}
          disabled={disabled}
        />

        <p className="text-xs text-muted-foreground">
          {t(
            "Com dois agentes neste número, atende o primeiro na ordem de prioridade que aceita o contato. Se nenhum aceitar, o sistema não responde: a mensagem fica na caixa de entrada para uma pessoa.",
          )}
        </p>
      </div>

      <div className="space-y-1">
        <Label>{t("Quantos atendimentos ao mesmo tempo")}</Label>
        <Select
          value={value.concurrency}
          onValueChange={(v) => onChange({ ...value, concurrency: v as TriggerValue["concurrency"] })}
          disabled={disabled}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="one_per_conversation">{t("Um de cada vez por conversa")}</SelectItem>
            <SelectItem value="one_per_contact">{t("Um de cada vez por cliente")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1">
        <div data-rd-agente={rda("interruptor")} className="flex items-center gap-2">
          <Switch
            checked={value.pausar_em_audio === true}
            onCheckedChange={(v) => {
              const semAChave: TriggerValue = { ...value };
              delete semAChave.pausar_em_audio;
              onChange(v ? { ...semAChave, pausar_em_audio: true } : semAChave);
            }}
            disabled={disabled}
            id="pausar_em_audio"
          />
          <Label htmlFor="pausar_em_audio">{t("Passar para a equipe quando o cliente mandar áudio")}</Label>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "A IA não responde ao áudio: a conversa vai para a equipe e aparece um aviso na Central. Para a IA voltar, use \"Devolver ao automático\" na conversa.",
          )}
        </p>
      </div>

      {/* `@container`: os campos decidem pela largura DESTE cartão, não da janela. */}
      <div className="@container space-y-2 rounded-md border border-border/60 p-3">
        <div className="flex items-center gap-2">
          <Switch
            checked={!!bh}
            onCheckedChange={setBhEnabled}
            disabled={disabled}
            id="bh_enabled"
          />
          <Label htmlFor="bh_enabled">{t("Só atender em horário de funcionamento")}</Label>
        </div>
        {bh ? (
          <div className="space-y-2">
            {horarioPublicadoIgnorado ? (
              <div
                data-rd-agente={rda("aviso")}
                data-testid="horario-ainda-nao-vale"
                className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning-bg p-2 text-xs text-warning-fg"
              >
                <Info size={14} aria-hidden className="mt-0.5 shrink-0" />
                <span>
                  {t(
                    "Este horário ainda não está valendo: hoje o agente responde a qualquer hora. Salve e publique para começar a valer.",
                  )}
                </span>
              </div>
            ) : null}
            <div className="grid grid-cols-1 gap-2 @min-[24rem]:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="bh_tz">{t("Fuso horário")}</Label>
                <Input
                  id="bh_tz"
                  value={bh.timezone}
                  title={bh.timezone}
                  onChange={(e) => patchBh({ timezone: e.target.value })}
                  disabled={disabled}
                />
              </div>
            </div>

            {/* A GRADE DA SEMANA: uma linha por dia, de segunda a domingo. Fim
                antes do início vira o dia; fim igual ao início é o dia inteiro.
                No celular cada dia vira um bloco de duas linhas. */}
            <div data-rd-agente={rda("horario")} className="space-y-2" data-testid="horario-grade">
              {!disabled ? (
                <div className="flex flex-col items-start gap-1 @min-[32rem]:flex-row @min-[32rem]:gap-4">
                  <button
                    type="button"
                    onClick={copiarSegundaParaDiasUteis}
                    disabled={!grade["1"]}
                    className="text-xs text-accent hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {t("Copiar segunda para os dias úteis")}
                  </button>
                  <button
                    type="button"
                    onClick={mesmoHorarioTodosOsDias}
                    className="text-xs text-accent hover:underline"
                  >
                    {t("Mesmo horário todos os dias")}
                  </button>
                </div>
              ) : null}

              <ul className="space-y-2">
                {ORDEM_DOS_DIAS.map((dia) => {
                  const h = grade[String(dia)];
                  const nome = t(NOME_DO_DIA[dia]!.longo);
                  const tipo = h ? tipoDoDia(h) : null;
                  const inicioVazio = !!h && h.start === "";
                  const fimVazio = !!h && h.end === "";
                  return (
                    <li
                      key={dia}
                      data-rd-agente={rda("horario-dia")}
                      data-testid={`horario-dia-${dia}`}
                      className="flex flex-wrap items-center gap-x-3 gap-y-2"
                    >
                      <div className="flex flex-1 items-center gap-2 @min-[32rem]:flex-none">
                        <Switch
                          id={`bh_dia_${dia}`}
                          checked={!!h}
                          onCheckedChange={(v) => ligarDia(dia, v)}
                          disabled={disabled}
                          aria-label={nome}
                        />
                        <Label htmlFor={`bh_dia_${dia}`} className="w-[88px] text-sm">
                          {nome}
                        </Label>
                      </div>
                      {h ? (
                        <div className="order-3 flex w-full items-center gap-2 @min-[32rem]:order-2 @min-[32rem]:w-auto">
                          <Input
                            id={`bh_start_${dia}`}
                            type="time"
                            aria-label={`${nome}: ${t("início")}`}
                            aria-invalid={inicioVazio}
                            value={h.start}
                            onChange={(e) => mudarHora(dia, "start", e.target.value)}
                            disabled={disabled}
                            className={`h-11 flex-1 @min-[32rem]:h-9 @min-[32rem]:w-28 @min-[32rem]:flex-none ${inicioVazio ? "border-destructive" : ""}`}
                          />
                          <span className="text-sm text-text-muted">{t("às")}</span>
                          <Input
                            id={`bh_end_${dia}`}
                            type="time"
                            aria-label={`${nome}: ${t("fim")}`}
                            aria-invalid={fimVazio}
                            value={h.end}
                            onChange={(e) => mudarHora(dia, "end", e.target.value)}
                            disabled={disabled}
                            className={`h-11 flex-1 @min-[32rem]:h-9 @min-[32rem]:w-28 @min-[32rem]:flex-none ${fimVazio ? "border-destructive" : ""}`}
                          />
                        </div>
                      ) : null}
                      <span
                        data-rd-agente={rda("horario-obs")}
                        data-testid={`horario-obs-${dia}`}
                        className="order-2 flex items-center gap-1 text-xs text-text-muted @min-[32rem]:order-3"
                      >
                        {!h ? (
                          t("Fechado")
                        ) : tipo === "vira-o-dia" ? (
                          <>
                            <Moon size={14} aria-hidden />
                            {`${t("termina")} ${t(NOME_DO_DIA[diaSeguinte(dia)]!.meio)}, ${h.end}`}
                          </>
                        ) : tipo === "dia-inteiro" ? (
                          t("o dia inteiro")
                        ) : null}
                      </span>
                      {inicioVazio || fimVazio ? (
                        <p className="order-4 w-full text-xs text-destructive">{t("Escolha o horário")}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>

              {Object.keys(grade).length === 0 ? (
                <p className="text-xs text-destructive" data-testid="horario-nenhum-dia">
                  {t("Ligue pelo menos um dia ou desligue o horário de funcionamento.")}
                </p>
              ) : null}

              {resumo ? (
                <p
                  data-rd-agente={rda("horario-resumo")}
                  data-testid="horario-resumo"
                  className="text-xs text-text-muted"
                >
                  {resumo}
                </p>
              ) : null}

              {avisoDaConexao ? (
                <div
                  data-rd-agente={rda("aviso")}
                  data-testid="horario-aviso-conexao"
                  className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning-bg p-2 text-xs text-warning-fg"
                >
                  <Info size={14} aria-hidden className="mt-0.5 shrink-0" />
                  <span>
                    {t("A janela de resposta do número também precisa cobrir esses horários.")}{" "}
                    <Link href="/app/connections" className="font-medium underline">
                      {t("Ajustar em Conexões")}
                    </Link>
                  </span>
                </div>
              ) : null}
            </div>
            <div className="space-y-1">
              <Label htmlFor="bh_notice">{t("Mensagem fora do horário (opcional)")}</Label>
              <Textarea
                id="bh_notice"
                rows={3}
                maxLength={1000}
                value={bh.notice ?? ""}
                onChange={(e) => patchBh({ notice: e.target.value })}
                disabled={disabled}
                placeholder={t(
                  "Ex.: Nosso atendimento funciona de segunda a sexta, das 8h às 18h. Recebemos sua mensagem e respondemos no próximo horário de atendimento.",
                )}
              />
              <p className="text-xs text-muted-foreground">
                {t(
                  "Quando o cliente escrever fora do horário, esta mensagem é enviada na hora — uma vez por cliente por período fechado, e nunca para quem pediu para parar. Deixe em branco para não enviar.",
                )}
              </p>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
