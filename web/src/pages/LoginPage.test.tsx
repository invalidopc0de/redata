import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import LoginPage from './LoginPage';

// The wall's landing hands the browser to /auth/login with the target it
// parked for — the OIDC round trip itself is the server's, and the e2e
// login journey pins it end to end. What lives here is the handoff's
// contract: the target rides along, and the open-redirect guard mirrors
// the server's (same-origin absolute paths only).

function harness(search: string) {
  render(
    <MemoryRouter initialEntries={[`/login${search}`]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
      </Routes>
    </MemoryRouter>,
  );
  return screen.getByRole('link', { name: 'Sign in' });
}

describe('LoginPage', () => {
  it('hands off to the auth route, remembering the target', () => {
    const link = harness('?target=%2Fexplore%3Fq%3Dx');
    expect(link).toHaveAttribute(
      'href',
      '/auth/login?target=%2Fexplore%3Fq%3Dx',
    );
  });

  it('lands on the root when no target rode along', () => {
    const link = harness('');
    expect(link).toHaveAttribute('href', '/auth/login?target=%2F');
  });

  it('drops protocol-relative targets', () => {
    // //host is a protocol-relative URL — an open redirect the guard
    // sends to the root.
    expect(harness('?target=%2F%2Fevil.example')).toHaveAttribute(
      'href',
      '/auth/login?target=%2F',
    );
  });

  it('drops absolute targets', () => {
    expect(harness('?target=http%3A%2F%2Fevil.example')).toHaveAttribute(
      'href',
      '/auth/login?target=%2F',
    );
  });
});
