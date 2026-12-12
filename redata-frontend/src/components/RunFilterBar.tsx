import { MagnifyingGlassIcon, XIcon } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '@/components/ui/input-group';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  emptyRunFilters,
  isRunFiltersActive,
  type RunFilters,
} from '@/lib/runFilters';

interface RunFilterBarProps {
  filters: RunFilters;
  onChange: (patch: Partial<RunFilters>) => void;
  systems: { id: string; name: string }[];
}

// The Runs page's filter bar (US-runs.search, extended with system and
// created-date filters): name search, system select, and an inclusive
// date range — all client-side over the loaded runs (server-side search
// is a roadmap item). One compact row (Mira density) that wraps on narrow
// viewports; the date bounds constrain each other (from ≤ to) natively.
// The Clear button appears only while a filter is active, so its absence
// is itself feedback that the list is unfiltered.
export function RunFilterBar({
  filters,
  onChange,
  systems,
}: RunFilterBarProps) {
  const active = isRunFiltersActive(filters);
  // The trigger's accessible name is set explicitly (label + current
  // selection) rather than left to its text content: content-derived names
  // proved unstable under axe's visible-text check, and an explicit label
  // announces both the field and the active value to AT.
  const systemLabel =
    systems.find((s) => s.id === filters.system)?.name ?? 'All systems';
  const systemItems = [
    { label: 'All systems', value: 'all' },
    ...systems.map((system) => ({ label: system.name, value: system.id })),
  ];
  return (
    <div
      role="group"
      aria-label="Run filters"
      className="flex flex-wrap items-center gap-2"
    >
      <InputGroup className="min-w-32 flex-1">
        <InputGroupAddon>
          <MagnifyingGlassIcon aria-hidden="true" />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          placeholder="Filter runs by name…"
          aria-label="Filter runs by name"
          value={filters.q}
          onChange={(e) => onChange({ q: e.target.value })}
        />
      </InputGroup>

      {/* The visible "System:" prefix and the value stay as content for
          sighted users; the aria-label carries label + value for AT. */}
      <Select
        items={systemItems}
        value={filters.system || 'all'}
        onValueChange={(v) => onChange({ system: v && v !== 'all' ? v : '' })}
      >
        <SelectTrigger className="w-38" aria-label={`System: ${systemLabel}`}>
          <span className="text-muted-foreground">System:</span>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {systemItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>

      <InputGroup className="w-auto">
        <InputGroupAddon>Created</InputGroupAddon>
        <InputGroupInput
          type="date"
          aria-label="Created from"
          value={filters.from}
          max={filters.to || undefined}
          onChange={(e) => onChange({ from: e.target.value })}
        />
        <InputGroupText className="shrink-0 px-1">–</InputGroupText>
        <InputGroupInput
          type="date"
          aria-label="Created to"
          value={filters.to}
          min={filters.from || undefined}
          onChange={(e) => onChange({ to: e.target.value })}
        />
      </InputGroup>

      {active && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Clear filters"
          title="Clear filters"
          onClick={() => onChange(emptyRunFilters)}
        >
          <XIcon aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
