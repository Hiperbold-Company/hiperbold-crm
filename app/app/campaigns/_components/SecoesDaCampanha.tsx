"use client";
/**
 * Os CAMPOS da campanha, um componente por grupo, para o formulário de página
 * e o assistente em passos usarem os mesmos (nenhum campo escrito duas vezes).
 *
 * Cada componente devolve só os campos, sem a caixa em volta: o formulário os
 * arruma nas seções de sempre (o DOM é o mesmo de antes da extração) e o
 * assistente os distribui pelos passos.
 *
 * `erro` (opcional) é o texto do erro do campo: com ele o campo ganha
 * `aria-invalid` e `aria-describedby` apontando para a frase. Sem ele nada é
 * escrito — o formulário de página não passa erro e não muda.
 */
import type { Dispatch, ReactNode, SetStateAction } from "react";

import { erroDaJanela, FRASE_DA_JANELA } from "@/lib/campanhas/janela";
import { PreviaDoModelo } from "@/components/channels/PreviaDoModelo";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAgentesPublicados, useEtapas, useFunis } from "@/hooks/campanhas/useDestinoDaCampanha";
import { channelLabel } from "@/hooks/channels/useChannelSessions";
import { useT } from "@/hooks/i18n/useT";
import { legendaPassaDoTeto, TETO_DA_LEGENDA } from "@/lib/campanhas/imagem";
import { DESCRICAO_DA_VARIAVEL, VARIAVEIS_DA_CAMPANHA } from "@/lib/campanhas/renderizador";

import { AvisoDeEtiquetas } from "./AvisoDeEtiquetas";
import { legendaComTeto, legendaDosCampos, type CamposDaCampanha } from "./camposDaCampanha";
import { ImagemDaCampanha } from "./ImagemDaCampanha";
import { IntervaloDaCampanha } from "./IntervaloDaCampanha";
import { ModeloDaCampanha, previaDoModeloComImagem } from "./ModeloDaCampanha";
import { PreviaDaMensagemDaCampanha } from "./PreviaDaMensagemDaCampanha";
import type { CenarioDaCampanha } from "./useCenarioDaCampanha";

export const SELECT = "h-9 w-full rounded-md border border-border bg-surface px-2 text-sm";

export interface PropsDosCampos {
  campos: CamposDaCampanha;
  setCampos: Dispatch<SetStateAction<CamposDaCampanha>>;
}

function mudador(setCampos: PropsDosCampos["setCampos"]) {
  return <K extends keyof CamposDaCampanha>(campo: K, valor: CamposDaCampanha[K]) =>
    setCampos((atual) => ({ ...atual, [campo]: valor }));
}

/** Os atributos de acessibilidade de um campo com erro (nada sem erro). */
export function atributosDeErro(id: string, erro: string | null | undefined) {
  return erro ? { "aria-invalid": true as const, "aria-describedby": `${id}-erro` } : {};
}

export function ErroDoCampo({ id, erro }: { id: string; erro: string | null | undefined }) {
  if (!erro) return null;
  return (
    <p id={`${id}-erro`} className="text-sm text-error-fg">
      {erro}
    </p>
  );
}

// ═══ Informações ═══

export function CampoNome({
  campos,
  setCampos,
  erro,
  placeholder,
  ajuda,
}: PropsDosCampos & { erro?: string | null; placeholder?: string; ajuda?: string }) {
  const t = useT();
  const mudar = mudador(setCampos);
  return (
    <div className="space-y-2">
      <Label htmlFor="nome">{t("Nome da campanha")}</Label>
      <Input
        id="nome"
        value={campos.nome}
        onChange={(e) => mudar("nome", e.target.value)}
        placeholder={placeholder ?? t("Ex.: Reativação de clientes parados")}
        {...atributosDeErro("nome", erro)}
      />
      {ajuda && <p className="text-sm text-muted-foreground">{ajuda}</p>}
      <ErroDoCampo id="nome" erro={erro} />
    </div>
  );
}

