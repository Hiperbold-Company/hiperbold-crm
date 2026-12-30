import type * as ModuloAdmin from "@/lib/supabase/admin";

/**
 * O cliente de servidor de verdade, com a leitura de `user_organizations` respondida em memória: ninguém tem a
 * marca "recebe atendimento" desligada. Para os testes que marcam horário por uma pessoa logada.
 */
export async function adminComVinculos(
  original: () => Promise<typeof ModuloAdmin>,
): Promise<typeof ModuloAdmin> {
  const real = await original();
  const vinculos = {
    select: () => vinculos,
    eq: () => vinculos,
    maybeSingle: async () => ({ data: { recebe_atendimento: true }, error: null }),
  };
  return {
    ...real,
    createAdminClient: () => {
      const cliente = real.createAdminClient();
      return new Proxy(cliente, {
        get(alvo, nome) {
          if (nome === "from") {
            return (tabela: string) =>
              tabela === "user_organizations" ? vinculos : alvo.from(tabela as never);
          }
          const valor = Reflect.get(alvo, nome) as unknown;
          return typeof valor === "function" ? valor.bind(alvo) : valor;
        },
      });
    },
  };
}
