import { useState } from 'react';
import { GearIcon, SignOutIcon, UserCircleIcon } from '@phosphor-icons/react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

/**
 * The account menu (auth design: "API tokens" / the settings round): the
 * nav's identity dropdown, opened from the user icon. It holds the route
 * into user settings and sign-out — the token surface itself lives on the
 * settings page, so the menu is navigation, not the workspace.
 *
 * Kept on the app's plain Popover idiom (Base UI — the same non-modal popup
 * the capture confirmation and the quick guide use): click-away and Escape
 * dismiss, focus returns to the trigger on close, and the trigger carries
 * aria-expanded, so the icon announces its open/closed state. A Menu
 * primitive would add arrow-key roving the two navigation items do not
 * need, and the popover's keyboard story is already correct — so the
 * idiom stays one.
 */
export function AccountMenu() {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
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
        className="w-48 p-1"
        aria-label="Account menu"
      >
        <Link
          to="/settings"
          onClick={() => setOpen(false)}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted hover:text-foreground"
        >
          <GearIcon aria-hidden className="size-4" />
          Settings
        </Link>
        <a
          href="/auth/logout"
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted hover:text-foreground"
        >
          <SignOutIcon aria-hidden className="size-4" />
          Sign out
        </a>
      </PopoverContent>
    </Popover>
  );
}
