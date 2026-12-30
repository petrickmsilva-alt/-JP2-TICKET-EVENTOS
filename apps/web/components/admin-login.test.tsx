// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminLogin, PasswordChangePanel } from './admin-login';

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock('../lib/api', async () => {
  const actual = await import('../lib/api');
  return { ...actual, apiFetch: apiFetchMock };
});

afterEach(cleanup);
beforeEach(() => { apiFetchMock.mockReset(); });

describe('AdminLogin — password visibility', () => {
  it('renders the password hidden by default with a keyboard-focusable toggle that never submits the form', () => {
    const onSession = vi.fn();
    const setError = vi.fn();
    render(<AdminLogin homologacaoMode onSession={onSession} setError={setError} />);

    const password = screen.getByLabelText('Senha') as HTMLInputElement;
    expect(password.type).toBe('password');

    // The toggle is type="button", focusable, and clickable without submitting
    const toggle = screen.getByRole('button', { name: /alternar visibilidade/i });
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    expect(password.type).toBe('text');
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('keeps the typed password while toggling and submits exactly what was typed', async () => {
    apiFetchMock.mockResolvedValue({
      user: { id: 'u', email: 'contato@masterplayx.com.br', fullName: 'Diretor', profileTypes: ['MASTER_ADMIN'], organizerIds: [], mfaEnabled: false, mfaVerified: false },
      permissions: [], roles: [], mfaRequired: true, mfaEnrollmentRequired: true, passwordChangeRequired: false, expiresAt: '2027-01-01T00:00:00.000Z',
    });
    const onSession = vi.fn();
    const setError = vi.fn();
    render(<AdminLogin homologacaoMode onSession={onSession} setError={setError} />);

    const email = screen.getByLabelText('E-mail') as HTMLInputElement;
    const password = screen.getByLabelText('Senha') as HTMLInputElement;
    fireEvent.change(email, { target: { value: 'contato@masterplayx.com.br' } });
    fireEvent.change(password, { target: { value: 'JP2-Master-s3cr3t!' } });

    // Toggle hidden -> visible -> hidden; the typed value survives both directions
    fireEvent.click(screen.getByRole('button', { name: /alternar visibilidade/i }));
    expect(password.value).toBe('JP2-Master-s3cr3t!');
    fireEvent.click(screen.getByRole('button', { name: /alternar visibilidade/i }));
    expect(password.type).toBe('password');
    expect(password.value).toBe('JP2-Master-s3cr3t!');

    fireEvent.click(screen.getByRole('button', { name: /entrar com cookie httponly/i }));
    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith('/auth/login', {
        method: 'POST',
        body: { email: 'contato@masterplayx.com.br', password: 'JP2-Master-s3cr3t!' },
      });
    });
    await waitFor(() => expect(onSession).toHaveBeenCalled());
  });
});

describe('PasswordChangePanel — password visibility', () => {
  it('renders all three password fields hidden by default and toggles them independently', () => {
    render(<PasswordChangePanel onComplete={() => undefined} setError={() => undefined} />);
    const current = screen.getByLabelText('Senha atual') as HTMLInputElement;
    const next = screen.getByLabelText('Nova senha') as HTMLInputElement;
    const confirm = screen.getByLabelText('Confirmar nova senha') as HTMLInputElement;
    expect(current.type).toBe('password');
    expect(next.type).toBe('password');
    expect(confirm.type).toBe('password');

    fireEvent.click(screen.getByRole('button', { name: /alternar visibilidade: senha atual/i }));
    expect(current.type).toBe('text');
    expect(next.type).toBe('password');
    expect(confirm.type).toBe('password');
  });
});
