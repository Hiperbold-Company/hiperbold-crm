import { nomeDaSessao } from "@/lib/admin/saudacao";
import { createClient } from "@/lib/supabase/server";

import { DashboardClient } from "./_client";

export const metadata = { title: "Dashboard — Admin Plataforma" };

export default async function AdminDashboardPage() {
  // O nome vem da sessão (JWT validado no servidor), nunca de input.
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();
  return <DashboardClient nome={nomeDaSessao(user?.user_metadata)} />;
}
