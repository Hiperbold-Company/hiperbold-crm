import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const patch = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/lib/api/client", () => ({ apiClient: { patch } }));

import type { ConexaoExternaRow } from "@/hooks/external-db/useConexoesExternas";

import { FormularioDeConexao } from "./FormularioDeConexao";

const CONEXAO = {
  id: "c-1",
  label: "CRM antigo",
  host: "db.interno",
  port: 5432,
  database_name: "crm",
  username: "leitor",
  ssl_mode: "require",
  enabled: true,
  max_rows: 50,
  max_filters: 5,
  max_response_bytes: 65536,
  customer_key_column: null,
  customer_key_kind: null,
  db_type: "postgres",
} as ConexaoExternaRow;
const PEDE = "Para mudar o host, a porta ou o usuário, informe de novo a senha do banco.";

beforeEach(() => {
  patch.mockReset().mockResolvedValue({ data: CONEXAO });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FormularioDeConexao open onOpenChange={() => {}} conexao={CONEXAO} />
    </QueryClientProvider>,
  );
});
const escrever = (rotulo: string, valor: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
const salvar = () => fireEvent.submit(screen.getByLabelText("Host").closest("form")!);

describe("FormularioDeConexao ao editar", () => {
  it.each([
    ["Host", "outro.interno"],
    ["Porta", "6543"],
    ["Usuário", "outro"],
  ])("mudar %s pede a senha, e sem ela nada é enviado", async (rotulo, valor) => {
    expect(screen.queryByText(PEDE)).toBeNull();
    escrever(rotulo, valor);
    expect(screen.getByText(PEDE)).toBeTruthy();
    salvar();
    await Promise.resolve();
    expect(patch).not.toHaveBeenCalled();

    escrever("Senha", "nova");
    salvar();
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]![1]).toMatchObject({ password: "nova" });
  });

  it("mudar só o nome salva sem a senha", async () => {
    escrever("Nome da conexão", "CRM novo");
    salvar();
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]![1]).toMatchObject({ label: "CRM novo" });
    expect(patch.mock.calls[0]![1]).not.toHaveProperty("password");
  });
});
