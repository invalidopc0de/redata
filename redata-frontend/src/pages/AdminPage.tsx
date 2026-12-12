import { useState } from 'react';
import { useMutation, useQuery } from 'urql';
import Nav from '@/components/Nav';
import {
  addRbacRoleMemberDocument,
  adminRoleMembersQuery,
  adminRolesQuery,
  adminTagGrantsQuery,
  adminTagsQuery,
  capabilityProbeQuery,
  keycloakGroupsQuery,
  removeRbacRoleMemberDocument,
  runsQuery,
  setRbacTagGrantDocument,
  setRbacTagOwnerDocument,
  systemsQuery,
  usersQuery,
} from '@/api/operations';
import type {
  CapabilityProbeQuery,
  CapabilityProbeQueryVariables,
  MemberKind,
  Tier,
} from '@/api/generated/graphql';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

/**
 * The admin surface (v5 design.md; mockup admin-v5.html): the Roles
 * table (domain roles with user and Keycloak-group member chips and the
 * add-member control), the Tags table (owner select + per-tier grant
 * cells), and the probe — which runs the same resolution the enforcement
 * seams run and prints its grants, including the tiers that are not
 * granted. The wall rejects /admin for everyone but instance admins, and
 * the nav tab renders for them only; the queries behind the page are
 * instance-admin-gated server-side too.
 *
 * Rejected writes surface the server's reason verbatim — the
 * announcement idiom: a visible Alert AND an sr-only status region.
 */
function AdminPage() {
  return (
    <div className="flex h-dvh flex-col">
      <Nav />
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl px-4 py-6">
          <h1 className="text-lg font-semibold tracking-tight">Admin</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            The access model: domain roles, classification tags with their
            tier grants, and the probe that compiles the answer enforcement
            gives.
          </p>
          <div className="mt-6 flex flex-col gap-8">
            <RolesSection />
            <TagsSection />
            <ProbeSection />
          </div>
        </div>
      </main>
    </div>
  );
}

// useAnnouncedError is the announcement idiom in one place: a rejected
// write's reason rides a visible Alert AND the sr-only status region (the
// live region needs a change, so the message is cleared then set).
function useAnnouncedError() {
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const report = (message: string | null | undefined) => {
    if (message) {
      setError(message);
      setAnnouncement('');
      window.setTimeout(() => setAnnouncement(message), 100);
      return;
    }
    setError(null);
  };
  return { error, announcement, report };
}

const TIERS: Tier[] = ['VIEWER', 'REVIEWER', 'UPLOADER', 'EDITOR', 'ADMIN'];

