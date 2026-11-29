import { useState } from 'react';
import { BrandLogo } from '@/components/layout/brand-logo';
import { Button } from '@/components/ui/button';

export interface LoginScreenProps {
  readonly onSignIn: () => Promise<void>;
  readonly error: string | null;
}

function GoogleIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M21.805 10.023H12v4.132h5.612c-.242 1.326-.982 2.45-2.094 3.203v2.658h3.388c1.984-1.826 3.128-4.517 3.128-7.717 0-.772-.07-1.515-.229-2.276Z"
      />
      <path
        fill="currentColor"
        d="M12 22c2.833 0 5.21-.94 6.946-2.543l-3.388-2.658c-.94.63-2.142 1.003-3.558 1.003-2.737 0-5.056-1.849-5.885-4.334H2.616v2.742C4.342 19.642 7.893 22 12 22Z"
      />
      <path
        fill="currentColor"
        d="M6.115 13.468A6.017 6.017 0 0 1 5.796 12c0-.51.088-1.005.319-1.468V7.79H2.616A9.992 9.992 0 0 0 2 12c0 1.613.386 3.139 1.066 4.482l3.049-3.014Z"
      />
      <path
        fill="currentColor"
        d="M12 6.198c1.541 0 2.923.53 4.011 1.569l3.009-3.009C17.204 3.066 14.827 2 12 2 7.893 2 4.342 4.358 2.616 7.79l3.499 2.742C6.944 8.047 9.263 6.198 12 6.198Z"
      />
    </svg>
  );
}

export function LoginScreen({ onSignIn, error }: LoginScreenProps) {
  const [submitting, setSubmitting] = useState(false);

  const handleClick = (): void => {
    setSubmitting(true);
    void onSignIn().finally(() => {
      setSubmitting(false);
    });
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="flex w-full max-w-xs flex-col items-center gap-6 rounded-xl border border-border/80 bg-card p-8">
        <div className="flex flex-col items-center gap-2.5 text-center">
          <BrandLogo size="lg" status="online" statusTitle="Poh-company HQ" />
          <div className="space-y-1">
            <h1 className="text-lg font-semibold tracking-tight text-foreground">Poh-company</h1>
            <p className="font-mono text-[11px] text-zinc-500">AI Software House Command Center</p>
            <p className="text-[11px] text-zinc-500">
              Sign in with Google to manage or visit the live AI office
            </p>
          </div>
        </div>

        <Button
          variant="default"
          size="lg"
          className="w-full"
          disabled={submitting}
          onClick={handleClick}
        >
          <GoogleIcon />
          <span>{submitting ? 'Redirecting...' : 'Continue with Google'}</span>
        </Button>

        {error !== null && (
          <p className="text-center text-xs text-red-400" role="alert">
            {error}
          </p>
        )}
      </div>
    </main>
  );
}
