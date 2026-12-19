import { Suspense } from "react";
import { getIdentity } from "../../data/auth";
import { SignIn } from "./sign-in";
type Query = Promise<Record<string, string | string[] | undefined>>;
async function SignInForm({ searchParams }: { searchParams: Query }) {
  const query = await searchParams;
  const { allowSignUp, passwordResetEnabled } = getIdentity();
  return (
    <SignIn
      redirectTo={typeof query.redirectTo === "string" ? query.redirectTo : "/"}
      oauth={typeof query.sig === "string"}
      allowSignUp={allowSignUp}
      passwordResetEnabled={passwordResetEnabled}
    />
  );
}
export default function Page(props: { searchParams: Query }) {
  return (
    <Suspense fallback={<p>Loading sign-in…</p>}>
      <SignInForm {...props} />
    </Suspense>
  );
}