function tierLabel(tier: Tier): string {
  return tier.charAt(0) + tier.slice(1).toLowerCase();
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

function RolesSection() {
  const [rolesState] = useQuery({ query: adminRolesQuery });
  const [membersState, refetchMembers] = useQuery({
    query: adminRoleMembersQuery,
  });
  const [usersState] = useQuery({ query: usersQuery });
  const [groupsState] = useQuery({ query: keycloakGroupsQuery });
  const [, addMember] = useMutation(addRbacRoleMemberDocument);
  const [, removeMember] = useMutation(removeRbacRoleMemberDocument);
  const { error, announcement, report } = useAnnouncedError();
  // The add-member pick per role: the option value encodes the kind
  // ("USER:<subject>" / "GROUP:<name>") so one select carries both
  // member kinds. The kit's Select resolves the trigger's label from the
  // value — children mode keeps no label registry — so memberLabel, the
  // same function the options render through, is also the label map.
  const [picks, setPicks] = useState<Record<string, string>>({});

  const roles = rolesState.data?.rbacRoles ?? [];
  const members = membersState.data?.rbacRoleMembers ?? [];
  const users = usersState.data?.users ?? [];
  const groups = groupsState.data?.keycloakGroups ?? [];

  const userLabel = (subject: string): string => {
    const u = users.find((user) => user.subject === subject);
    return u ? u.name || u.email : subject;
  };

  const memberLabel = (kind: MemberKind, member: string): string =>
    kind === 'GROUP' ? `group: ${member}` : userLabel(member);

  const pickLabel = (pick: string): string => {
    const sep = pick.indexOf(':');
    const kind = pick.slice(0, sep) as MemberKind;
    return memberLabel(kind, pick.slice(sep + 1));
  };

  const onAdd = async (roleId: string) => {
    const pick = picks[roleId];
    if (!pick) return;
    const sep = pick.indexOf(':');
    const kind = pick.slice(0, sep) as MemberKind;
    const member = pick.slice(sep + 1);
    const result = await addMember({ roleId, kind, member });
    if (result.error) {
      report(result.error.message);
      return;
    }
    report(null);
    setPicks((prev) => ({ ...prev, [roleId]: '' }));
    refetchMembers?.();
  };

  const onRemove = async (
    roleId: string,
    kind: MemberKind,
    member: string,
  ) => {
    const result = await removeMember({ roleId, kind, member });
    if (result.error) {
      report(result.error.message);
      return;
    }
    report(null);
    refetchMembers?.();
  };

  return (
    <section aria-label="Roles">
      <h2 className="text-base font-semibold tracking-tight">Roles</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Human-relevant roles; users or Keycloak groups are added to them.
        Membership of a group stays in Keycloak — only the role attachment
        lives here.
      </p>
      <div className="mt-3 overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="w-64">
                Role
              </TableHead>
              <TableHead scope="col">Members</TableHead>
              <TableHead scope="col" className="w-72">
                Add member
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {roles.length === 0 && (
              <TableRow>
                <TableCell colSpan={3} className="text-xs text-muted-foreground">
                  No roles yet — roles are created through the API; members
                  attach here.
                </TableCell>
              </TableRow>
            )}
            {roles.map((role) => {
              const roleMembers = members.filter(
                (m) => m.roleId === role.id,
              );
              return (
                <TableRow key={role.id}>
                  <TableCell className="font-medium">{role.name}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {roleMembers.length === 0 && (
                        <span className="text-xs text-muted-foreground">
                          —
                        </span>
                      )}
                      {roleMembers.map((m) => {
                        const label = memberLabel(m.kind, m.member);
                        return (
                          <Badge key={`${m.kind}:${m.member}`} variant="secondary">
                            {label}
                            <button
                              type="button"
                              aria-label={`Remove ${label} from ${role.name}`}
                              onClick={() =>
                                void onRemove(role.id, m.kind, m.member)
                              }
                              className="ml-1 text-muted-foreground hover:text-foreground"
                            >
                              ×
                            </button>
                          </Badge>
                        );
                      })}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1">
                      <Select
                        value={picks[role.id] ?? ''}
                        onValueChange={(v) =>
                          setPicks((prev) => ({
                            ...prev,
                            [role.id]: v ?? '',
                          }))
                        }
                        itemToStringLabel={pickLabel}
                      >
                        <SelectTrigger
                          aria-label={`Add member to ${role.name}`}
                          className="w-40"
                        >
                          <SelectValue placeholder="member…" />
                        </SelectTrigger>
                        <SelectContent>
                          {users.length > 0 && (
                            <SelectGroup>
                              <SelectLabel>users</SelectLabel>
                              {users.map((u) => (
                                <SelectItem
                                  key={u.subject}
                                  value={`USER:${u.subject}`}
                                >
                                  {u.name || u.email}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          )}
                          {groups.length > 0 && (
                            <SelectGroup>
                              <SelectLabel>groups</SelectLabel>
                              {groups.map((name) => (
                                <SelectItem
                                  key={name}
                                  value={`GROUP:${name}`}
                                >
                                  group: {name}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          )}
                        </SelectContent>
                      </Select>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!picks[role.id]}
                        onClick={() => void onAdd(role.id)}
                      >
                        Add
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {error && (
        <Alert variant="destructive" className="mt-2">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

function TagsSection() {
  const [tagsState, refetchTags] = useQuery({ query: adminTagsQuery });
  const [rolesState] = useQuery({ query: adminRolesQuery });
  const [grantsState, refetchGrants] = useQuery({ query: adminTagGrantsQuery });
  const [, setOwner] = useMutation(setRbacTagOwnerDocument);
  const [, setGrant] = useMutation(setRbacTagGrantDocument);
  const { error, announcement, report } = useAnnouncedError();

  const tags = tagsState.data?.rbacTags ?? [];
  const roles = rolesState.data?.rbacRoles ?? [];
  const grants = grantsState.data?.rbacTagGrants ?? [];

  const refetch = () => {
    refetchTags?.();
    refetchGrants?.();
  };

  const onOwner = async (tagId: string, ownerRoleId: string) => {
    const result = await setOwner({ tagId, ownerRoleId });
    if (result.error) {
      report(result.error.message);
      return;
    }
    report(null);
    refetch();
  };

  const onGrant = async (tagId: string, tier: Tier, roleId: string) => {
    const result = await setGrant({ tagId, tier, roleId, granted: true });
    if (result.error) {
      report(result.error.message);
      return;
    }
    report(null);
    refetch();
  };

  const onRevoke = async (tagId: string, tier: Tier, roleId: string) => {
    const result = await setGrant({ tagId, tier, roleId, granted: false });
    if (result.error) {
      report(result.error.message);
      return;
    }
    report(null);
    refetch();
  };

  return (
    <section aria-label="Tags">
      <h2 className="text-base font-semibold tracking-tight">Tags</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Each tag names one owner role (whose members may apply it to runs,
        systems, and groups — application happens on the object's page, not
        here) and grants roles to tiers. Tier capabilities are fixed in
        code: viewer reads · reviewer places annotations and drives
        reviews · uploader adds artifacts and creates runs · editor writes
        and reviews · admin manages grants and deletions. Untagged objects:
        the wall stays the read gate, writes fall to the instance admin.
      </p>
      <div className="mt-3 overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="w-40">
                Tag
              </TableHead>
              <TableHead scope="col" className="w-48">
                Owner
              </TableHead>
              {TIERS.map((tier) => (
                <TableHead key={tier} scope="col">
                  {tierLabel(tier)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {tags.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={7}
                  className="text-xs text-muted-foreground"
                >
                  No tags yet — tags are created through the API; their
                  owner and tier grants are managed here.
                </TableCell>
              </TableRow>
            )}
            {tags.map((tag) => (
              <TableRow key={tag.id}>
                <TableCell>
                  <Badge variant="outline" className="font-mono">
                    {tag.name}
                  </Badge>
                </TableCell>
                <TableCell>
                  <Select
                    value={tag.owner.id}
                    onValueChange={(v) => {
                      // Re-picking the current owner is no change — the
                      // mutation never fires for it.
                      if (v && v !== tag.owner.id) {
                        void onOwner(tag.id, v);
                      }
                    }}
                    itemToStringLabel={(v) =>
                      roles.find((role) => role.id === v)?.name ?? v
                    }
                  >
                    <SelectTrigger
                      aria-label={`Owner of ${tag.name}`}
                      className="w-40"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {roles.map((role) => (
                        <SelectItem key={role.id} value={role.id}>
                          {role.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </TableCell>
                {TIERS.map((tier) => {
                  const tierGrants = grants.filter(
                    (g) => g.tagId === tag.id && g.tier === tier,
                  );
                  return (
                    <TableCell key={tier}>
                      <div className="flex flex-wrap items-center gap-1">
                        {tierGrants.length === 0 && (
                          <span className="text-xs text-muted-foreground italic">
                            —
                          </span>
                        )}
                        {tierGrants.map((g) => (
                          <Badge
                            key={g.role.id}
                            variant="secondary"
                            aria-label={`${g.role.name} granted ${tierLabel(tier)} on ${tag.name}`}
                          >
                            {g.role.name}
                            <button
                              type="button"
                              aria-label={`Revoke ${g.role.name} from ${tierLabel(tier)} on ${tag.name}`}
                              onClick={() =>
                                void onRevoke(tag.id, tier, g.role.id)
                              }
                              className="ml-1 text-muted-foreground hover:text-foreground"
                            >
                              ×
                            </button>
                          </Badge>
                        ))}
                        <Select
                          value=""
                          onValueChange={(v) => {
                            if (v) {
                              void onGrant(tag.id, tier, v);
                            }
                          }}
                        >
                          <SelectTrigger
                            aria-label={`Grant a role ${tierLabel(tier)} on ${tag.name}`}
                            size="sm"
                            className="w-24"
                          >
                            <SelectValue placeholder="+ role" />
                          </SelectTrigger>
                          <SelectContent>
                            {roles
                              .filter(
                                (role) =>
                                  !tierGrants.some(
                                    (g) => g.role.id === role.id,
                                  ),
                              )
                              .map((role) => (
                                <SelectItem key={role.id} value={role.id}>
                                  {role.name}
                                </SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {error && (
        <Alert variant="destructive" className="mt-2">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Probe
// ---------------------------------------------------------------------------

type ProbeVars = {
  subject: string;
  objectType: 'RUN' | 'SYSTEM';
  objectId: string;
};

type ProbeResult = NonNullable<CapabilityProbeQuery['capabilityProbe']>;

function grantLine(grant: ProbeResult['tiers'][number]['grants'][number]): string {
  const ways = [
    grant.direct ? 'direct' : '',
    grant.groups.length > 0 ? `groups: ${grant.groups.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  return `${grant.tagName} ← ${grant.roleName}${ways ? ` (${ways})` : ''}`;
}

function ProbeResultView({ probe }: { probe: ProbeResult }) {
  const tagNames = probe.tags.map((t) =>
    t.inheritedFrom ? `${t.name} (via ${t.inheritedFrom})` : t.name,
  );
  return (
    <div
      role="status"
      aria-live="polite"
      className="mt-3 rounded-md border bg-muted/40 p-3 text-xs leading-6"
    >
      <div className="font-medium">
        {probe.subject}
        {tagNames.length > 0 && ` (tags: ${tagNames.join(', ')})`}
      </div>
      {probe.fullAccess ? (
        <div>instance admin — every capability</div>
      ) : (
        <>
          <div>
            effective:{' '}
            {probe.capabilities.length > 0
              ? probe.capabilities.join(', ')
              : 'none — reads only past the wall'}
          </div>
          {probe.tiers.map((tier) => (
            <div key={tier.tier}>
              {tierLabel(tier.tier)}:{' '}
              {tier.granted
                ? tier.grants.map(grantLine).join(' · ')
                : 'not granted'}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function ProbeSection() {
  const [usersState] = useQuery({ query: usersQuery });
  const [runsState] = useQuery({ query: runsQuery });
  const [systemsState] = useQuery({ query: systemsQuery });
  const [subject, setSubject] = useState('');
  const [objectKey, setObjectKey] = useState('');
  // The probe runs when Resolve is pressed — the query stays paused until
  // then, and the resolution it prints is the enforcement seam's.
  const [probe, setProbe] = useState<ProbeVars | null>(null);
  const [probeState, reexecuteProbe] = useQuery({
    query: capabilityProbeQuery,
    // The query stays paused until Resolve sets the variables; the empty
    // cast never reaches the wire (pause gates it).
    variables: (probe ?? {}) as CapabilityProbeQueryVariables,
    pause: !probe,
  });

  const users = usersState.data?.users ?? [];
  const runs = runsState.data?.runs ?? [];
  const systems = systemsState.data?.systems ?? [];

  const onResolve = () => {
    if (!subject || !objectKey) return;
    const sep = objectKey.indexOf(':');
    const objectType = objectKey.slice(0, sep) as 'RUN' | 'SYSTEM';
    const objectId = objectKey.slice(sep + 1);
    if (
      probe &&
      probe.subject === subject &&
      probe.objectType === objectType &&
      probe.objectId === objectId
    ) {
      // The inputs are unchanged: urql sees no variable change, so the
      // re-execute runs the query again — the probe compiles a fresh
      // answer every time Resolve is pressed.
      reexecuteProbe?.();
      return;
    }
    setProbe({ subject, objectType, objectId });
  };

  const result = probeState.data?.capabilityProbe;

  return (
    <section aria-label="Probe">
      <h2 className="text-base font-semibold tracking-tight">Probe</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        What can this person do on this object? The compiled answer: the
        person's roles (direct + mirrored groups) meet the object's tags'
        tier grants. The same code the resolvers run.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Select
          value={subject}
          onValueChange={(v) => setSubject(v ?? '')}
          itemToStringLabel={(v) => {
            const u = users.find((user) => user.subject === v);
            return u ? u.name || u.email : v;
          }}
        >
          <SelectTrigger aria-label="Probe subject">
            <SelectValue placeholder="user…" />
          </SelectTrigger>
          <SelectContent>
            {users.map((u) => (
              <SelectItem key={u.subject} value={u.subject}>
                {u.name || u.email}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={objectKey}
          onValueChange={(v) => setObjectKey(v ?? '')}
          itemToStringLabel={(v) => {
            const sep = v.indexOf(':');
            const kind = v.slice(0, sep);
            const id = v.slice(sep + 1);
            if (kind === 'RUN') {
              const run = runs.find((r) => r.id === id);
              return run ? `run: ${run.name}` : v;
            }
            const system = systems.find((s) => s.id === id);
            return system ? `system: ${system.name}` : v;
          }}
        >
          <SelectTrigger aria-label="Probe object">
            <SelectValue placeholder="object…" />
          </SelectTrigger>
          <SelectContent>
            {runs.length > 0 && (
              <SelectGroup>
                <SelectLabel>runs</SelectLabel>
                {runs.map((run) => (
                  <SelectItem key={run.id} value={`RUN:${run.id}`}>
                    run: {run.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            )}
            {systems.length > 0 && (
              <SelectGroup>
                <SelectLabel>systems</SelectLabel>
                {systems.map((system) => (
                  <SelectItem key={system.id} value={`SYSTEM:${system.id}`}>
                    system: {system.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
        <Button
          size="sm"
          variant="outline"
          disabled={!subject || !objectKey}
          onClick={onResolve}
        >
          Resolve
        </Button>
      </div>
      {probeState.error && (
        <Alert variant="destructive" className="mt-3">
          <AlertDescription>{probeState.error.message}</AlertDescription>
        </Alert>
      )}
      {result && <ProbeResultView probe={result} />}
    </section>
  );
}

export default AdminPage;
