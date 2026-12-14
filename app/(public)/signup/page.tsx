import Link from "next/link";

import { EntrarComGoogle } from "@/components/auth/EntrarComGoogle";
import { SignupForm } from "@/components/auth/SignupForm";
import { Button } from "@/components/ui/button";
import { marcaDaSaida } from "@/lib/branding/saida";
import { turnstileSiteKey } from "@/lib/security/turnstile";
import { provaDoEmailConfere, verifyInviteToken } from "@/lib/auth/invite-token";
import { modoDeCadastro } from "@/lib/auth/politica-de-cadastro";
import { sanitizarPais } from "@/lib/auth/perfil-da-empresa-nova";
import { sanitizarCiclo, sanitizarPlano } from "@/lib/auth/plano-escolhido";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { compraPeloClienteDisponivel } from "@/lib/onboarding/precisa-pagar";
import { idiomaDoVisitante } from "@/lib/i18n/idiomaAnonimo";
import { traduzir } from "@/lib/i18n/dicionario";
import { lerCadastroNaTela, planoInicialDoSeletor } from "@/lib/cobranca/cadastro";
import { tituloDaTelaPublica } from "@/lib/i18n/titulo-da-tela-publica";

// A aba no idioma do visitante, como o corpo (`lib/i18n/titulo-da-tela-publica.ts`).
export const generateMetadata = () => tituloDaTelaPublica((t) => t("Criar conta"));

/**
 * Aceita `?invite=<token>`: é o caminho de quem foi convidado e ainda não tem
 * conta. Sem isso, essa pessoa criava uma conta comum, e o provisionamento —
 * sem encontrar vínculo nenhum — abria uma organização e a tornava admin dela.
 *
 * O token só é lido aqui para MONTAR a tela (esconder o nome da empresa, travar
 * o e-mail). Quem decide o que ele vale é o servidor, duas vezes: ao criar a
 * conta e ao confirmar o e-mail.
 *
 * ── A recusa por política (migration 0233) ──────────────────────────────────
 *
 * Quando a instalação está em `so_convite`, esta tela RECUSA em vez de mostrar
 * o formulário — mas só nesse modo, e só sem convite válido. Ela é a SUPERFÍCIE
 * da recusa, nunca a autoridade: `signUp()` e `/auth/confirm` recusam por conta
 * própria, porque esta tela é adulterável e a server action é chamável direto.
 *
 * Por que uma tela e não um 403 do proxy: um 403 cru não tem marca, não tem
 * idioma e não tem saída — é o `return` mudo que o invariante 6(c) do Sistema
 * Vivo proíbe, e é péssima primeira impressão de um produto que se vende pela
 * instalação. Medido: a regra de nginx que fazia isso numa instalação real
 * barrou junto o `/signup?invite=…`, porque proxy não sabe o que é um convite.
 */