export function CampoCanal({
  campos,
  setCampos,
  cenario,
  erro,
}: PropsDosCampos & { cenario: CenarioDaCampanha; erro?: string | null }) {
  const t = useT();
  return (
    <div className="space-y-2">
      <Label htmlFor="canal">{t("Enviar pelo número")}</Label>
      <select
        id="canal"
        className={SELECT}
        value={campos.canal}
        onChange={(e) =>
          // Cada número tem os próprios modelos: o escolhido no outro não vale aqui.
          setCampos((atual) => ({ ...atual, canal: e.target.value, modelo: null }))
        }
        {...atributosDeErro("canal", erro)}
      >
        <option value="">{t("Escolha um número")}</option>
        {cenario.canaisDoTipo.map((c) => (
          <option key={c.id} value={c.id}>
            {channelLabel(c, t)}
          </option>
        ))}
      </select>
      {cenario.canais.data?.length === 0 && (
        <p className="text-sm text-warning-fg">
          {t("Nenhum número conectado. Conecte um em Conexões antes de criar a campanha.")}
        </p>
      )}
      <ErroDoCampo id="canal" erro={erro} />
    </div>
  );
}

/** O aviso do número único no oficial e o rodízio de números no não oficial. */
export function CamposDoRodizio({ campos, setCampos, cenario }: PropsDosCampos & { cenario: CenarioDaCampanha }) {
  const t = useT();
  const mudar = mudador(setCampos);
  const { ehOficial, todosOsCanais, canaisDoTipo } = cenario;
  return (
    <>
      {ehOficial && todosOsCanais.length > 1 && (
        <p className="text-sm text-muted-foreground">
          {t(
            "Campanha com modelo aprovado sai por um número só: cada número tem os próprios modelos na plataforma.",
          )}
        </p>
      )}
      {!ehOficial && canaisDoTipo.length > 1 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("Falar também por estes números")}</legend>
          <p className="text-sm text-muted-foreground">
            {t(
              "A campanha reveza entre os números marcados, escolhendo a cada envio o que tem mais folga no teto do dia. Quem já conversa com você por um deles recebe por esse mesmo, para não chegar de um número desconhecido.",
            )}
          </p>
          {canaisDoTipo
            .filter((c) => c.id !== campos.canal)
            .map((c) => (
              <label key={c.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={campos.extras.includes(c.id)}
                  onChange={(e) =>
                    mudar(
                      "extras",
                      e.target.checked ? [...campos.extras, c.id] : campos.extras.filter((id) => id !== c.id),
                    )
                  }
                />
                {channelLabel(c, t)}
              </label>
            ))}
          {campos.extras.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {t(
                "Atenção: o intervalo e os tetos da CAMPANHA somam todos os números. Para o rodízio aumentar o volume, deixe o ritmo da campanha em branco e cada número usa o dele.",
              )}
            </p>
          )}
        </fieldset>
      )}
    </>
  );
}

export function CampoBaseLegal({ campos, setCampos, erroLia }: PropsDosCampos & { erroLia?: string | null }) {
  const t = useT();
  const mudar = mudador(setCampos);
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{t("Base legal do envio")}</legend>
      <p className="text-sm text-muted-foreground">
        {t("Quem recebe pode perguntar por que recebeu, e a resposta precisa existir antes do envio.")}
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="radio"
          name="base-legal"
          value="consent"
          checked={campos.baseLegal === "consent"}
          onChange={() => mudar("baseLegal", "consent")}
        />
        {t("Consentimento — estas pessoas pediram para receber")}
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="radio"
          name="base-legal"
          value="legitimate_interest"
          checked={campos.baseLegal === "legitimate_interest"}
          onChange={() => mudar("baseLegal", "legitimate_interest")}
        />
        {t("Interesse legítimo — com avaliação (LIA) registrada")}
      </label>
      {campos.baseLegal === "legitimate_interest" && (
        <div className="space-y-2">
          <Label htmlFor="lia">{t("Referência da avaliação (LIA)")}</Label>
          <Input
            id="lia"
            value={campos.liaRef}
            onChange={(e) => mudar("liaRef", e.target.value)}
            placeholder={t("Ex.: LIA-2026-01")}
            {...atributosDeErro("lia", erroLia)}
          />
          <ErroDoCampo id="lia" erro={erroLia} />
        </div>
      )}
    </fieldset>
  );
}

// ═══ Público ═══

