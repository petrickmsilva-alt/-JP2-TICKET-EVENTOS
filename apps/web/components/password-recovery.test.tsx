// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PasswordRecovery } from './admin-login';
import { ApiError } from '../lib/api';

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock('../lib/api', async () => {
  const actual = await import('../lib/api');
  return { ...actual, apiFetch: apiFetchMock };
});

afterEach(cleanup);
beforeEach(() => { apiFetchMock.mockReset(); });

describe('PasswordRecovery — verify MFA then set new password', () => {
  it('shows the email and code fields with no token ever rendered', () => {
    render(<PasswordRecovery setError={() => undefined} onBack={() => undefined} />);
    expect(screen.getByRole('heading', { name: /Recuperar acesso/i })).toBeTruthy();
    expect(screen.queryByText(/token/i)).toBeNull();
    expect(screen.getByLabelText(/E-mail da conta/i)).toBeTruthy();
    expect(screen.getByLabelText(/Código de 6 dígitos/i)).toBeTruthy();
  });

  it('requires a 6-digit code before calling the server', () => {
    render(<PasswordRecovery setError={() => undefined} onBack={() => undefined} />);
    const submit = screen.getByRole('button', { name: /Verificar MFA/i }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });

  it('verifies the MFA, advances to the password step and keeps the token in component state only', async () => {
    apiFetchMock.mockResolvedValueOnce({ ok: true, token: 'PLAINTEXT-TOKEN-MUST-NOT-LEAK', expiresAt: '2026-12-18T00:10:00.000Z' });
    const setError = vi.fn();
    const onBack = vi.fn();
    render(<PasswordRecovery setError={setError} onBack={onBack} />);
    fireEvent.change(screen.getByLabelText(/E-mail da conta/i), { target: { value: 'master@jp2.local' } });
    fireEvent.change(screen.getByLabelText(/Código de 6 dígitos/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Verificar MFA/i }));
    await waitFor(() => expect(apiFetchMock).toHaveBeenCalledTimes(1));
    const [url, options] = apiFetchMock.mock.calls[0]!;
    expect(url).toBe('/auth/recovery/verify-mfa');
    expect((options as { method: string; body: Record<string, unknown> }).method).toBe('POST');
    expect((options as { body: Record<string, unknown> }).body).toEqual({ email: 'master@jp2.local', code: '123456' });
    // The token is NEVER rendered to the page
    expect(document.body.textContent).not.toContain('PLAINTEXT-TOKEN-MUST-NOT-LEAK');

    // Wait for the step change
    await waitFor(() => expect(screen.getByRole('heading', { name: /Nova senha/i })).toBeTruthy());
    expect(document.body.textContent).not.toContain('PLAINTEXT-TOKEN-MUST-NOT-LEAK');
  });

  it('sends the token back in the complete call and returns to login on success', async () => {
    apiFetchMock
      .mockResolvedValueOnce({ ok: true, token: 'PLAINTEXT-TOKEN-MUST-NOT-LEAK', expiresAt: '2026-12-18T00:10:00.000Z' })
      .mockResolvedValueOnce({ recoveryCompleted: true });
    const setError = vi.fn();
    const onBack = vi.fn();
    render(<PasswordRecovery setError={setError} onBack={onBack} />);
    fireEvent.change(screen.getByLabelText(/E-mail da conta/i), { target: { value: 'master@jp2.local' } });
    fireEvent.change(screen.getByLabelText(/Código de 6 dígitos/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Verificar MFA/i }));
    await waitFor(() => expect(apiFetchMock).toHaveBeenCalledTimes(1));

    const newPassword = screen.getByLabelText(/^Nova senha$/, { selector: 'input' }) as HTMLInputElement;
    const confirm = screen.getByLabelText(/^Confirmar nova senha$/) as HTMLInputElement;
    fireEvent.change(newPassword, { target: { value: 'Nova-senha-super-longa-2026!' } });
    fireEvent.change(confirm, { target: { value: 'Nova-senha-super-longa-2026!' } });
    fireEvent.click(screen.getByRole('button', { name: /Atualizar senha/i }));
    await waitFor(() => expect(apiFetchMock).toHaveBeenCalledTimes(2));
    const [url, options] = apiFetchMock.mock.calls[1]!;
    expect(url).toBe('/auth/recovery/complete');
    expect((options as { method: string; body: Record<string, unknown> }).body).toEqual({
      email: 'master@jp2.local',
      token: 'PLAINTEXT-TOKEN-MUST-NOT-LEAK',
      newPassword: 'Nova-senha-super-longa-2026!',
      newPasswordConfirmation: 'Nova-senha-super-longa-2026!',
    });
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    expect(document.body.textContent).not.toContain('PLAINTEXT-TOKEN-MUST-NOT-LEAK');
  });

  it('refuses to complete when the two confirmation fields differ (never calls the server)', async () => {
    apiFetchMock.mockResolvedValueOnce({ ok: true, token: 'T', expiresAt: '2026-12-18T00:10:00.000Z' });
    const setError = vi.fn();
    render(<PasswordRecovery setError={setError} onBack={() => undefined} />);
    fireEvent.change(screen.getByLabelText(/E-mail da conta/i), { target: { value: 'master@jp2.local' } });
    fireEvent.change(screen.getByLabelText(/Código de 6 dígitos/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Verificar MFA/i }));
    await waitFor(() => expect(apiFetchMock).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText(/^Nova senha$/, { selector: 'input' }), { target: { value: 'password-novo-123456' } });
    fireEvent.change(screen.getByLabelText(/^Confirmar nova senha$/), { target: { value: 'password-diferente-12345' } });
    fireEvent.click(screen.getByRole('button', { name: /Atualizar senha/i }));
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(setError).toHaveBeenCalledWith('As senhas não coincidem.');
  });

  it('returns to the mfa step on server failure and never forwards the token', async () => {
    apiFetchMock.mockRejectedValueOnce(new Error('Verification failed'));
    const setError = vi.fn();
    render(<PasswordRecovery setError={setError} onBack={() => undefined} />);
    fireEvent.change(screen.getByLabelText(/E-mail da conta/i), { target: { value: 'master@jp2.local' } });
    fireEvent.change(screen.getByLabelText(/Código de 6 dígitos/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Verificar MFA/i }));
    await waitFor(() => expect(setError).toHaveBeenCalled());
    // stays on the MFA step, no token granted
    expect(screen.getByRole('button', { name: /Verificar MFA/i })).toBeTruthy();
    expect(document.body.textContent).not.toContain('PLAINTEXT');
  });

  it('clears the token and returns to MFA validation when the token is expired or invalid', async () => {
    apiFetchMock
      .mockResolvedValueOnce({ ok: true, token: 'STALE-TOKEN-TO-NOT-REUSE', expiresAt: '2026-12-18T00:10:00.000Z' })
      .mockRejectedValueOnce(new ApiError({ status: 401, code: 'RECOVERY_DENIED', detail: 'Recovery authorization is not valid' }));
    const setError = vi.fn();
    const onBack = vi.fn();
    render(<PasswordRecovery setError={setError} onBack={onBack} />);
    fireEvent.change(screen.getByLabelText(/E-mail da conta/i), { target: { value: 'master@jp2.local' } });
    fireEvent.change(screen.getByLabelText(/Código de 6 dígitos/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Verificar MFA/i }));
    await waitFor(() => expect(screen.getByRole('heading', { name: /Nova senha/i })).toBeTruthy());
    expect(document.body.textContent).not.toContain('STALE-TOKEN-TO-NOT-REUSE');

    fireEvent.change(screen.getByLabelText(/^Nova senha$/, { selector: 'input' }), { target: { value: 'Nova-senha-2026!' } });
    fireEvent.change(screen.getByLabelText(/^Confirmar nova senha$/), { target: { value: 'Nova-senha-2026!' } });
    fireEvent.click(screen.getByRole('button', { name: /Atualizar senha/i }));

    await waitFor(() => expect(screen.getByRole('heading', { name: /Recuperar acesso/i })).toBeTruthy());
    // the MFA credential is NOT re-requested with the stale token — the client
    // returns to the MFA step and a NEW authorization must be verified.
    expect(onBack).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Verificar MFA/i })).toBeTruthy();
    expect(setError).toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('STALE-TOKEN-TO-NOT-REUSE');
    // the stale token must not be re-sent on the next MFA verification —
    // the next verify-mfa call carries only email + code
    fireEvent.change(screen.getByLabelText(/Código de 6 dígitos/i), { target: { value: '654321' } });
    apiFetchMock.mockResolvedValueOnce({ ok: true, token: 'FRESH-TOKEN-OK', expiresAt: '2026-12-18T00:10:00.000Z' });
    fireEvent.click(screen.getByRole('button', { name: /Verificar MFA/i }));
    await waitFor(() => expect(apiFetchMock).toHaveBeenCalledTimes(3));
    const [url, options] = apiFetchMock.mock.calls[2]!;
    expect(url).toBe('/auth/recovery/verify-mfa');
    expect((options as { body: Record<string, unknown> }).body).toEqual({ email: 'master@jp2.local', code: '654321' });
  });

  it('keeps the new-password form open for a corrigível password-policy error', async () => {
    apiFetchMock
      .mockResolvedValueOnce({ ok: true, token: 'STILL-VALID-TOKEN', expiresAt: '2026-12-18T00:10:00.000Z' })
      .mockRejectedValueOnce(new ApiError({ status: 400, code: 'PASSWORD_SAME_AS_CURRENT', detail: 'Choose a password different from the current one' }));
    const setError = vi.fn();
    const onBack = vi.fn();
    render(<PasswordRecovery setError={setError} onBack={onBack} />);
    fireEvent.change(screen.getByLabelText(/E-mail da conta/i), { target: { value: 'master@jp2.local' } });
    fireEvent.change(screen.getByLabelText(/Código de 6 dígitos/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Verificar MFA/i }));
    await waitFor(() => expect(screen.getByRole('heading', { name: /Nova senha/i })).toBeTruthy());

    fireEvent.change(screen.getByLabelText(/^Nova senha$/, { selector: 'input' }), { target: { value: 'Nova-senha-2026!' } });
    fireEvent.change(screen.getByLabelText(/^Confirmar nova senha$/), { target: { value: 'Nova-senha-2026!' } });
    fireEvent.click(screen.getByRole('button', { name: /Atualizar senha/i }));

    // the corrigível error keeps the password step open — token preserved, no
    // MFA re-request, no back to login — and the field content is kept.
    await waitFor(() => expect(setError).toHaveBeenCalled());
    expect(screen.getByRole('heading', { name: /Nova senha/i })).toBeTruthy();
    expect(onBack).not.toHaveBeenCalled();
    expect((screen.getByLabelText(/^Nova senha$/, { selector: 'input' }) as HTMLInputElement).value).toBe('Nova-senha-2026!');
    expect((screen.getByLabelText(/^Confirmar nova senha$/) as HTMLInputElement).value).toBe('Nova-senha-2026!');
    expect(document.body.textContent).not.toContain('STILL-VALID-TOKEN');
  });
});
