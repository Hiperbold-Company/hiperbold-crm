"use client";

/**
 * Formulários dos blocos do Instagram (automação de comentário): "Responder em
 * privado", "Responder no comentário" e "Confere se segue". O texto aceita
 * variáveis; quem confere o tamanho em bytes depois de renderizar é o canal.
 */
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import {
  MAX_BOTOES_DA_RESPOSTA_PRIVADA,
  MAX_TEXTO_COM_BOTOES,
  MAX_TEXTO_DA_RESPOSTA_AO_COMENTARIO,
  MAX_TITULO_DO_BOTAO_DA_RESPOSTA_PRIVADA,
  MAX_VERSOES_EXTRAS_DA_RESPOSTA_PUBLICA,
  urlDoBotaoValida,
  type BotaoDaRespostaPrivada,
  type InstagramPrivateReplyConfig,
  type InstagramPublicReplyConfig,
  type InstagramReplyConfig,
} from "@/lib/followup/graph-schema";
import { LinkIcon, Plus, Trash } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { AjudaDeVariaveis, Campo, type RespostaDisponivel } from "./comum";

/** Aviso fixo do bloco público (decisão do produto). */
export const AVISO_DA_RESPOSTA_PUBLICA =
  "Responder todos os comentários em público é lido como spam pela Meta. Use com moderação.";

function TextoDaResposta<C extends InstagramReplyConfig>({
  id,
  rotulo,
  config,
  onChange,
  respostas,
}: {
  id: string;
  rotulo: string;
  config: C;
  onChange: (c: C) => void;
  respostas?: RespostaDisponivel[];
}) {
  const t = useT();
  return (
    <Campo id={id} rotulo={rotulo}>
      <Textarea
        id={id}
        data-testid={id}
        rows={4}
        maxLength={MAX_TEXTO_DA_RESPOSTA_AO_COMENTARIO}
        value={config.text}
        onChange={(e) => onChange({ ...config, text: e.target.value })}
      />
      <p
        className={cn(
          "text-right text-xs",
          config.text.length > MAX_TEXTO_DA_RESPOSTA_AO_COMENTARIO
            ? "text-error-fg"
            : "text-text-muted",
        )}
      >
        {config.text.length} / {MAX_TEXTO_DA_RESPOSTA_AO_COMENTARIO}
      </p>
      <AjudaDeVariaveis
        respostas={respostas ?? []}
        onInserir={(v) =>
          onChange({
            ...config,
            text: `${config.text}${config.text && !config.text.endsWith(" ") ? " " : ""}${v}`,
          })
        }
        testId={`${id}-variaveis`}
      />
      <p className="text-xs text-text-muted">
        {t(
          "Do comentário: {{gatilho.autor_usuario}} (quem comentou) e {{gatilho.texto}} (o que escreveu).",
        )}
      </p>
    </Campo>
  );
}

/**
 * Grava os botões; lista vazia some da config (sem a chave `botoes`), como as
 * versões extras da resposta pública. Exportada para o teste de ida e volta.
 */
export function comBotoes(
  config: InstagramPrivateReplyConfig,
  botoes: BotaoDaRespostaPrivada[],
): InstagramPrivateReplyConfig {
  const { botoes: _antigos, ...resto } = config;
  return botoes.length > 0 ? { ...resto, botoes } : resto;
}

