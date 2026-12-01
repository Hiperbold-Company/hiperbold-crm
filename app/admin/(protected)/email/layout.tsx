import type { ReactNode } from "react";

import { LogDeEmails } from "./_log";

/**
 * O formulário do servidor de e-mail (page.tsx) e, abaixo dele, o registro dos e-mails enviados.
 * Fica no layout para a página seguir devolvendo só o formulário (a tela de SMTP é vigiada por
 * `tests/unit/tela-de-smtp-nao-devolve-a-senha.test.tsx`). O gate de platform admin é o do
 * layout de `(protected)` e o da rota `/api/v1/admin/email-log`.
 */
export default function EmailLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <LogDeEmails />
    </>
  );
}
