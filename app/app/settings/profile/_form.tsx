"use client";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updateProfile } from "@/app/actions/settings/updateProfile";
import { ehAvatarEnviado } from "@/lib/profile/avatar";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDasConfiguracoes } from "@/lib/redesign/configuracoes";
import { IDIOMAS_COM_TEXTO, IDIOMAS_VISIVEIS } from "@/lib/i18n/registro";
import {
  profileSchema,
  SEM_PREFERENCIA_DE_IDIOMA,
  type Locale,
} from "@/lib/schemas/settings";
import { FUSOS_OFERECIDOS } from "@/lib/tempo/fusos";
import { FotoDoPerfil } from "./_foto";

// A mesma lista de toda tela de fuso — ver `lib/tempo/fusos.ts`.
const TIMEZONES = FUSOS_OFERECIDOS.map((f) => f.codigo);

interface Props {
  email: string;
  initialFullName: string | null;
  initialAvatarUrl: string | null;
  initialLocale: Locale | typeof SEM_PREFERENCIA_DE_IDIOMA;
  initialTimezone: string;
}

export function ProfileForm({
  email,
  initialFullName,
  initialAvatarUrl,
  initialLocale,
  initialTimezone,
}: Props) {
  const t = useT();
  const rd = useMarcaDasConfiguracoes();
  const [fullName, setFullName] = useState(initialFullName ?? "");
  const [locale, setLocale] = useState<Locale | typeof SEM_PREFERENCIA_DE_IDIOMA>(initialLocale);
  const [timezone, setTimezone] = useState(initialTimezone);
  const [foto, setFoto] = useState(initialAvatarUrl);
  const linkInicial = ehAvatarEnviado(initialAvatarUrl) ? "" : (initialAvatarUrl ?? "");
  const [link, setLink] = useState(linkInicial);
  // O link só vai no "Salvar" se a pessoa mexeu nele: mandar o valor de sempre desfaria a foto
  // enviada depois que esta tela abriu.
  const [linkMudou, setLinkMudou] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = profileSchema.safeParse({
      full_name: fullName || null,
      locale,
      timezone,
      ...(linkMudou ? { avatar_url: link || null } : {}),
    });
    if (!parsed.success) {
      toast.error(t("Dados inválidos."));
      return;
    }
    startTransition(async () => {
      const r = await updateProfile(parsed.data);
      if (r.ok) {
        toast.success(t("Perfil atualizado."));
        if (linkMudou) {
          setFoto(link || null);
          setLinkMudou(false);
        }
      }
      else toast.error(`${t("Erro")}: ${r.error}`);
    });
  }

  return (
    <form onSubmit={handleSubmit} className="max-w-xl">
      <Card data-rd-configuracoes={rd("cartao")} className="space-y-4 p-6">
        <FotoDoPerfil
          nome={initialFullName}
          email={email}
          foto={foto}
          aoTrocarFoto={(url) => {
            setFoto(url);
            setLink("");
            setLinkMudou(false);
          }}
          link={link}
          aoMudarLink={(v) => {
            setLink(v);
            setLinkMudou(true);
          }}
        />
        <div className="space-y-2">
          <Label htmlFor="email">{t("Email")}</Label>
          <Input id="email" value={email} disabled />
          <p className="text-xs text-muted-foreground">
            {t("Trocar email — em breve.")}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="full_name">{t("Nome completo")}</Label>
          <Input
            id="full_name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            maxLength={120}
          />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="locale">{t("Idioma")}</Label>
            <Select value={locale} onValueChange={(v) => setLocale(v as Locale)}>
              <SelectTrigger id="locale">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={SEM_PREFERENCIA_DE_IDIOMA}>
                  {t("Seguir o idioma da empresa")}
                </SelectItem>
                {/* A lista vem do registro, e só com o que o nível deixa
                    aparecer. Oferecer um idioma que não muda a tela é prometer
                    o que ela não cumpre — `en-US` saiu por isso, e um idioma
                    em construção fica fora pela mesma razão. */}
                {idiomasDoSeletor(initialLocale).map(({ codigo, nomeNativo }) => (
                  <SelectItem key={codigo} value={codigo}>
                    {nomeNativo}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="timezone">{t("Fuso horário")}</Label>
            <Select value={timezone} onValueChange={setTimezone}>
              <SelectTrigger id="timezone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TIMEZONES.map((tz) => (
                  <SelectItem key={tz} value={tz}>
                    {tz}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div data-rd-configuracoes={rd("barra-de-salvar")} className="flex sm:justify-end">
          <Button type="submit" disabled={isPending} className="w-full sm:w-auto">
            {isPending ? t("Salvando…") : t("Salvar")}
          </Button>
        </div>
      </Card>
    </form>
  );
}

// Espanhol e inglês saíram do seletor (17/11/2026), mas quem já tinha um deles gravado
// continua vendo-o aqui: sem isso o Select mostraria pt-BR e salvar outro campo
// trocaria o idioma da conta sem a pessoa ter pedido.
function idiomasDoSeletor(gravado: string) {
  if (IDIOMAS_VISIVEIS.some((i) => i.codigo === gravado)) return IDIOMAS_VISIVEIS;
  // Só um idioma que o produto ainda escreve (`IDIOMAS`: es, en); nunca tr nem zh-CN.
  const extra = IDIOMAS_COM_TEXTO.find((i) => i.codigo === gravado);
  return extra ? [...IDIOMAS_VISIVEIS, extra] : IDIOMAS_VISIVEIS;
}