function BotoesDaResposta({
  config,
  onChange,
}: {
  config: InstagramPrivateReplyConfig;
  onChange: (c: InstagramPrivateReplyConfig) => void;
}) {
  const t = useT();
  const botoes = config.botoes ?? [];
  const cheio = botoes.length >= MAX_BOTOES_DA_RESPOSTA_PRIVADA;
  const gravar = (novos: BotaoDaRespostaPrivada[]) => onChange(comBotoes(config, novos));
  const trocar = (i: number, b: BotaoDaRespostaPrivada) => gravar(botoes.map((x, j) => (j === i ? b : x)));
  return (
    <div className="space-y-2" data-testid="instagram-privada-botoes">
      <p className="text-sm font-medium">{t("Botões (opcional)")}</p>
      {botoes.map((b, i) => {
        const n = i + 1;
        const id = `instagram-privada-botao-${n}`;
        const longo = b.titulo.length > MAX_TITULO_DO_BOTAO_DA_RESPOSTA_PRIVADA;
        const urlRuim = b.tipo === "link" && b.url.trim() !== "" && !urlDoBotaoValida(b.url.trim());
        return (
          <div key={n} className="space-y-1.5 rounded-sm border border-border p-2" data-testid={id}>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1 text-xs text-text-muted">
                {b.tipo === "link" && <LinkIcon className="size-3.5" aria-hidden />}
                {b.tipo === "link" ? t("Botão de link") : t("Botão de resposta")} {n}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid={`${id}-remover`}
                aria-label={`${t("Remover botão")} ${n}`}
                onClick={() => gravar(botoes.filter((_, j) => j !== i))}
              >
                <Trash className="size-4" aria-hidden />
              </Button>
            </div>
            <Input
              id={`${id}-titulo`}
              data-testid={`${id}-titulo`}
              aria-label={`${t("Texto do botão")} ${n}`}
              placeholder={t("Texto do botão")}
              maxLength={MAX_TITULO_DO_BOTAO_DA_RESPOSTA_PRIVADA}
              value={b.titulo}
              onChange={(e) => trocar(i, { ...b, titulo: e.target.value })}
            />
            <p className={cn("text-right text-xs", longo ? "text-error-fg" : "text-text-muted")}>
              {b.titulo.length} / {MAX_TITULO_DO_BOTAO_DA_RESPOSTA_PRIVADA}
            </p>
            {b.tipo === "link" && (
              <>
                <Input
                  id={`${id}-url`}
                  data-testid={`${id}-url`}
                  type="url"
                  inputMode="url"
                  aria-label={`${t("Endereço do link")} ${n}`}
                  placeholder="https://"
                  value={b.url}
                  onChange={(e) => trocar(i, { ...b, url: e.target.value })}
                />
                {urlRuim && (
                  <p className="text-xs text-error-fg">{t("O link precisa começar com https://")}</p>
                )}
              </>
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="instagram-privada-adicionar-botao-resposta"
          disabled={cheio}
          {...(cheio ? { title: t("Limite de 3 botões") } : {})}
          onClick={() => gravar([...botoes, { tipo: "resposta", titulo: "" }])}
        >
          <Plus className="size-4" aria-hidden />
          {t("Botão de resposta")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="instagram-privada-adicionar-botao-link"
          disabled={cheio}
          {...(cheio ? { title: t("Limite de 3 botões") } : {})}
          onClick={() => gravar([...botoes, { tipo: "link", titulo: "", url: "" }])}
        >
          <LinkIcon className="size-4" aria-hidden />
          {t("Botão de link")}
        </Button>
      </div>
      <p className="text-xs text-text-muted">
        {t(
          "O toque num botão de resposta chega como mensagem da pessoa, com o texto do botão. O botão de link abre o endereço. Com botões, a mensagem cabe em 640 caracteres.",
        )}
      </p>
      <p className="text-xs text-text-muted">
        {t("Se o Instagram recusar os botões, a mensagem sai só com o texto.")}
      </p>
    </div>
  );
}

export function RespostaPrivadaForm(props: {
  config: InstagramPrivateReplyConfig;
  onChange: (c: InstagramPrivateReplyConfig) => void;
  respostas?: RespostaDisponivel[];
}) {
  const t = useT();
  const comBotao = (props.config.botoes?.length ?? 0) > 0;
  return (
    <div className="space-y-3" data-testid="instagram-privada-form">
      <TextoDaResposta id="instagram-privada-texto" rotulo={t("Mensagem no Direct")} {...props} />
      {comBotao && props.config.text.length > MAX_TEXTO_COM_BOTOES && (
        <p className="text-xs text-error-fg" role="alert">
          {t("Com botões, a mensagem cabe em 640 caracteres.")}
        </p>
      )}
      <BotoesDaResposta config={props.config} onChange={props.onChange} />
      <p className="text-xs text-text-muted">
        {t("Uma resposta privada por comentário, em até 7 dias depois do comentário.")}
      </p>
    </div>
  );
}

export function RespostaPublicaForm(props: {
  config: InstagramPublicReplyConfig;
  onChange: (c: InstagramPublicReplyConfig) => void;
  respostas?: RespostaDisponivel[];
}) {
  const t = useT();
  const { config, onChange } = props;
  const extras = config.variations ?? [];
  const cheio = extras.length >= MAX_VERSOES_EXTRAS_DA_RESPOSTA_PUBLICA;
  /** Grava as versões extras; lista vazia some da config (sem a chave `variations`). */
  function gravarExtras(novas: string[]) {
    const { variations: _antigas, ...resto } = config;
    onChange(novas.length > 0 ? { ...resto, variations: novas } : resto);
  }
  return (
    <div className="space-y-3" data-testid="instagram-publica-form">
      <p
        className="rounded-sm border border-warning bg-warning-bg p-2 text-xs text-warning-fg"
        role="note"
      >
        {t(AVISO_DA_RESPOSTA_PUBLICA)}
      </p>
      <TextoDaResposta id="instagram-publica-texto" rotulo={t("Versão 1")} {...props} />
      {extras.map((v, i) => {
        const n = i + 2;
        const id = `instagram-publica-versao-${n}`;
        return (
          <Campo key={n} id={id} rotulo={`${t("Versão")} ${n}`}>
            <Textarea
              id={id}
              data-testid={id}
              rows={3}
              maxLength={MAX_TEXTO_DA_RESPOSTA_AO_COMENTARIO}
              value={v}
              onChange={(e) => gravarExtras(extras.map((x, j) => (j === i ? e.target.value : x)))}
            />
            <div className="flex items-center justify-between">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid={`instagram-publica-remover-versao-${n}`}
                aria-label={`${t("Remover versão")} ${n}`}
                onClick={() => gravarExtras(extras.filter((_, j) => j !== i))}
              >
                <Trash className="size-4" aria-hidden />
              </Button>
              <p
                className={cn(
                  "text-xs",
                  v.length > MAX_TEXTO_DA_RESPOSTA_AO_COMENTARIO
                    ? "text-error-fg"
                    : "text-text-muted",
                )}
              >
                {v.length} / {MAX_TEXTO_DA_RESPOSTA_AO_COMENTARIO}
              </p>
            </div>
          </Campo>
        );
      })}
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="instagram-publica-adicionar-versao"
        disabled={cheio}
        {...(cheio ? { title: t("Limite de 10 versões") } : {})}
        onClick={() => gravarExtras([...extras, ""])}
      >
        {t("Adicionar outra versão")}
      </Button>
      <p className="text-xs text-text-muted">
        {t(
          "Com mais de uma versão, cada comentário recebe uma delas, sorteada. Variar o texto ajuda a não parecer spam para o Instagram.",
        )}
      </p>
      <p className="text-xs text-text-muted">
        {t("Se houver resposta privada, ela vem antes desta no caminho.")}
      </p>
    </div>
  );
}

export function ConfereSeSegueForm() {
  const t = useT();
  return (
    <p className="text-sm text-text-muted" data-testid="instagram-segue-form">
      {t(
        "Confere se quem comentou segue o perfil. O Instagram só informa depois que a pessoa manda mensagem no Direct; antes disso, a saída é “Não deu para saber”.",
      )}
    </p>
  );
}
