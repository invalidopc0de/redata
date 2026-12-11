import { useState } from 'react';
import { CaretDownIcon, CaretRightIcon } from '@phosphor-icons/react';
import { useMutation, useQuery } from 'urql';
import {
  meQuery,
  rolesQuery,
  setRoleDocument,
  usersQuery,
} from '@/api/operations';
import type {
  GroupsQuery,
  Role,
  RolesQuery,
  SystemsQuery,
} from '@/api/generated/graphql';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Field, FieldLabel } from '@/components/ui/field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

/** One role-state row of the roles query (the codegen inlines it). */
type RoleStateRow = RolesQuery['roles'][number];

interface RolesPanelProps {
  groups: GroupsQuery['groups'];
  systems: SystemsQuery['systems'];
}

/**
 * The roles panel (auth design: "Roles"): the role-management surface on
 * the run browser, visible to instance admins only — the matrix's admin.
 * Per scope (the instance tier, each group, each system) a dropdown sets
 * the selected user's role; a scope whose role is inherited shows where
 * it comes from. Rejected writes surface the server's reason verbatim —
 * the announcement idiom: a visible Alert AND an sr-only status region.
 *
 * The panel renders nothing for non-admins (the me query is the gate);
 * the users and roles queries stay paused until it is opened.
 */
export function RolesPanel({ groups, systems }: RolesPanelProps) {
  const [meState] = useQuery({ query: meQuery });
  const isAdmin = meState.data?.me.isAdmin ?? false;
  const [open, setOpen] = useState(false);
  const [usersState] = useQuery({ query: usersQuery, pause: !open });
  const [subject, setSubject] = useState('');
  const [rolesState, refetchRoles] = useQuery({
    query: rolesQuery,
    variables: { subject },
    pause: !open || !subject,
  });
  const [, setRoleExec] = useMutation(setRoleDocument);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');

  if (!isAdmin) return null;

  const users = usersState.data?.users ?? [];
  const roleStates = rolesState.data?.roles ?? [];

  const groupName = (id: string | null) => {
    if (!id) return '';
    return groups.find((g) => g.groupId === id)?.name ?? id;
  };

  const rowLabel = (row: RoleStateRow): string => {
    if (row.scopeType === 'INSTANCE') return 'All systems';
    if (row.scopeType === 'GROUP') return groupName(row.scopeId);
    return systems.find((s) => s.id === row.scopeId)?.name ?? row.scopeId ?? '';
  };

  // The inherited-state hint: what is set here, where the effective role
  // comes from, or the read-only default.
  const hint = (row: RoleStateRow): string => {
    if (row.role) return 'set here';
    if (!row.effectiveRole) return 'no role — read-only';
    if (row.inheritedFromType === 'INSTANCE') return 'inherited instance-wide';
    if (row.inheritedFromType === 'GROUP') {
      return `inherited from ${groupName(row.inheritedFromId)}`;
    }
    return 'inherited';
  };

  const applyRole = async (row: RoleStateRow, value: string) => {
    if (!subject) return;
    const result = await setRoleExec({
      subject,
      scopeType: row.scopeType,
      scopeId: row.scopeId,
      // 'none' clears the row — the mutation's null role.
      role: value === 'none' ? null : (value as Role),
    });
    if (result.error) {
      // The server's rejection, verbatim — visible AND announced. Clear
      // then set so a repeated identical message still announces (the
      // live region needs a change).
      const message = result.error.message;
      setError(message);
      setAnnouncement('');
      window.setTimeout(() => setAnnouncement(message), 100);
      return;
    }
    setError(null);
    void refetchRoles();
  };

  return (
    <section aria-label="Roles" className="shrink-0 border-t px-2 py-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-xs font-medium"
      >
        Roles
        {open ? (
          <CaretDownIcon aria-hidden="true" className="size-3" />
        ) : (
          <CaretRightIcon aria-hidden="true" className="size-3" />
        )}
      </button>
      {open && (
        <div className="mt-1.5 flex flex-col gap-2">
          <Field>
            <FieldLabel htmlFor="roles-user">User</FieldLabel>
            <Select value={subject || undefined} onValueChange={setSubject}>
              <SelectTrigger
                id="roles-user"
                aria-label="User to manage"
                className="w-full"
              >
                <SelectValue placeholder="Select a user" />
              </SelectTrigger>
              <SelectContent>
                {users.map((u) => (
                  <SelectItem key={u.subject} value={u.subject}>
                    {u.name || u.email}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {rolesState.fetching && !rolesState.data && (
            <p className="text-xs text-muted-foreground">Loading roles…</p>
          )}

          {roleStates.map((row) => (
            <div
              key={`${row.scopeType}:${row.scopeId ?? 'instance'}`}
              className="flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="truncate text-xs">{rowLabel(row)}</div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {hint(row)}
                </div>
              </div>
              <Select
                value={row.role ?? 'none'}
                onValueChange={(value) => void applyRole(row, value)}
              >
                <SelectTrigger
                  aria-label={`Role for ${rowLabel(row)}`}
                  className="w-24"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  <SelectItem value="VIEWER">Viewer</SelectItem>
                  <SelectItem value="EDITOR">Editor</SelectItem>
                  <SelectItem value="ADMIN">Admin</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ))}

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>
      )}
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </section>
  );
}
