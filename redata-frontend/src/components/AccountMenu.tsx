import { useState, type FormEvent } from 'react';
import {
  CheckIcon,
  CopyIcon,
  TrashIcon,
  UserCircleIcon,
  XIcon,
} from '@phosphor-icons/react';
import { useMutation, useQuery } from 'urql';
import {
  apiTokensQuery,
  issueApiTokenDocument,
  revokeApiTokenDocument,
} from '@/api/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

/**
 * The account menu (auth design: "API tokens"): the surface for issuing,
 * listing, and revoking the user's API tokens. The nav renders it only
 * inside the walled app, so the menu is inherently an authenticated-only
 * surface — there is no anonymous state to guard.
 *
 * The issue answer's plaintext is shown ONCE (the server keeps only its
 * sha256 — no later read can return it): it rides a dismissible block
 * with a copy affordance until the user acknowledges it. The list itself
 * is metadata only (name, issue date).
 */
export function AccountMenu() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [issued, setIssued] = useState<{
    name: string;
    plaintext: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [tokensState, refetchTokens] = useQuery({
    query: apiTokensQuery,
    pause: !open,
  });
  const [issueState, issueToken] = useMutation(issueApiTokenDocument);
  const [, revokeToken] = useMutation(revokeApiTokenDocument);

  const tokens = tokensState.data?.apiTokens ?? [];

  const issue = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || issueState.fetching) return;
    const result = await issueToken({ name: trimmed });
    const answer = result.data?.issueApiToken;
    if (answer) {
      setIssued({ name: answer.token.name, plaintext: answer.plaintext });
      setName('');
      refetchTokens();
    }
  };

  const revoke = async (id: string) => {
    await revokeToken({ id });
    refetchTokens();
  };

  const copy = async () => {
    if (!issued) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('unavailable');
      await navigator.clipboard.writeText(issued.plaintext);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard refused (permissions, non-secure context): the
      // plaintext is on screen in a selectable field — that IS the
      // fallback, no separate field needed (the CapturePopover idiom's
      // reason for its fallback field does not apply here).
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Account"
            title="Account"
          >
            <UserCircleIcon aria-hidden />
          </Button>
        }
      />
      <PopoverContent
        side="bottom"
        align="end"
        className="w-80 p-3"
        aria-label="Account"
      >
        <div className="flex flex-col gap-3">
          <section>
            <h2 className="text-xs font-semibold text-foreground">
              API tokens
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Tokens authenticate scripts and the python client. Each is
              shown once at issue — only its hash is stored.
            </p>
          </section>

          {issued && (
            <div className="rounded-md border bg-muted/40 p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium">
                  Token “{issued.name}” — copy it now
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Dismiss the new token"
                  onClick={() => setIssued(null)}
                >
                  <XIcon aria-hidden />
                </Button>
              </div>
              <div className="mt-1.5 flex items-center gap-1.5">
                <code
                  data-testid="issued-token"
                  className="min-w-0 flex-1 truncate rounded bg-background px-1.5 py-1 font-mono text-[0.625rem]"
                  title={issued.plaintext}
                >
                  {issued.plaintext}
                </code>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={copy}
                  aria-label="Copy the new token"
                >
                  {copied ? (
                    <CheckIcon aria-hidden />
                  ) : (
                    <CopyIcon aria-hidden />
                  )}
                  {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
            </div>
          )}

          <form onSubmit={issue} className="flex items-end gap-1.5">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <label
                htmlFor="account-token-name"
                className="text-xs text-muted-foreground"
              >
                Name
              </label>
              <Input
                id="account-token-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. ci deploy"
                className="h-7 text-xs"
              />
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={!name.trim() || issueState.fetching}
            >
              {issueState.fetching ? 'Issuing…' : 'Issue'}
            </Button>
          </form>
          {issueState.error && (
            <p className="text-xs text-destructive">
              {issueState.error.message}
            </p>
          )}

          <ul className="flex flex-col gap-1">
            {tokens.length === 0 && !tokensState.fetching && (
              <li className="text-xs text-muted-foreground">
                No API tokens yet.
              </li>
            )}
            {tokens.map((token) => (
              <li
                key={token.id}
                className="flex items-center justify-between gap-2 rounded-md border px-2 py-1.5"
              >
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium">
                    {token.name}
                  </div>
                  <div className="text-[0.625rem] text-muted-foreground">
                    issued {token.createdAt.slice(0, 10)}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Revoke ${token.name}`}
                  title={`Revoke ${token.name}`}
                  onClick={() => revoke(token.id)}
                >
                  <TrashIcon aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </PopoverContent>
    </Popover>
  );
}
