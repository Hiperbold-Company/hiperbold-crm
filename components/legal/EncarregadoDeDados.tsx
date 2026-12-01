/** "Nome <e-mail>" com o e-mail em link; sem nome, só o e-mail (como sempre foi). */
export function EncarregadoDeDados({ nome, email }: { nome?: string | null; email: string }) {
  const n = nome?.trim();
  const link = (
    <a className="underline underline-offset-2" href={`mailto:${email}`}>
      {email}
    </a>
  );
  if (!n) return link;
  return (
    <>
      {n} &lt;{link}&gt;
    </>
  );
}
