import { useState, type FormEvent } from 'react';
import { CheckIcon, CopyIcon, TrashIcon, XIcon } from '@phosphor-icons/react';
import { useMutation, useQuery } from 'urql';
import {
  apiTokensQuery,
  issueApiTokenDocument,
  revokeApiTokenDocument,
} from '@/api/operations';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * The API tokens section of user settings (auth design: "API tokens"):
 * issue, list, and revoke the user's tokens. The issue answer's plaintext
 * is shown ONCE (the server keeps only its sha256 — no later read can
 * return it): it rides a dismissible block with a copy affordance until
 * the user acknowledges it. The list itself is metadata only (name, issue
 * date).
 *
 * It is the settings page's first — and, for now, only — section: the page
 * is the home for future user settings, and this is its first resident.
 */
export function ApiTokensSection() {
  const [name, setName] = useState('');
  const [issued, setIssued] = useState<{
    name: string;
    plaintext: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [tokensState, refetchTokens] = useQuery({ query: apiTokensQuery });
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
      // fallback, no separate field needed.
    }
  };

  return (
    <section
      aria-labelledby="api-tokens-heading"
      className="mt-6 rounded-lg border bg-card p-4"
    >
      <h2
        id="api-tokens-heading"
        className="text-sm font-semibold text-foreground"
      >
        API tokens
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Tokens authenticate scripts and the python client. Each is shown once
        at issue — only its hash is stored.
      </p>

      {issued && (
        <div className="mt-3 rounded-md border bg-muted/40 p-2">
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
              className="min-w-0 flex-1 break-all rounded bg-background px-1.5 py-1 font-mono text-[0.625rem]"
            >
              {issued.plaintext}
            </code>
            <Button
              variant="outline"
              size="xs"
              onClick={copy}
              aria-label="Copy the new token"
            >
              {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
      )}

      <form onSubmit={issue} className="mt-3 flex items-end gap-1.5">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label
            htmlFor="settings-token-name"
            className="text-xs text-muted-foreground"
          >
            Name
          </label>
          <Input
            id="settings-token-name"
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
        <p className="mt-1.5 text-xs text-destructive">
          {issueState.error.message}
        </p>
      )}

      <ul className="mt-3 flex flex-col gap-1">
        {tokens.length === 0 && !tokensState.fetching && (
          <li className="text-xs text-muted-foreground">No API tokens yet.</li>
        )}
        {tokens.map((token) => (
          <li
            key={token.id}
            className="flex items-center justify-between gap-2 rounded-md border px-2 py-1.5"
          >
            <div className="min-w-0">
              <div className="truncate text-xs font-medium">{token.name}</div>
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
    </section>
  );
}