export function CamposDeEtiquetas({ campos, setCampos }: PropsDosCampos) {
  const t = useT();
  const mudar = mudador(setCampos);
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="com-tags">{t("Com alguma destas tags")}</Label>
        <Input
          id="com-tags"
          value={campos.comAlgumaTag}
          onChange={(e) => mudar("comAlgumaTag", e.target.value)}
          placeholder={t("separe por vírgula")}
        />
        <AvisoDeEtiquetas texto={campos.comAlgumaTag} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="sem-tags">{t("Sem nenhuma destas tags")}</Label>
        <Input
          id="sem-tags"
          value={campos.semTags}
          onChange={(e) => mudar("semTags", e.target.value)}
          placeholder={t("separe por vírgula")}
        />
        <AvisoDeEtiquetas texto={campos.semTags} exclusao />
      </div>
      <div className="space-y-2">
        <Label htmlFor="silencio">{t("Sem falar com a gente há (dias)")}</Label>
        <Input
          id="silencio"
          type="number"
          min={1}
          value={campos.semInteracao}
          onChange={(e) => mudar("semInteracao", e.target.value)}
        />
      </div>
    </>
  );
}

export function CamposDeEtapaDoPublico({ campos, setCampos }: PropsDosCampos) {
  const t = useT();
  const mudar = mudador(setCampos);
  const funis = useFunis();
  const etapasDoPublico = useEtapas(campos.funilDoPublico || null);
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="pub-funil">{t("Com negócio no funil")}</Label>
        <select
          id="pub-funil"
          className={SELECT}
          value={campos.funilDoPublico}
          onChange={(e) => setCampos((atual) => ({ ...atual, funilDoPublico: e.target.value, etapaDoPublico: "" }))}
        >
          <option value="">{t("Qualquer um")}</option>
          {(funis.data ?? []).map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="pub-etapa">{t("Na etapa")}</Label>
        <select
          id="pub-etapa"
          className={SELECT}
          value={campos.etapaDoPublico}
          onChange={(e) => mudar("etapaDoPublico", e.target.value)}
          disabled={!campos.funilDoPublico}
        >
          <option value="">{t("Qualquer etapa")}</option>
          {(etapasDoPublico.data ?? []).map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </select>
      </div>
    </>
  );
}

export function CampoLimite({ campos, setCampos }: PropsDosCampos) {
  const t = useT();
  const mudar = mudador(setCampos);
  return (
    <div className="space-y-2">
      <Label htmlFor="limite">{t("Máximo de contatos nesta campanha")}</Label>
      <Input
        id="limite"
        type="number"
        min={1}
        max={5000}
        value={campos.limite}
        onChange={(e) => mudar("limite", e.target.value)}
      />
    </div>
  );
}

// ═══ Mensagem ═══

/** O texto (com as variáveis) ou o modelo aprovado, e a imagem. A prévia é à parte. */
export function CamposDoConteudo({
  campos,
  setCampos,
  cenario,
  campanhaId,
  onMiniatura,
  onMexerNaImagem,
  erroDoTexto,
  erroDoModelo,
  ajudaDaImagem,
  imagemTravada = false,
}: PropsDosCampos & {
  cenario: CenarioDaCampanha;
  campanhaId: string | null;
  onMiniatura: (url: string | null) => void;
  onMexerNaImagem?: () => void;
  erroDoTexto?: string | null;
  erroDoModelo?: string | null;
  /** Troca a ajuda da imagem; sem ela, a de sempre do formulário. */
  ajudaDaImagem?: string;
  /** Passo travado: a imagem também não aceita arquivo solto. */
  imagemTravada?: boolean;
}) {
  const t = useT();
  const mudar = mudador(setCampos);
  const { ehOficial, providerDoCanal, podeTerImagem } = cenario;
  const ajudaPadrao = ehOficial ? undefined : t("O texto da mensagem vai como legenda da imagem.");
  const ajuda = ajudaDaImagem ?? ajudaPadrao;
  // D-251: com imagem, o texto vira legenda e vai até 1024 (o 1º balão, quando divide).
  // Contador e aviso aqui, para o formulário e o passo 3 do assistente mostrarem igual.
  const comTetoDeLegenda = !ehOficial && legendaComTeto(campos);
  const legenda = comTetoDeLegenda ? legendaDosCampos(campos) : "";
  const legendaLonga = comTetoDeLegenda && legendaPassaDoTeto(legenda);
  // O erro do passo, quando há, já diz o motivo: o aviso da legenda não se repete.
  const avisoDaLegenda = legendaLonga && !erroDoTexto;
  return (
    <>
      {ehOficial ? (
        <>
          <ModeloDaCampanha
            channelSessionId={campos.canal}
            provider={providerDoCanal}
            valor={campos.modelo}
            onChange={(novo) => mudar("modelo", novo)}
            comImagemDaCampanha={campos.imagem !== null || campos.arquivoDaImagem !== null}
            mostrarPrevia={false}
          />
          {erroDoModelo && (
            <p id="modelo-erro" tabIndex={-1} data-erro-do-passo="" className="text-sm text-error-fg">
              {erroDoModelo}
            </p>
          )}
        </>
      ) : (
        <>
          <Textarea
            rows={6}
            value={campos.texto}
            onChange={(e) => mudar("texto", e.target.value)}
            placeholder={t("Escreva como você falaria com uma pessoa só.")}
            aria-label={t("Texto da mensagem")}
            {...(erroDoTexto
              ? { id: "texto", ...atributosDeErro("texto", erroDoTexto) }
              : avisoDaLegenda
                ? { "aria-invalid": true as const, "aria-describedby": "legenda-erro" }
                : {})}
          />
          {comTetoDeLegenda && (
            <p
              className={`text-right text-xs ${legendaLonga ? "text-error-fg" : "text-muted-foreground"}`}
              data-testid="contador-da-legenda"
            >
              {t("{n} de {teto}")
                .replace("{n}", String(legenda.trim().length))
                .replace("{teto}", String(TETO_DA_LEGENDA))}
            </p>
          )}
          {avisoDaLegenda && (
            <p id="legenda-erro" role="alert" className="text-sm text-error-fg">
              {t("Com imagem, o texto vira legenda e vai até 1024 caracteres.")}
            </p>
          )}
          <ErroDoCampo id="texto" erro={erroDoTexto} />
          <div className="space-y-1 text-sm text-muted-foreground">
            <p>{t("Você pode usar:")}</p>
            <ul className="space-y-1">
              {VARIAVEIS_DA_CAMPANHA.map((v) => (
                <li key={v}>
                  <button
                    type="button"
                    className="rounded-md bg-surface-elevated px-1 font-mono text-xs"
                    onClick={() => setCampos((atual) => ({ ...atual, texto: `${atual.texto}{{${v}}}` }))}
                  >
                    {`{{${v}}}`}
                  </button>{" "}
                  — {t(DESCRICAO_DA_VARIAVEL[v])}
                </li>
              ))}
            </ul>
            <p>{t('Para não depender do dado, ponha um texto de reserva: {{primeiro_nome|"aluno"}}.')}</p>
            <p>
              {t(
                "Quem não tiver o dado que a mensagem usa fica de fora, com o motivo na lista — mensagem com buraco não sai.",
              )}
            </p>
          </div>
        </>
      )}
      {podeTerImagem && (
        <ImagemDaCampanha
          campanhaId={campanhaId}
          valor={campos.imagem}
          editavel
          disabled={imagemTravada}
          onChange={(nova) => {
            onMexerNaImagem?.();
            mudar("imagem", nova);
          }}
          arquivoLocal={campos.arquivoDaImagem}
          onArquivoLocal={(arquivo) => {
            onMexerNaImagem?.();
            mudar("arquivoDaImagem", arquivo);
          }}
          onMiniatura={onMiniatura}
          {...(ajuda ? { ajudaExtra: ajuda } : {})}
        />
      )}
    </>
  );
}

/** "Como a pessoa vai ver": o balão com o texto (ou o modelo) e a imagem em cima. */
export function PreviaDoConteudo({
  campos,
  cenario,
  urlDaImagem,
}: {
  campos: CamposDaCampanha;
  cenario: CenarioDaCampanha;
  urlDaImagem: string | null;
}): ReactNode {
  const t = useT();
  const { ehOficial, modeloEscolhido, podeTerImagem } = cenario;
  const { modelo } = campos;
  if (ehOficial) {
    return (
      modeloEscolhido &&
      modelo && (
        <PreviaDaMensagemDaCampanha>
          <PreviaDoModelo
            previa={previaDoModeloComImagem(modeloEscolhido, modelo.variables, t, podeTerImagem ? urlDaImagem : null)}
            tom="neutro"
          />
        </PreviaDaMensagemDaCampanha>
      )
    );
  }
  return <PreviaDaMensagemDaCampanha texto={campos.texto} imagemUrl={podeTerImagem ? urlDaImagem : null} />;
}

// ═══ Quem responder ═══

export function CamposDeQuemResponde({ campos, setCampos }: PropsDosCampos) {
  const t = useT();
  const mudar = mudador(setCampos);
  const funis = useFunis();
  const etapas = useEtapas(campos.funil || null);
  const agentes = useAgentesPublicados();
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="funil">{t("Vira card no funil")}</Label>
          <select
            id="funil"
            className={SELECT}
            value={campos.funil}
            onChange={(e) => setCampos((atual) => ({ ...atual, funil: e.target.value, etapa: "" }))}
          >
            <option value="">{t("Funil do número (padrão)")}</option>
            {(funis.data ?? []).map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="etapa">{t("Na etapa")}</Label>
          <select
            id="etapa"
            className={SELECT}
            value={campos.etapa}
            onChange={(e) => mudar("etapa", e.target.value)}
            disabled={!campos.funil}
          >
            <option value="">{t("Primeira etapa do funil")}</option>
            {(etapas.data ?? [])
              .filter((e) => !e.is_won && !e.is_lost)
              .map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
          </select>
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="agente">{t("Quem atende a resposta")}</Label>
        <select id="agente" className={SELECT} value={campos.agente} onChange={(e) => mudar("agente", e.target.value)}>
          <option value="">{t("Agente publicado no número (padrão)")}</option>
          {(agentes.data ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <p className="text-sm text-muted-foreground">
          {t(
            "Vale só para conversas que nascem desta campanha: quem já falava com você continua com quem o atendia. Quem aborda precisa saber dizer de onde veio o contato — essa resposta tem de estar no material do agente escolhido.",
          )}
        </p>
      </div>
    </>
  );
}

// ═══ Ritmo ═══

export function CampoIntervalo({ campos, setCampos, cenario }: PropsDosCampos & { cenario: CenarioDaCampanha }) {
  const mudar = mudador(setCampos);
  return (
    // `key`: trocar de tipo zera o intervalo, e o campo precisa recomeçar junto.
    <IntervaloDaCampanha
      key={cenario.tipo}
      intervaloSegundos={campos.intervalo.valores.intervalo_segundos}
      variacaoSegundos={campos.intervalo.valores.intervalo_variacao_segundos}
      onChange={(valores, valido) => mudar("intervalo", { valores, valido })}
    />
  );
}

export function CamposDeTeto({ campos, setCampos }: PropsDosCampos) {
  const t = useT();
  const mudar = mudador(setCampos);
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="teto">{t("Máximo por dia")}</Label>
        <Input
          id="teto"
          type="number"
          min={1}
          value={campos.tetoDiario}
          onChange={(e) => mudar("tetoDiario", e.target.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="teto-hora">{t("Máximo por hora")}</Label>
        <Input
          id="teto-hora"
          type="number"
          min={1}
          value={campos.tetoHorario}
          onChange={(e) => mudar("tetoHorario", e.target.value)}
        />
      </div>
    </>
  );
}

export function CamposDeJanela({ campos, setCampos }: PropsDosCampos) {
  const t = useT();
  const mudar = mudador(setCampos);
  const erro = erroDaJanela(campos.janelaInicio, campos.janelaFim);
  // Com uma ponta só, o campo marcado é o vazio; fora de ordem, o do fim.
  const inicioErrado = erro !== null && campos.janelaInicio === "";
  const fimErrado = erro !== null && !inicioErrado;
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="janela-inicio">{t("Enviar só a partir das (hora)")}</Label>
        <Input
          id="janela-inicio"
          type="number"
          min={0}
          max={23}
          value={campos.janelaInicio}
          aria-invalid={inicioErrado || undefined}
          aria-describedby={inicioErrado ? "janela-erro" : undefined}
          onChange={(e) => mudar("janelaInicio", e.target.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="janela-fim">{t("Parar de enviar às (hora)")}</Label>
        <Input
          id="janela-fim"
          type="number"
          min={1}
          max={24}
          value={campos.janelaFim}
          aria-invalid={fimErrado || undefined}
          aria-describedby={fimErrado ? "janela-erro" : undefined}
          onChange={(e) => mudar("janelaFim", e.target.value)}
        />
        {erro && (
          <p id="janela-erro" role="alert" className="text-sm text-error-fg">
            {t(FRASE_DA_JANELA[erro])}
          </p>
        )}
      </div>
    </>
  );
}