export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string; v?: string | string[]; plano?: string | string[]; ciclo?: string | string[]; pais?: string | string[] }>;
}) {
  const { invite, v, plano: planoBruto, ciclo: cicloBruto, pais: paisBruto } = await searchParams;
  // O plano escolhido no site de vendas: só uma dica de forma validada; a tela de pagamento confere se está à venda.
  const plano = sanitizarPlano(planoBruto);
  // O ciclo do mesmo link: lista fechada (monthly, semiannual, yearly); fora dela, ignorado.
  const ciclo = sanitizarCiclo(cicloBruto);
  // O país do link para cliente de fora (`/signup?pais=US`): define a moeda e quem cobra.
  const pais = sanitizarPais(paisBruto);
  const payload = invite ? verifyInviteToken(invite) : null;
  // `v`: a prova de que o link veio pelo e-mail do convidado (D-204). Só atravessa o cadastro quando confere.
  const prova = payload && typeof v === "string" && provaDoEmailConfere(payload, v) ? v : undefined;
  const convite = invite && payload ? { token: invite, email: payload.email, prova } : undefined;
  const conviteExpirado = Boolean(invite) && !payload;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const idioma = await idiomaDoVisitante(
    (user?.user_metadata?.locale as string | undefined) ?? null,
  );
  const t = (texto: string) => traduzir(texto, idioma);
  // O nome da marca vem do resolvedor que LÊ O BANCO (`marcaDaSaida`: banco
  // acima do `.env`, e nunca lança) — `branding()` só veria a semente do `.env`,
  // e o convite não muda isso (#2511, mesmo defeito das páginas `/legal`).
  const marca = await marcaDaSaida(null);
  // Com plano oferecido, o seletor aparece. O Google não leva a escolha: ele
  // some enquanto não há plano padrão — o gatilho recusaria a empresa —, e com
  // padrão a empresa dele nasce no padrão. Sem plano nenhum, nasce isenta e o
  // Google fica (doc 146, opção B). O critério é o de `lib/cobranca/cadastro.ts`,
  // o mesmo do gatilho. Leitura que falha não esconde nada: quem recusa é a action.
  const cadastro = convite ? null : await lerCadastroNaTela(createAdminClient());
  const planos = cadastro?.oferecidos ?? [];
  const googleSemPlano = cadastro?.exigeEscolha ?? false;

  // Convite VÁLIDO passa em qualquer modo — é o ponto inteiro do convite.
  const modo = convite ? null : await modoDeCadastro();
  const soPorConvite = modo === "so_convite";
  // Hiperbold: o aceite dos Termos e o caminho "paga primeiro" só existem com a compra pelo cliente ligada.
  // Calculado aqui, no servidor; o convite nunca passa por isso (a conta é criada para aceitar o convite).
  const compraLigada = convite || soPorConvite ? false : await compraPeloClienteDisponivel(createAdminClient());

  if (soPorConvite) {
    return (
      <div className="space-y-6 text-center">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-semibold tracking-tight">
            {t("Cadastro apenas por convite")}
          </h1>
          <p className="text-sm text-muted-foreground">
            {conviteExpirado
              ? t(
                  "Esse convite expirou ou não é mais válido. Peça um novo a quem te convidou — esta instalação não aceita cadastro sem convite.",
                )
              : t(
                  "Esta instalação não aceita cadastro aberto. Se você foi convidado, use o link que chegou no seu e-mail — ele já vem com o convite.",
                )}
          </p>
        </div>
        <Button asChild className="w-full">
          <Link href="/login">{t("Entrar")}</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1.5 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">{t("Criar conta")}</h1>
        <p className="text-sm text-muted-foreground">
          {convite
            ? t("Crie sua senha para entrar na empresa que te convidou")
            : `${t("Comece a usar o")} ${marca.nome} ${t("em minutos")}`}
        </p>
        {modo === "com_aprovacao" && (
          <p className="text-sm text-muted-foreground">
            {t("Nesta instalação, a empresa só é criada depois da aprovação de quem administra.")}
          </p>
        )}
      </div>

      {conviteExpirado && (
        <p
          role="alert"
          className="rounded-md border border-warning/30 bg-warning-bg px-4 py-3 text-sm"
        >
          {t(
            "Esse convite expirou ou não é mais válido. Peça um novo a quem te convidou — criar uma conta agora abriria uma empresa nova, e não é isso que você quer.",
          )}
        </p>
      )}

      {/* A chave pública do Turnstile é lida aqui, em runtime: a imagem é construída sem ela (D-173). */}
      <SignupForm
        convite={convite}
        turnstileSiteKey={turnstileSiteKey()}
        plano={plano}
        ciclo={ciclo}
        pais={pais}
        compraLigada={compraLigada}
        planos={planos}
        planoInicial={planoInicialDoSeletor(planos, cadastro?.padraoId ?? null)}
      />
      {/* O convite atravessa o Google na URL de retorno: sem ele, quem foi
          convidado e cria a conta com Google ganharia uma empresa própria. */}
      {googleSemPlano ? (
        <p className="text-center text-xs text-muted-foreground">{t("Para garantir que o plano selecionado seja contratado, conclua o cadastro com e-mail e senha.")}</p>
      ) : (
        <>
          <EntrarComGoogle convite={convite?.token} pais={convite ? undefined : (pais ?? undefined)} />
          {planos.length > 0 && (
            <p className="text-center text-xs text-muted-foreground">{t("Com o Google, a empresa começa no plano padrão. Para escolher outro, use e-mail e senha.")}</p>
          )}
        </>
      )}

      <p className="text-center text-sm text-muted-foreground">
        {t("Já tem conta?")}{" "}
        <Link
          href={
            convite
              ? `/login?next=${encodeURIComponent(`/team/accept-invite/${convite.token}`)}`
              : "/login"
          }
          className="font-medium text-foreground underline underline-offset-4"
        >
          {t("Entrar")}
        </Link>
      </p>
    </div>
  );
}
