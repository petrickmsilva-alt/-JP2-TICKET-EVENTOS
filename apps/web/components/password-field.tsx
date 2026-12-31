'use client';

import { useId, useState } from 'react';

interface PasswordFieldProps {
  /** Visible label text (rendered above the input). */
  label: string;
  /** Controlled value. Preserved across visibility toggles. */
  value: string;
  /** Called with the new input value on every keystroke. */
  onChange: (value: string) => void;
  /** HTML id and autoComplete hint for the input. */
  autoComplete?: string;
  /** Shown to screen readers as the control's accessible name. */
  'aria-label'?: string;
  required?: boolean;
  minLength?: number;
  name?: string;
  maxLength?: number;
  placeholder?: string;
}

/**
 * Accessible password input with a show/hide toggle.
 *
 * Default: hidden. Toggling only switches the input `type` — the typed value
 * is never reset. The toggle button is type="button" so clicking it never
 * submits the form. The button is fully keyboard-focusable and carries
 * an explicit aria-label/aria-pressed/aria-controls for assistive tech.
 */
export function PasswordField({
  label,
  value,
  onChange,
  autoComplete = 'current-password',
  'aria-label': ariaLabel = label,
  required = false,
  minLength,
  name,
  maxLength,
  placeholder,
}: PasswordFieldProps) {
  const autoId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const id = `jp2-password-${autoId}`;
  const [visible, setVisible] = useState(false);

  const toggle = () => setVisible((current) => !current);

  return (
    <div className="mp-password-field-group">
      <label htmlFor={id} className="mp-password-field-label">{label}</label>
      <span className="mp-password-field">
        <input
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          aria-label={ariaLabel}
          required={required}
          minLength={minLength}
          maxLength={maxLength}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <button
          type="button"
          className="mp-password-toggle"
          aria-pressed={visible}
          aria-label={`Alternar visibilidade: ${label}`}
          aria-controls={id}
          title={visible ? `Ocultar ${ariaLabel.toLowerCase()}` : `Mostrar ${ariaLabel.toLowerCase()}`}
          onClick={toggle}
        >
          {visible ? (
            <span className="mp-password-toggle-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
                <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
                <path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
                <line x1="2" y1="2" x2="22" y2="22" />
              </svg>
            </span>
          ) : (
            <span className="mp-password-toggle-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </span>
          )}
        </button>
      </span>
    </div>
  );
}
