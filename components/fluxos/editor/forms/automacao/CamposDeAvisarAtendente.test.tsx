/**
 * O formulário de "Avisar atendente no WhatsApp": o que a pessoa escolhe vira a
 * ação que o schema do motor aceita, e trocar de conexão troca o formato do aviso.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ModuloDasConexoes from "@/hooks/channels/useChannelSessions";
import {
  CHANNEL_PROVIDER_META,
  CHANNEL_PROVIDER_SOCIAL,
  capabilitiesOf,
  PROVIDERS_DE_MENSAGEM,
} from "@/lib/channels/capabilities";
import { crmActionConfigSchema, type CrmActionConfig } from "@/lib/automacoes/schemas";

import { CrmActionForm } from "./CrmActionForm";

const OFICIAL = "aaaaaaaa-0000-4000-8000-0000000000aa";
const POR_QR = "bbbbbbbb-0000-4000-8000-0000000000bb";
/** O canal que aceita texto a qualquer hora, pela capacidade e não pelo nome. */
const PROVIDER_DE_TEXTO = PROVIDERS_DE_MENSAGEM.find((p) => capabilitiesOf(p).freeformOutsideWindow)!;
const INSTAGRAM = "cccccccc-0000-4000-8000-0000000000cc";
const RITA = "30000000-0000-4000-8000-000000000001";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => false }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({
    data: [{ user_id: RITA, full_name: "Rita", email: "rita@exemplo.com", role: "agent" }],
    isLoading: false,
  }),
}));
vi.mock("@/hooks/followup/useFollowupFlows", () => ({
  useFollowupFlows: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", async (importOriginal) => ({
  ...(await importOriginal<typeof ModuloDasConexoes>()),
  useChannelSessions: () => ({
    data: [
      { id: OFICIAL, provider: CHANNEL_PROVIDER_META, display_name: "Oficial", phone_number: null },
      { id: POR_QR, provider: PROVIDER_DE_TEXTO, display_name: "Por QR", phone_number: null },
      { id: INSTAGRAM, provider: CHANNEL_PROVIDER_SOCIAL, display_name: "Instagram", phone_number: null },
    ],
    isLoading: false,
    isError: false,
  }),
}));

beforeEach(() => {
  get.mockReset();
  get.mockImplementation(async (url: string) => ({
    data: url.includes(`modelos-aprovados?channel_session_id=${OFICIAL}`)
      ? [
          {
            id: "m1",
            name: "lead_name_phone",
            language: "pt_BR",
            texto: "Novo lead: {{1}}. Telefone: {{2}}.",
            variaveis: [
              { chave: "1", marcador: "{{1}}", antes: "", depois: "", noCabecalho: false },
              { chave: "2", marcador: "{{2}}", antes: "", depois: "", noCabecalho: false },
            ],
          },
        ]
      : [],
  }));
});

function montar() {
  const onChange = vi.fn<(c: CrmActionConfig) => void>();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CrmActionForm
        config={{ on_error: "route", actions: [{ type: "win_deal" }] }}
        onChange={onChange}
        respostas={[{ variavel: "{{resposta.bairro}}", origem: "Bairro" }]}
      />
    </QueryClientProvider>,
  );
  return {
    u: userEvent.setup({ delay: null }),
    onChange,
    gravada: () => {
      const c = onChange.mock.lastCall![0];
      expect(crmActionConfigSchema.safeParse(c).success).toBe(true);
      return c.actions[0];
    },
  };
}

describe("Avisar atendente no WhatsApp", () => {
  it("responsável, conexão, modelo com prévia e uma variável por campo", async () => {
    const { u, onChange, gravada } = montar();
    await u.selectOptions(screen.getByTestId("acao-0-tipo"), "notify_whatsapp");
    // Incompleta: nada sobe, e nenhum campo de telefone existe.
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/O aviso vai para o número da conexão da pessoa no CRM/)).toBeInTheDocument();
    // Conexão que não é de WhatsApp não é oferecida.
    expect(screen.queryByRole("option", { name: "Instagram" })).toBeNull();

    await u.selectOptions(screen.getByTestId("acao-0-conexao"), OFICIAL);
    const opcao = await screen.findByRole("option", { name: "lead_name_phone (pt_BR)" });
    await u.selectOptions(screen.getByTestId("acao-0-modelo"), opcao);
    expect(screen.getByTestId("acao-0-previa")).toHaveTextContent("Novo lead: {{1}}. Telefone: {{2}}.");
    expect(screen.getByText("Preencha todas as variáveis antes de publicar.")).toBeInTheDocument();

    const primeira = screen.getByTestId("acao-0-variavel-0");
    await u.click(primeira);
    await u.paste("{{contact.name}}");
    await u.click(screen.getByTestId("acao-0-variavel-1"));
    await u.paste("{{contact.phone_number}}");
    expect(screen.queryByText("Preencha todas as variáveis antes de publicar.")).toBeNull();
    expect(gravada()).toEqual({
      type: "notify_whatsapp",
      to: "owner",
      channel_session_id: OFICIAL,
      content: {
        m: "template",
        name: "lead_name_phone",
        language: "pt_BR",
        values: { "1": "{{contact.name}}", "2": "{{contact.phone_number}}" },
      },
    });

    // A resposta de um bloco anterior entra no campo em foco.
    await u.click(primeira);
    await u.click(screen.getByRole("button", { name: /resposta\.bairro/ }));
    expect(primeira).toHaveValue("{{contact.name}}{{resposta.bairro}}");
  });

  it("pessoas da equipe e texto livre na conexão que aceita; voltar à oficial pede modelo de novo", async () => {
    const { u, gravada } = montar();
    await u.selectOptions(screen.getByTestId("acao-0-tipo"), "notify_whatsapp");
    await u.selectOptions(screen.getByTestId("acao-0-quem"), "pessoas");
    await u.click(screen.getByRole("checkbox", { name: /Rita/ }));
    await u.selectOptions(screen.getByTestId("acao-0-conexao"), POR_QR);
    expect(screen.queryByTestId("acao-0-modelo")).toBeNull();
    await u.click(screen.getByLabelText("Texto do aviso"));
    await u.paste("Lead novo: {{contact.name}}");
    expect(gravada()).toEqual({
      type: "notify_whatsapp",
      to: [RITA],
      channel_session_id: POR_QR,
      content: { m: "text", body: "Lead novo: {{contact.name}}" },
    });
    await u.selectOptions(screen.getByTestId("acao-0-conexao"), OFICIAL);
    expect(screen.queryByLabelText("Texto do aviso")).toBeNull();
    expect(screen.getByTestId("acao-0-modelo")).toHaveValue("");
  });
});
