"use client";

import { Checkbox } from "@/components/ui/checkbox";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm, useWatch, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { isRedirectError } from "next/dist/client/components/redirect-error";

import { useT } from "@/hooks/i18n/useT";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { idiomaDoCadastro } from "@/lib/i18n/idiomas";
import { fusoDoNavegador } from "@/lib/tempo/fuso-do-navegador";
import {
  signupSchemaDe,
  signupComConviteSchema,
  type SignupInput,
  type SignupSemAceiteInput,
  type SignupComConviteInput,
} from "@/lib/auth/schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { signUp } from "@/app/actions/auth/signUp";
import { recoverOrganization } from "@/app/actions/auth/recoverOrganization";
import { TurnstileWidget, useCaptcha } from "@/components/auth/TurnstileWidget";
import { Eye, EyeSlash } from "@/lib/ui/icons";
import { PasswordStrength } from "@/components/auth/PasswordStrength";
import { AvisoSemResposta, useEnvioComTeto } from "@/components/auth/teto-da-espera";
import type { PlanoDoCadastro } from "@/lib/cobranca/cadastro";
import { termosDoPais } from "@/lib/legal/termos-do-pais";

/**
 * Convite em curso: a conta está sendo criada para ACEITAR um convite, não para
 * abrir uma empresa. Muda duas coisas na tela — some o campo "Nome da empresa"
 * (a empresa já existe; pedir seria mandar a pessoa batizar a organização de
 * outra gente) e o e-mail fica travado no do convite.
 */
export interface ConviteDoSignup {
  token: string;
  email: string;
  /** O `v` do link do e-mail do convite (D-204): atravessa o cadastro até o aceite. Nunca vai à server action. */
  prova?: string;
}

