// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useState } from 'react';
import { PasswordField } from './password-field';

afterEach(cleanup);

function Harness({ autoComplete = 'current-password' }: { autoComplete?: string }) {
  const [value, setValue] = useState('JP2-Master-s3cr3t!');
  return (
    <form aria-label="login" onSubmit={(event) => { event.preventDefault(); setValue((v) => v); }}>
      <label htmlFor="email">E-mail</label>
      <input id="email" type="email" defaultValue="contato@masterplayx.com.br" />
      <PasswordField label="Senha" autoComplete={autoComplete} required minLength={12} value={value} onChange={setValue} name="password" />
      <button type="submit">Entrar</button>
    </form>
  );
}

describe('PasswordField', () => {
  it('renders the password hidden by default with a reveal button', () => {
    render(<PasswordField label="Senha" value="JP2-Master-s3cr3t!" onChange={() => undefined} required minLength={12} />);
    const input = screen.getByLabelText('Senha');
    expect((input as HTMLInputElement).type).toBe('password');
    expect((input as HTMLInputElement).required).toBe(true);
    expect((input as HTMLInputElement).minLength).toBe(12);
    const toggle = screen.getByRole('button', { name: /alternar visibilidade/i });
    expect(toggle).toBeTruthy();
    expect((toggle as HTMLButtonElement).type).toBe('button');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBeTruthy();
    expect(toggle.getAttribute('aria-controls')).toBe(input.id);
  });

  it('toggles visibility without losing the typed value and keeps aria state in sync', () => {
    render(<Harness />);
    const input = screen.getByLabelText('Senha');
    expect((input as HTMLInputElement).value).toBe('JP2-Master-s3cr3t!');

    const toggle = screen.getByRole('button', { name: /alternar visibilidade/i });
    fireEvent.click(toggle);
    expect((input as HTMLInputElement).type).toBe('text');
    expect((input as HTMLInputElement).value).toBe('JP2-Master-s3cr3t!');
    expect(screen.getByRole('button', { name: /alternar visibilidade/i }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: /alternar visibilidade/i }));
    expect((input as HTMLInputElement).type).toBe('password');
    expect((input as HTMLInputElement).value).toBe('JP2-Master-s3cr3t!');
  });

  it('stays a keyboard-focusable native button (Tab order intact)', () => {
    render(<Harness />);
    const toggle = screen.getByRole('button', { name: /alternar visibilidade/i });
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    expect(toggle.tagName).toBe('BUTTON');
    // Native button: Enter/Space activation is provided by the browser; the
    // accessible-name contract is verified above and aria-pressed is synced.
    expect(toggle.getAttribute('aria-controls')).toBeTruthy();
  });

  it('does not reset the typed value on either toggle direction', () => {
    function Controlled() {
      const [value, setValue] = useState('');
      return <PasswordField label="Senha" value={value} onChange={setValue} autoComplete="new-password" required minLength={12} />;
    }
    render(<Controlled />);
    const input = screen.getByLabelText('Senha');
    fireEvent.change(input, { target: { value: 'JP2-Master-s3cr3t!' } });
    expect((input as HTMLInputElement).value).toBe('JP2-Master-s3cr3t!');

    const toggle = screen.getByRole('button', { name: /alternar visibilidade/i });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: /alternar visibilidade/i }));
    expect((input as HTMLInputElement).value).toBe('JP2-Master-s3cr3t!');
    expect((input as HTMLInputElement).type).toBe('password');
  });

  it('passes autoComplete through to the input', () => {
    render(<PasswordField label="Nova senha" value="JP2-Master-s3cr3t!" onChange={() => undefined} autoComplete="new-password" required />);
    const nova = screen.getByLabelText('Nova senha') as HTMLInputElement;
    expect(nova.autocomplete).toBe('new-password');
  });
});

describe('PasswordField integration with the login form', () => {
  it('submits the password unchanged after a visible/hidden toggle cycle', () => {
    // Local form harness proving the typed value survives the visibility toggle
    function LoginForm() {
      const [email, setEmail] = useState('');
      const [password, setPassword] = useState('');
      const [result, setResult] = useState<{ email: string; password: string } | null>(null);
      return (
        <form
          aria-label="login"
          onSubmit={(event) => {
            event.preventDefault();
            setResult({ email, password });
          }}
        >
          <label htmlFor="email">E-mail</label>
          <input id="email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
          <PasswordField label="Senha" autoComplete="current-password" required minLength={12} value={password} onChange={setPassword} name="password" />
          <button type="submit">Entrar</button>
          {result ? <output data-testid="result">{result.email}|{result.password}</output> : null}
        </form>
      );
    }

    render(<LoginForm />);
    const email = screen.getByLabelText('E-mail');
    const password = screen.getByLabelText('Senha');
    fireEvent.change(email, { target: { value: 'contato@masterplayx.com.br' } });
    fireEvent.change(password, { target: { value: 'JP2-Master-s3cr3t!' } });

    // Toggle twice: hidden -> visible -> hidden, value preserved at each step
    fireEvent.click(screen.getByRole('button', { name: /alternar visibilidade/i }));
    expect((password as HTMLInputElement).type).toBe('text');
    expect((password as HTMLInputElement).value).toBe('JP2-Master-s3cr3t!');
    fireEvent.click(screen.getByRole('button', { name: /alternar visibilidade/i }));
    expect((password as HTMLInputElement).type).toBe('password');
    expect((password as HTMLInputElement).value).toBe('JP2-Master-s3cr3t!');

    fireEvent.click(screen.getByRole('button', { name: /entrar/i }));
    const out = screen.getByTestId('result');
    expect(out.textContent).toBe('contato@masterplayx.com.br|JP2-Master-s3cr3t!');
  });
});
