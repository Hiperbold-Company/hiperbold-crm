/** Fase 6, correções da revisão (itens 1, 3 e 5). */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { ContactDetailClient } from "@/app/app/contacts/[id]/_client";
import zh from "@/lib/i18n/traducoes/zh-CN.json";
import { traduzir } from "@/lib/i18n/dicionario";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import type { Contact } from "@/lib/types/contacts";

import { frasesPorVariavel } from "./helpers/rotulo-por-variavel";
import { RAIZ_DO_REPO } from "./helpers/varrer-codigo";

const ORG = { orgId: "org-1", name: "Loja", role: "admin", cliente_pela_agenda: false };
const USER = { id: "u-1", is_platform_admin: false, support: null };

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ORG,
  useAuth: () => ({ user: USER, activeOrg: ORG }),
  // "Salvar na agenda do celular" (contatos.exportar): fora do escopo destes casos.
  usePermission: () => false,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/hooks/contacts/useContact", () => ({
  useContact: () => ({
    isLoading: false,
    isError: false,
    data: { data: contato },
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null }),
}));
vi.mock("@/components/contacts/TimelineView", () => ({ TimelineView: () => null }));
vi.mock("@/components/contacts/EditContactDialog", () => ({ EditContactDialog: () => null }));
vi.mock("@/components/contacts/AnonymizeDialog", () => ({ AnonymizeDialog: () => null }));
vi.mock("@/components/contacts/PropostasDeDado", () => ({ PropostasDeDado: () => null }));
vi.mock("@/components/kanban/ConversaNoDossie", () => ({ ConversaNoDossie: () => null }));
vi.mock("@/components/voice/DialButton", () => ({ DialButton: () => null }));

const BASE = {
  id: "c-1",
  organization_id: "org-1",
  name: "Joana Prado",
  display_name: "Joana",
  email: null,
  email_normalized: null,
  phone_number: "+5511999998888",
  cpf_hash: null,
  birthdate: null,
  is_blocked: false,
  is_personal: false,
  blocked_reason: null,
  is_anonymized: false,
  anonymized_at: null,
  is_merged_into: null,
  merged_at: null,
  consent: {},
  tags: [],
  source: "whatsapp",
  source_metadata: {},
  custom_fields: {},
  created_at: "2026-01-01T10:00:00.000Z",
  updated_at: "2026-01-01T10:00:00.000Z",
  last_activity_at: null,
  first_service_at: null,
  ai_opt_out: false,
} satisfies Contact;

let contato: Contact = BASE;

describe("a frase com data é uma frase só (item 1)", () => {
  it("contato anonimizado em inglês não mistura português", () => {
    contato = { ...BASE, is_anonymized: true, anonymized_at: "2026-03-25T12:00:00.000Z" };
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <IdiomaProvider locale="en">
          <ContactDetailClient contactId="c-1" />
        </IdiomaProvider>
      </QueryClientProvider>,
    );
    expect(container.textContent).toContain("Anonymized contact (LGPD) on 03/25/2026 — editing locked.");
    expect(container.textContent).not.toMatch(/ em \d/);
  });
});

describe("mensagem de rota não traduz valor aceito pela API (item 3)", () => {
  it("entidade, contato e negocio ficam como a API os lê", () => {
    const frase = "entidade deve ser contato ou negocio.";
    for (const traduzida of [traduzir(frase, "en"), traduzir(frase, "es"), (zh as Record<string, string>)[frase]]) {
      for (const valor of ["entidade", "contato", "negocio"]) expect(traduzida).toContain(valor);
    }
  });
});

describe("a cerca do rótulo por variável (item 5)", () => {
  it("cobra rótulo de uma palavra e deixa fora enum e classe CSS", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "f6-cerca-"));
    writeFileSync(
      path.join(dir, "a.tsx"),
      `const x = ativo ? "Ativo" : "Inativo"; t(x);
       const y = a ? "assign_owner" : "sm:w-56"; t(y);`,
    );
    try {
      const achadas = [...frasesPorVariavel([path.relative(RAIZ_DO_REPO, dir)]).keys()];
      expect(achadas).toEqual(["Ativo", "Inativo"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