export function SignupForm({
  convite,
  turnstileSiteKey,
  plano,
  ciclo,
  pais,
  compraLigada = false,
  planos = [],
  planoInicial,
}: {
  convite?: ConviteDoSignup;
  turnstileSiteKey?: string | null;
  /** O `?plano=` do site, já sanitizado pela página (`lib/auth/plano-escolhido.ts`). Só uma dica. */
  plano?: string | null;
  /** O `?ciclo=` do site, já checado contra a lista fechada pela página (`sanitizarCiclo`). Só uma dica. */
  ciclo?: string | null;
  /** O `?pais=` do link, já conferido pela página (`sanitizarPais`): a empresa nasce nesse país. */
  pais?: string | null;
  /**
   * A compra do plano pelo cliente está LIGADA nesta instalação (calculado no servidor pela página)? Só então
   * o cadastro pede o aceite dos Termos e segue o caminho "paga primeiro". Desligada (instalação própria), o
   * formulário é o de antes: sem checkbox novo e, com a sessão já aberta, a saída é `/get-started`.
   */
  compraLigada?: boolean;
  planos?: readonly PlanoDoCadastro[];
  /** O plano padrão quando ele é oferecido — "sem mexer, vale o padrão" —, senão o primeiro. */
  planoInicial?: string;
}) {
  const t = useT();
  const idioma = useIdioma();
  const captcha = useCaptcha(turnstileSiteKey);
  const router = useRouter();
  const { pendente: isPending, semResposta, enviar } = useEnvioComTeto();
  const [serverError, setServerError] = useState<string | null>(null);
  const [contaExistente, setContaExistente] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [showPasswordConfirm, setShowPasswordConfirm] = useState(false);

  const {
    register,
    handleSubmit,
    control,
    formState: { errors },
  } = useForm<SignupInput & { full_name: string }>({
    // O formulário tem UM tipo e DOIS contratos, e agora os dois contratos têm
    // um campo que o outro não tem: `org_name` só no caminho de quem abre
    // empresa, `full_name` só no de quem foi convidado. O resolver troca; o
    // tipo do form é a união larga dos dois, e cada campo só é renderizado —
    // e só é enviado — no modo a que pertence. O `as unknown as` existe porque
    // os dois contratos deixaram de se sobrepor o bastante para o TypeScript
    // aceitar a conversão direta.
    resolver: (convite
      ? zodResolver(signupComConviteSchema)
      : zodResolver(signupSchemaDe(compraLigada))) as unknown as Resolver<SignupInput & { full_name: string }>,
    defaultValues: {
      full_name: "",
      org_name: "",
      cobranca_plan_id: planoInicial,
      email: convite?.email ?? "",
      password: "",
      password_confirm: "",
      // Desmarcado de partida: o aceite é um ato da pessoa (o valor inicial só existe para o tipo fechar).
      ...(compraLigada ? { aceite_termos: false as unknown as true } : {}),
      plano_escolhido: plano ?? undefined,
      ciclo_escolhido: ciclo ?? undefined,
    },
  });
  const password = useWatch({ control, name: "password" });

  const onSubmit = (values: SignupInput & { full_name: string }) => {
    if (!captcha.pronto) return;
    setServerError(null);
    // No modo convite o e-mail do formulário é readonly, e readonly no
    // cliente não vale nada: quem confere de novo é o servidor.
    const { aceite_termos, ...semAceite } = values;
    const entrada: SignupInput | SignupSemAceiteInput | SignupComConviteInput = convite
      ? {
          full_name: values.full_name,
          email: convite.email,
          password: values.password,
          password_confirm: values.password_confirm,
        }
      : { ...semAceite, ...(compraLigada ? { aceite_termos } : {}), plano_escolhido: plano ?? undefined, ciclo_escolhido: ciclo ?? undefined };
    // O idioma do visitante e o fuso do navegador: a empresa nasce com eles
    // quando o e-mail for confirmado (`lib/auth/perfil-da-empresa-nova.ts`).
    // `idiomaDoCadastro`: a tela pode estar no padrão por corte (espanhol e
    // inglês fora do seletor), e aí quem decide é o navegador.
    const pistas = { idioma: idiomaDoCadastro(idioma, navigator.languages), fuso: fusoDoNavegador(), ...(pais ? { pais } : {}) };
    const acao = () => signUp(entrada, convite?.token, captcha.token ?? undefined, pistas);
    void enviar(acao, async (res) => {
      // Token de uso único: gasto aqui, o widget gera outro para a próxima tentativa.
      if (captcha.ativo && !res.ok) captcha.renovar();
      if (res.ok) {
        /**
         * ⚠️ O PROVEDOR JÁ DEIXOU A PESSOA ENTRAR — não existe e-mail para ela
         * esperar. Acontece quando "Confirm email" está desligado no provedor
         * de auth, que é uma escolha do operador da instalação e não um defeito
         * dele; o defeito é a tela abaixo, que manda "abra o e-mail e clique no
         * link" para quem já está autenticado. Sem este desvio a pessoa fica
         * parada nessa instrução para sempre: logada, sem organização, e sem
         * motivo nenhum para descobrir sozinha que a saída existe em
         * `/get-started`. Medido com um cliente real travado — achado de
         * @KIRAzinx566.
         *
         * O destino separa as duas naturezas de cadastro, com o dado que esta
         * tela já tem em mãos: quem veio de um convite vai ACEITAR o convite
         * (dar organização própria a essa pessoa é o erro que
         * `decidirConviteDoSignup` existe para evitar); quem se cadastrou por
         * conta própria vai à recuperação, que é o caminho auditado e com teto
         * de tentativas — e não uma segunda porta de provisionamento.
         */
        if (res.sessao_ativa) {
          if (convite) {
            router.replace(`/team/accept-invite/${convite.token}${convite.prova ? `?v=${convite.prova}` : ""}`);
            return;
          }
          // Compra pelo cliente desligada: o caminho de sempre (a recuperação em `/get-started`).
          if (!compraLigada) {
            router.replace("/get-started");
            return;
          }
          // Hiperbold (15/10/2026): a empresa é criada aqui mesmo, com o nome que
          // a pessoa acabou de digitar, pela MESMA ação auditada de `/get-started`
          // (com teto de tentativas e as guardas de modo de cadastro). Em sucesso a
          // ação redireciona sozinha para `/onboarding`, que leva ao pagamento;
          // qualquer recusa cai na tela de `/get-started`, como antes.
          //
          // ⚠️ No Next 16 o redirect de uma server action chamada do CLIENTE REJEITA a promise (é assim que a
          // navegação chega ao RedirectBoundary): `.catch(() => ({ ok: false }))` engolia o SUCESSO e ainda
          // mandava para `/get-started`. Rejeição por redirect = a navegação já está em curso, não se faz
          // nada; qualquer outra rejeição é falha de verdade e cai na saída.
          const nome = (values as { org_name?: string }).org_name?.trim();
          if (!nome) {
            router.replace("/get-started");
            return;
          }
          let criada: Awaited<ReturnType<typeof recoverOrganization>> | undefined;
          try {
            criada = await recoverOrganization(nome);
          } catch (erro) {
            if (isRedirectError(erro)) return;
            router.replace("/get-started");
            return;
          }
          if (criada && !criada.ok) router.replace("/get-started");
          return;
        }
        setSentTo(values.email);
        return;
      }
      if (res.error === "rate_limited") {
        setServerError(t("Muitas tentativas. Aguarde alguns minutos."));
      } else if (res.error === "validation_error") {
        // As recusas do plano e da senha dizem o que fazer: "confira os campos" não diz.
        const recusaDoPlano = (res.details?.cobranca_plan_id as string[] | undefined)?.[0];
        const recusaDaSenha = (res.details?.password as string[] | undefined)?.[0];
        setServerError(
          t(
            recusaDoPlano === "plano_indisponivel"
              ? "Esse plano não está mais disponível. Recarregue a página e escolha outro."
              : recusaDoPlano === "plano_obrigatorio"
                ? "Não foi possível carregar os planos agora. Recarregue a página e escolha um plano."
                : (recusaDaSenha ?? "Dados inválidos. Confira os campos."),
          ),
        );
      } else if (res.error === "captcha_failed") {
        setServerError(t("Não foi possível confirmar a verificação de segurança. Tente novamente."));
      } else if (res.error === "conta_ja_existe" && convite) {
        // Ramo próprio porque o `else` mandava "Tente novamente" — e tentar de
        // novo nunca funciona quando a conta já existe. Em vez da mensagem,
        // a SAÍDA: entrar levando o convite pendurado, para cair no aceite e
        // não na tela inicial (que, para quem foi revogado, é a tela de acesso
        // revogado, com um botão Sair e mais nada).
        setContaExistente(true);
      } else if (res.error === "somente_convite") {
        // Ramo próprio porque o `else` diria "Tente novamente", e aqui tentar
        // de novo nunca vai funcionar — é política, não falha transitória.
        setServerError(
          t(
            "Esta instalação aceita cadastro apenas por convite. Se você foi convidado, use o link que chegou no seu e-mail.",
          ),
        );
      } else if (res.error === "email_indisponivel") {
        // Sem "Tente novamente": o e-mail de confirmação não sai enquanto a
        // instalação não tiver e-mail configurado, e só quem administra resolve.
        setServerError(
          t(
            convite
              ? "Não conseguimos enviar o e-mail de confirmação, porque o envio de e-mails desta instalação não está configurado. Tentar de novo não resolve: avise quem convidou você."
              : "Não conseguimos enviar o e-mail de confirmação, porque o envio de e-mails desta instalação não está configurado. Tentar de novo não resolve: avise quem administra o sistema.",
          ),
        );
      } else {
        setServerError(t("Não foi possível criar a conta. Tente novamente."));
      }
    });
  };

  if (contaExistente && convite) {
    const destino = `/login?next=${encodeURIComponent(`/team/accept-invite/${convite.token}${convite.prova ? `?v=${convite.prova}` : ""}`)}`;
    return (
      <div className="space-y-4 rounded-md border bg-muted/40 px-4 py-6 text-center" role="status">
        <p className="text-sm font-medium">{t("Você já tem uma conta com este e-mail")}</p>
        <p className="text-sm text-muted-foreground">
          {t("Entre com ela para aceitar o convite — não é preciso criar outra.")}
        </p>
        <Button asChild className="w-full">
          <Link href={destino}>{t("Entrar e aceitar o convite")}</Link>
        </Button>
      </div>
    );
  }

  if (sentTo) {
    return (
      <div className="space-y-2 rounded-md border bg-muted/40 px-4 py-6 text-center" role="status">
        <p className="text-sm font-medium">{t("Confirme seu e-mail")}</p>
        <p className="text-sm text-muted-foreground">
          {t("Enviamos um link de confirmação para")} <strong>{sentTo}</strong>.{" "}
          {t("Abra o e-mail e clique no link para ativar sua conta.")}
        </p>
      </div>
    );
  }

  return (
    <form method="post" onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
      {/*
        Só no modo CONVITE. Quem abre a própria empresa dá o nome no onboarding;
        quem é convidado pula o onboarding e ficava sem nome para sempre —
        aparecendo como um pedaço do identificador interno em toda tela que o
        nomeia (medido no diálogo de transferir conversa, em produção).
      */}
      {convite && (
        <div className="space-y-1.5">
          <Label htmlFor="full_name">{t("Seu nome")}</Label>
          <Input
            id="full_name"
            type="text"
            autoComplete="name"
            autoFocus
            aria-invalid={errors.full_name ? true : undefined}
            {...register("full_name")}
          />
          {errors.full_name && (
            <p className="text-xs text-destructive">{t(errors.full_name.message ?? "")}</p>
          )}
        </div>
      )}
      {!convite && (
        <div className="space-y-1.5">
          <Label htmlFor="org_name">{t("Nome da empresa")}</Label>
          <Input
            id="org_name"
            type="text"
            autoComplete="organization"
            autoFocus
            aria-invalid={errors.org_name ? true : undefined}
            {...register("org_name")}
          />
          {errors.org_name && (
            <p className="text-xs text-destructive">{t(errors.org_name.message ?? "")}</p>
          )}
        </div>
      )}
      {!convite && planos.length > 0 && (
        <div className="space-y-1.5">
          <Label htmlFor="cobranca_plan_id">{t("Plano")}</Label>
          <select id="cobranca_plan_id" className="h-10 w-full rounded-md border bg-background px-3 text-sm" {...register("cobranca_plan_id")}>
            {planos.map((plano) => (
              <option key={plano.id} value={plano.id}>
                {plano.nome} — {new Intl.NumberFormat(undefined, { style: "currency", currency: "BRL" }).format(plano.preco_cents / 100)} / {plano.intervalo === "ano" ? t("ano") : t("mês")}
                {plano.trial_dias > 0 ? ` · ${plano.trial_dias} ${t("dias de teste")}` : ` · ${t("sem período de teste")}`}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="email">{t("Email")}</Label>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          // O convite vale para UM endereço. Deixar editável convidaria a
          // trocar e receber "email_divergente" depois de preencher tudo.
          readOnly={Boolean(convite)}
          aria-invalid={errors.email ? true : undefined}
          {...register("email")}
        />
        {errors.email && (
          <p className="text-xs text-destructive">{t(errors.email.message ?? "")}</p>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="password">{t("Senha")}</Label>
        <div className="relative">
          <Input
            id="password"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            className="pr-12"
            aria-invalid={errors.password ? true : undefined}
            {...register("password")}
          />
          <button
            type="button"
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:outline-hidden focus-visible:ring-inset"
            aria-pressed={showPassword}
            onClick={() => setShowPassword((visible) => !visible)}
          >
            {/* Nome em sr-only, não aria-label: getByLabel(/senha/i) casa aria-label e acharia o botão junto do campo. */}
            <span className="sr-only">{t(showPassword ? "Ocultar senha" : "Mostrar senha")}</span>
            {showPassword ? <EyeSlash size={20} aria-hidden /> : <Eye size={20} aria-hidden />}
          </button>
        </div>
        {errors.password && (
          <p className="text-xs text-destructive">{t(errors.password.message ?? "")}</p>
        )}
        <PasswordStrength password={password} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="password_confirm">{t("Confirmar senha")}</Label>
        <div className="relative">
          <Input
            id="password_confirm"
            type={showPasswordConfirm ? "text" : "password"}
            autoComplete="new-password"
            className="pr-12"
            aria-invalid={errors.password_confirm ? true : undefined}
            {...register("password_confirm")}
          />
          <button
            type="button"
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:outline-hidden focus-visible:ring-inset"
            aria-pressed={showPasswordConfirm}
            onClick={() => setShowPasswordConfirm((visible) => !visible)}
          >
            <span className="sr-only">
              {t(
                showPasswordConfirm
                  ? "Ocultar confirmação da senha"
                  : "Mostrar confirmação da senha",
              )}
            </span>
            {showPasswordConfirm ? (
              <EyeSlash size={20} aria-hidden />
            ) : (
              <Eye size={20} aria-hidden />
            )}
          </button>
        </div>
        {errors.password_confirm && (
          <p className="text-xs text-destructive">{t(errors.password_confirm.message ?? "")}</p>
        )}
      </div>
      {!convite && compraLigada && (
        <div className="space-y-1.5">
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              id="aceite_termos"
              className="mt-1"
              aria-invalid={errors.aceite_termos ? true : undefined}
              {...register("aceite_termos")}
            />
            <span>
              {t("Li e aceito os")}{" "}
              <a className="underline" href={termosDoPais(pais).linkDosTermos} target="_blank" rel="noreferrer">
                {t("Termos de Uso")}
              </a>{" "}
              {t("e a")}{" "}
              <a className="underline" href={termosDoPais(pais).linkDaPrivacidade} target="_blank" rel="noreferrer">
                {t("Política de Privacidade")}
              </a>
              .
            </span>
          </label>
          {errors.aceite_termos && (
            <p className="text-xs text-destructive">{t(errors.aceite_termos.message ?? "")}</p>
          )}
        </div>
      )}
      {serverError && (
        <div
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          role="alert"
        >
          {serverError}
        </div>
      )}
      {turnstileSiteKey && (
        <TurnstileWidget
          siteKey={turnstileSiteKey}
          onToken={captcha.setToken}
          resetKey={captcha.resetKey}
        />
      )}
      {semResposta && <AvisoSemResposta />}
      <Button type="submit" className="w-full" disabled={isPending || !captcha.pronto}>
        {isPending ? t("Criando conta...") : t("Criar conta")}
      </Button>
    </form>
  );
}
