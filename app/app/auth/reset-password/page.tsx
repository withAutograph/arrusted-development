import { Suspense } from "react";
import { ResetPassword } from "./reset-password";

type Query = Promise<Record<string, string | string[] | undefined>>;

async function ResetPasswordScreen({ searchParams }: { searchParams: Query }) {
  const query = await searchParams;
  return (
    <ResetPassword
      token={typeof query.token === "string" ? query.token : undefined}
      initialError={typeof query.error === "string" ? query.error : undefined}
    />
  );
}

export default function Page(props: { searchParams: Query }) {
  return (
    <Suspense fallback={<p>Loading password reset…</p>}>
      <ResetPasswordScreen {...props} />
    </Suspense>
  );
}
