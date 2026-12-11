import { useSearchParams } from 'react-router';
import { cn } from 'cn';
import { buttonVariants } from '../components/ui/button';

// The wall's landing (auth design: "Sessions and the wall"): the server
// parks anonymous UI navigations here with the target they were headed
// for. The handoff is a plain navigation to /auth/login — the OIDC round
// trip (state, PKCE, the code exchange) is the server's, and the target
// rides along so the callback returns the user where they were going.
//
// The target guard mirrors the server's: only a same-origin absolute
// path, never protocol-relative — a handoff to //host would be an open
// redirect the wall would otherwise have prevented.
function LoginPage() {
  const [params] = useSearchParams();
  const rawTarget = params.get('target') ?? '/';
  const target =
    rawTarget.startsWith('/') && !rawTarget.startsWith('//') ? rawTarget : '/';

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-lg border bg-card p-8 text-center">
        <h1 className="text-lg font-semibold tracking-tight">
          Sign in to <span className="text-chart-2">re:</span>Data
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Your session has ended, or this is your first visit. Sign in with
          your account to continue.
        </p>
        <a
          href={`/auth/login?target=${encodeURIComponent(target)}`}
          className={cn(buttonVariants({ size: 'lg' }), 'mt-6 w-full')}
        >
          Sign in
        </a>
      </div>
    </main>
  );
}

export default LoginPage;
