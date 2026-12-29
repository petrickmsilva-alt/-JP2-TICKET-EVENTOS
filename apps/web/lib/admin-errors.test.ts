import { describe, expect, it } from 'vitest';
import { ApiError, type ApiProblem } from './api';
import { adminErrorMessage } from './admin-errors';

function apiError(problem: Partial<ApiProblem> & { code: string; detail: string }): ApiError {
  const full = { status: 422, ...problem } as ApiProblem;
  return new ApiError(full);
}

describe('adminErrorMessage', () => {
  it('maps VALIDATION_ERROR to a readable pt-BR message with bounded issues and correlation ref', () => {
    const error = apiError({
      code: 'VALIDATION_ERROR',
      detail: 'Request validation failed',
      correlationId: 'corr-abc',
      issues: [
        { path: 'limit', message: 'Too big: expected <=50' },
        { path: 'cursor', message: 'Invalid uuid' },
      ],
    });
    const message = adminErrorMessage(error);
    expect(message).toContain('válidos');
    expect(message).toContain('limit: Too big');
    expect(message).toContain('corr-abc');
    expect(message).not.toContain('Request validation failed');
  });

  it('keeps the server detail when the code is unknown but still surfaces it readably', () => {
    const error = apiError({ code: 'PAYOUT_ACCOUNT_MISSING', detail: 'An approved payout account is required' });
    const message = adminErrorMessage(error);
    expect(message).toContain('An approved payout account is required');
  });

  it('falls back for non-API errors and unknown codes without hiding the failure', () => {
    expect(adminErrorMessage(new Error('boom'))).toBe('boom');
    expect(adminErrorMessage('nope', 'Falha segura')).toBe('Falha segura');
  });

  it('bounds the issue list to 4 and counts the rest', () => {
    const error = apiError({
      code: 'VALIDATION_ERROR',
      detail: 'Request validation failed',
      issues: [
        { path: 'a', message: 'bad a' },
        { path: 'b', message: 'bad b' },
        { path: 'c', message: 'bad c' },
        { path: 'd', message: 'bad d' },
        { path: 'e', message: 'bad e' },
      ],
    });
    const message = adminErrorMessage(error);
    expect(message).toContain('bad d');
    expect(message).not.toContain('bad e');
    expect(message).toContain('+1');
  });
});
