/**
 * A FICHA EM MODO PAINEL (Chat > "Ver contato") NÃO MONTA O LAYOUT DE PÁGINA LARGA.
 *
 * O painel é estreito mas a janela é larga: classes por VIEWPORT (`sm:flex-row`,
 * `md:grid-cols-2`, `*:col-span-2`) montariam cabeçalho lado a lado e grade de
 * colunas dentro dele (telefone sobre o "Editar", valores cobertos pela Carteira).
 * A página normal segue com elas.
 *
 * ─── SABOTAGEM ─────────────────────────────────────────────────────────────
 * - Devolver `sm:flex-row` ao cabeçalho ou `md:grid-cols-2` à lista com
 *   `emPainel`: o caso do painel cai.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { ContactDetailClient } from "@/app/app/contacts/[id]/_client";
import type { Contact } from "@/lib/types/contacts";

const ORG = { orgId: "org-1", name: "Loja", role: "admin", cliente_pela_agenda: false };
const USER = { id: "u-1", is_platform_admin: false, support: null };

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ORG,
  useAuth: () => ({ user: USER, activeOrg: ORG }),
  // "Salvar na agenda do celular" (contatos.exportar): fora do escopo destes casos.
  usePermission: () => false,
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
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
vi.mock("@/components/contacts/CartaoDaCarteira", () => ({
  CartaoDaCarteira: ({ variante }: { variante?: string }) => (
    <div data-testid="carteira-dublê" data-variante={variante ?? "cartao"} />
  ),
}));
vi.mock("@/components/contacts/RoteirosDoContato", () => ({ RoteirosDoContato: () => null }));
vi.mock("@/components/contacts/UltimasComprasDoContato", () => ({ UltimasComprasDoContato: () => null }));
vi.mock("@/components/voice/DialButton", () => ({ DialButton: () => null }));

const BASE = {
  id: "c-1",
  organization_id: "org-1",
  name: "Joana Prado",
  display_name: "Joana",
  email: null,
  email_normalized: null,
  phone_number: "+5511999998888",
  phone_type: "celular",
  phone_whatsapp: "sim",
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

function abrir(emPainel: boolean) {
  contato = {
    ...BASE,
    tags: [],
    address_book_name: null,
    zip_code: "37550000",
    additional_phones: [
      {
        phone_number: "+5521977776666",
        type: "celular",
        whatsapp: "sim",
        label: null,
        origin: "fusao",
        created_at: "2026-10-02T10:00:00.000Z",
      },
    ],
  } as Contact;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ContactDetailClient contactId="c-1" emPainel={emPainel} />
    </QueryClientProvider>,
  );
}

const LADO_A_LADO = /(^|\s)(sm|md|lg|xl):(flex-row|grid-cols-\d|col-span-\d|justify-between)/;

function classesDe(el: Element | null): string {
  return el?.getAttribute("class") ?? "";
}

describe("ficha do contato em modo painel", () => {
  it("painel: cabeçalho, lista de dados e blocos não usam classes de página larga", () => {
    const { container } = abrir(true);
    const cabecalho = container.querySelector("header");
    const dl = container.querySelector("dl");
    expect(cabecalho).not.toBeNull(); // controle de vacuidade
    expect(dl).not.toBeNull();
    expect(container.querySelector("[data-em-painel]")).not.toBeNull();
    expect(classesDe(cabecalho)).toContain("flex-col");
    expect(classesDe(cabecalho)).not.toMatch(LADO_A_LADO);
    expect(classesDe(dl)).toContain("grid-cols-1");
    expect(screen.getByTestId("carteira-dublê").dataset.variante).toBe("lateral");
    expect(classesDe(dl)).not.toMatch(LADO_A_LADO);
    // Nenhum filho da lista (Telefones, Endereço) pede coluna extra da grade.
    for (const filho of Array.from(dl!.children)) {
      expect(classesDe(filho)).not.toMatch(LADO_A_LADO);
    }
  });

  it("página: segue lado a lado e em duas colunas", () => {
    const { container } = abrir(false);
    expect(classesDe(container.querySelector("header"))).toContain("sm:flex-row");
    expect(classesDe(container.querySelector("dl"))).toContain("md:grid-cols-2");
    expect(container.querySelector("[data-em-painel]")).toBeNull();
    expect(screen.getByTestId("carteira-dublê").dataset.variante).toBe("cartao");
  });
});
