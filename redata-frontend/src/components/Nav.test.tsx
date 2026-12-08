import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import Nav from './Nav';

function harness() {
  render(
    <MemoryRouter>
      <Nav />
    </MemoryRouter>,
  );
}

describe('Nav', () => {
  it('links the primary routes and the docs app', () => {
    harness();

    expect(screen.getByRole('link', { name: 'Runs' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Explore' })).toHaveAttribute('href', '/explore');

    // The docs site is a separate app the server mounts at /docs
    // (REDATA_DOCS_DIR) — a full navigation, not a client route, so a
    // plain anchor with the mount's trailing slash.
    expect(screen.getByRole('link', { name: 'Docs' })).toHaveAttribute('href', '/docs/');
  });
});
