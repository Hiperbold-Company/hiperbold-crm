"use client";

/**
 * Ação "Avisar atendente no WhatsApp": quem recebe, a conexão que envia e o que
 * vai (modelo aprovado, ou texto onde o canal aceita). O telefone não é campo:
 * sai da conexão da pessoa ou, sem ela, do cadastro, e a ajuda diz isso.
 */
import { useState } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { channelLabel, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { useModelosAprovadosDoFluxo } from "@/hooks/followup/useModelosAprovadosDoFluxo";
import { useT } from "@/hooks/i18n/useT";
import type { AcaoDeAvisoNoWhatsapp } from "@/lib/automacoes/aviso-ao-atendente";
import { ehCanalDeWhatsapp } from "@/lib/channels/canal-de-whatsapp";
import { modoDeCampanhaDoCanal } from "@/lib/channels/capabilities";

import { AjudaDeVariaveis, Campo, Seletor, type Opcao, type RespostaDisponivel } from "./comum";

const MAXIMO_DE_PESSOAS = 10;
/** Nome e idioma juntos identificam o modelo na conexão; nenhum dos dois tem quebra de linha. */
const chaveDoModelo = (m: { name: string; language: string }) => `${m.name}\n${m.language}`;

const CONTEUDO_VAZIO = {
  template: { m: "template", name: "", language: "", values: {} },
  text: { m: "text", body: "" },
} as const satisfies Record<string, AcaoDeAvisoNoWhatsapp["content"]>;

export function CamposDeAvisarAtendente({
  prefixo,
  acao,
  onChange,
  membros,
  respostas,
}: {
  prefixo: string;
  acao: AcaoDeAvisoNoWhatsapp;
  onChange: (a: AcaoDeAvisoNoWhatsapp) => void;
  membros: Opcao[];
  respostas: RespostaDisponivel[];
}) {
  const t = useT();
  const canais = useChannelSessions();
  const conexoes = (canais.data ?? []).filter((c) => ehCanalDeWhatsapp(c.provider));
  const opcoesDeConexao: Opcao[] = conexoes.map((c) => ({ valor: c.id, rotulo: channelLabel(c, t) }));
  const idDaConexao = acao.channel_session_id;
  // A conexão salva que saiu da lista aparece, para poder ser trocada.
  if (idDaConexao && !conexoes.some((c) => c.id === idDaConexao)) {
    opcoesDeConexao.push({ valor: idDaConexao, rotulo: t("Conexão não encontrada") });
  }
  const modoDe = (id: string) =>
    modoDeCampanhaDoCanal(conexoes.find((c) => c.id === id)?.provider) === "text" ? "text" : "template";

  const pessoas = acao.to === "owner" ? [] : acao.to;
  // Pessoa salva que saiu da equipe continua visível, para poder ser desmarcada.
  const listaDePessoas: Opcao[] = [
    ...membros,
    ...pessoas
      .filter((id) => !membros.some((m) => m.valor === id))
      .map((id) => ({ valor: id, rotulo: t("Pessoa não encontrada") })),
  ];

  const trocarConexao = (id: string) => {
    if (id === idDaConexao) return;
    // Outro número tem outros modelos: o conteúdo recomeça no formato que ele aceita.
    onChange({ ...acao, channel_session_id: id, content: CONTEUDO_VAZIO[modoDe(id)] });
  };

  return (
    <>
      <Campo
        id={`${prefixo}-quem`}
        rotulo={t("Quem recebe")}
        ajuda={t(
          "O aviso vai para o número da conexão da pessoa no CRM. Se ela não tiver conexão, vai para o WhatsApp cadastrado em Agente de IA › Aviso no WhatsApp. Quem já usa o número que envia não recebe o aviso.",
        )}
      >
        <Seletor
          id={`${prefixo}-quem`}
          valor={acao.to === "owner" ? "owner" : "pessoas"}
          opcoes={[
            { valor: "owner", rotulo: t("Responsável do negócio") },
            { valor: "pessoas", rotulo: t("Pessoas da equipe") },
          ]}
          onChange={(v) => onChange({ ...acao, to: v === "owner" ? "owner" : [] })}
        />
      </Campo>
      {acao.to !== "owner" && (
        <fieldset className="space-y-1.5" data-testid={`${prefixo}-pessoas`}>
          <legend className="text-sm font-medium text-text">{t("Pessoas da equipe")}</legend>
          {listaDePessoas.map((p) => {
            const marcada = pessoas.includes(p.valor);
            return (
              <label
                key={p.valor}
                htmlFor={`${prefixo}-pessoa-${p.valor}`}
                className="flex items-center gap-2 text-sm text-text"
              >
                <Checkbox
                  id={`${prefixo}-pessoa-${p.valor}`}
                  checked={marcada}
                  disabled={!marcada && pessoas.length >= MAXIMO_DE_PESSOAS}
                  onChange={(e) =>
                    onChange({
                      ...acao,
                      to: e.target.checked
                        ? [...pessoas, p.valor]
                        : pessoas.filter((id) => id !== p.valor),
                    })
                  }
                />
                {p.rotulo}
              </label>
            );
          })}
          <p className="text-xs text-text-muted">{t("Escolha até 10 pessoas.")}</p>
        </fieldset>
      )}
      <Campo id={`${prefixo}-conexao`} rotulo={t("Conexão que envia")}>
        <Seletor
          id={`${prefixo}-conexao`}
          valor={idDaConexao}
          vazio={t("Escolha a conexão")}
          opcoes={opcoesDeConexao}
          onChange={trocarConexao}
        />
      </Campo>
      {canais.isError && (
        <p className="text-xs text-error-fg">{t("Não foi possível carregar as conexões.")}</p>
      )}
      {idDaConexao !== "" &&
        (acao.content.m === "text" ? (
          <TextoDoAviso
            prefixo={prefixo}
            valor={acao.content.body}
            onChange={(body) => onChange({ ...acao, content: { m: "text", body } })}
            respostas={respostas}
          />
        ) : (
          <ModeloDoAviso
            prefixo={prefixo}
            conexao={idDaConexao}
            conteudo={acao.content}
            onChange={(content) => onChange({ ...acao, content })}
            respostas={respostas}
          />
        ))}
    </>
  );
}

function TextoDoAviso({
  prefixo,
  valor,
  onChange,
  respostas,
}: {
  prefixo: string;
  valor: string;
  onChange: (body: string) => void;
  respostas: RespostaDisponivel[];
}) {
  const t = useT();
  return (
    <div className="space-y-1.5">
      <Campo id={`${prefixo}-texto`} rotulo={t("Texto do aviso")}>
        <Textarea
          id={`${prefixo}-texto`}
          maxLength={1000}
          value={valor}
          onChange={(e) => onChange(e.target.value)}
        />
      </Campo>
      <AjudaDeVariaveis
        respostas={respostas}
        testId={`${prefixo}-ajuda-variaveis`}
        onInserir={(variavel) => onChange(`${valor}${variavel}`)}
      />
    </div>
  );
}

type ConteudoDeModelo = Extract<AcaoDeAvisoNoWhatsapp["content"], { m: "template" }>;

function ModeloDoAviso({
  prefixo,
  conexao,
  conteudo,
  onChange,
  respostas,
}: {
  prefixo: string;
  conexao: string;
  conteudo: ConteudoDeModelo;
  onChange: (c: ConteudoDeModelo) => void;
  respostas: RespostaDisponivel[];
}) {
  const t = useT();
  const modelos = useModelosAprovadosDoFluxo(conexao);
  const [foco, setFoco] = useState<string | null>(null);
  const lista = modelos.data ?? [];
  const valor = conteudo.name ? chaveDoModelo(conteudo) : "";
  const escolhido = lista.find((m) => chaveDoModelo(m) === valor);
  const opcoes: Opcao[] = lista.map((m) => ({
    valor: chaveDoModelo(m),
    rotulo: `${m.name} (${m.language})`,
  }));
  // O modelo salvo que saiu da lista (pausado, apagado): continua visível, a publicação avisa.
  if (valor && !escolhido) {
    opcoes.push({ valor, rotulo: `${conteudo.name} (${conteudo.language})` });
  }
  const variaveis = escolhido?.variaveis ?? [];
  const valorDe = (chave: string) =>
    Object.hasOwn(conteudo.values, chave) ? (conteudo.values[chave] ?? "") : "";
  const definir = (chave: string, texto: string) =>
    onChange({ ...conteudo, values: { ...conteudo.values, [chave]: texto } });

  return (
    <>
      <Campo id={`${prefixo}-modelo`} rotulo={t("Modelo aprovado")}>
        <Seletor
          id={`${prefixo}-modelo`}
          valor={valor}
          vazio={modelos.isLoading ? t("Carregando…") : t("Escolha o modelo")}
          opcoes={opcoes}
          onChange={(v) => {
            const m = lista.find((x) => chaveDoModelo(x) === v);
            onChange(
              m
                ? {
                    m: "template",
                    name: m.name,
                    language: m.language,
                    values: Object.fromEntries(m.variaveis.map((x) => [x.chave, ""])),
                  }
                : CONTEUDO_VAZIO.template,
            );
          }}
        />
      </Campo>
      {modelos.isError && (
        <p className="text-xs text-error-fg">
          {t(
            "Não foi possível carregar os modelos aprovados. A escolha guardada será preservada; tente novamente.",
          )}
        </p>
      )}
      {modelos.isSuccess && lista.length === 0 && (
        <p className="text-xs text-text-muted">
          {t("Esta conexão não tem modelo aprovado que sirva para o aviso.")}
        </p>
      )}
      {modelos.isSuccess && valor && !escolhido && (
        <p className="text-xs text-error-fg">
          {t("O modelo escolhido não está mais disponível nesta conexão. Escolha outro.")}
        </p>
      )}
      {escolhido && (
        <div className="space-y-1">
          <p className="text-xs text-text-muted">{t("Prévia")}</p>
          <p
            className="whitespace-pre-line rounded-md border border-border p-2 text-sm text-text"
            data-testid={`${prefixo}-previa`}
          >
            {escolhido.texto}
          </p>
        </div>
      )}
      {variaveis.map((v, i) => (
        <div key={v.chave} className="space-y-1.5">
          <Label htmlFor={`${prefixo}-variavel-${i}`}>
            {t("Variável")} <span className="font-mono">{v.marcador}</span>
            {v.noCabecalho ? ` · ${t("no cabeçalho")}` : ""}
          </Label>
          <Input
            id={`${prefixo}-variavel-${i}`}
            data-testid={`${prefixo}-variavel-${i}`}
            maxLength={1000}
            placeholder="{{contact.name}}"
            value={valorDe(v.chave)}
            onFocus={() => setFoco(v.chave)}
            onChange={(e) => definir(v.chave, e.target.value)}
          />
        </div>
      ))}
      {variaveis.length > 0 && (
        <>
          {variaveis.some((v) => valorDe(v.chave).trim() === "") && (
            <p className="text-xs text-error-fg">
              {t("Preencha todas as variáveis antes de publicar.")}
            </p>
          )}
          <p className="text-xs text-text-muted">
            {t("Nome do lead: {{contact.name}}. Telefone do lead: {{contact.phone_number}}.")}{" "}
            {t("Se o dado estiver vazio no contato, a variável sai com um traço (—).")}
          </p>
          <AjudaDeVariaveis
            respostas={respostas}
            testId={`${prefixo}-ajuda-variaveis`}
            onInserir={(variavel) => {
              const alvo = variaveis.find((v) => v.chave === foco) ?? variaveis[variaveis.length - 1];
              if (alvo) definir(alvo.chave, `${valorDe(alvo.chave)}${variavel}`);
            }}
          />
        </>
      )}
    </>
  );
}
