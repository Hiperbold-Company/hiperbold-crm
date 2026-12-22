import { redirect } from "next/navigation";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { destinoDaEntrada } from "@/lib/inicio/destino-da-entrada";

export default async function AppHome() {
  const user = await requireAuth();
  redirect(await destinoDaEntrada(user, await resolveActiveOrg(user)));
}
