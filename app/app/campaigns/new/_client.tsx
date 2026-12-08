"use client";
/**
 * Criar campanha (PRD §8).
 *
 * ═══ Por que SEÇÕES e não um wizard de cinco passos ═══
 *
 * O PRD recomenda o wizard; a ordem das perguntas aqui é a mesma dele
 * (Informações → Público → Mensagem → Entrega), mas numa página só. O wizard
 * acrescentaria estado de passo, navegação entre passos e rascunho parcial
 * gravado a cada etapa — máquina para um formulário que cabe numa tela. O que
 * ele daria de útil, que é não deixar apertar "enviar" antes de conferir, já
 * existe: criar uma campanha cria um RASCUNHO, e preparar/testar/iniciar são
 * ações da tela de detalhe, cada uma com sua confirmação.
 *
 * A prévia do público fica ao lado do filtro, e não depois: o número que o
 * operador precisa ver antes de apertar é "quantas pessoas isto pega".
 *
 * As seções são as MESMAS da edição (`FormularioDaCampanha`). O que é só da
 * criação: a imagem escolhida fica na memória e sobe depois do POST, porque a
 * rota de upload precisa do id da campanha. Se a imagem falhar, a campanha já
 * existe — vai para a edição com o aviso, nunca se perde.
 */
import { useRouter } from "next/navigation";

import { useCriarCampanha } from "@/hooks/campanhas/useCampanhas";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";

import { AssistenteDaCampanha } from "../_components/assistente/AssistenteDaCampanha";
import { CAMPOS_INICIAIS, corpoDaCampanha, type CamposDaCampanha } from "../_components/camposDaCampanha";
import { FormularioDaCampanha, type ContextoAoSalvar } from "../_components/FormularioDaCampanha";
import { ligarImagemNaCampanhaNova } from "../_components/ligarImagemNaCampanhaNova";

export function NovaCampanha() {
  // Com o redesign ligado a criação é o assistente em passos, numa gaveta.
  const redesign = useRedesign();
  return redesign ? <NovaCampanhaNoAssistente /> : <NovaCampanhaNoFormulario />;
}

function NovaCampanhaNoAssistente() {
  const router = useRouter();
  return (
    <AssistenteDaCampanha
      modo="criar"
      inicial={CAMPOS_INICIAIS}
      campanhaId={null}
      onFechar={() => router.push("/app/campaigns")}
    />
  );
}

function NovaCampanhaNoFormulario() {
  const t = useT();
  const router = useRouter();
  const criar = useCriarCampanha();

  async function salvar(campos: CamposDaCampanha, ctx: ContextoAoSalvar) {
    // Falha AQUI lança: nada foi criado e o formulário reabre.
    const criada = await criar.mutateAsync(corpoDaCampanha(campos, ctx));
    // Daqui em diante a campanha existe: nada lança, e o pior caso é a edição com o aviso.
    let imagemOk = true;
    if (ctx.podeTerImagem && campos.arquivoDaImagem) {
      imagemOk = (await ligarImagemNaCampanhaNova(criada.id, campos.arquivoDaImagem)).ok;
    }
    router.push(imagemOk ? `/app/campaigns/${criada.id}` : `/app/campaigns/${criada.id}/edit?erro_imagem=1`);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Nova campanha")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("Isto cria um rascunho. Nada é enviado antes de você preparar a lista e iniciar.")}
        </p>
      </header>
      <FormularioDaCampanha
        inicial={CAMPOS_INICIAIS}
        campanhaId={null}
        rotuloDeSalvar={t("Salvar rascunho")}
        onSalvar={salvar}
        onCancelar={() => router.push("/app/campaigns")}
      />
    </div>
  );
}
