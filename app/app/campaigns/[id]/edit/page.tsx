import type { Metadata } from "next";

import { EditarCampanha } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Editar campanha" };

export default async function EditarCampanhaPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ erro_imagem?: string }>;
}) {
  const { id } = await params;
  // `?erro_imagem=1`: a criação salvou a campanha, mas a imagem não subiu.
  const { erro_imagem } = await searchParams;
  return <EditarCampanha id={id} erroDaImagem={erro_imagem === "1"} />;
}
