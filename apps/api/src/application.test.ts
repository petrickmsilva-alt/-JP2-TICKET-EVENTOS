import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiPort } from './application';

const originalApiPort = process.env.API_PORT;
const originalPort = process.env.PORT;

beforeEach(() => { vi.spyOn(Logger, 'log').mockImplementation(() => {}); });
afterEach(() => {
  if (originalApiPort === undefined) delete process.env.API_PORT;
  else process.env.API_PORT = originalApiPort;
  if (originalPort === undefined) delete process.env.PORT;
  else process.env.PORT = originalPort;
  vi.restoreAllMocks();
});

describe('API listen port', () => {
  it('uses the Render PORT when API_PORT is not set', () => {
    delete process.env.API_PORT;
    process.env.PORT = '10000';
    expect(apiPort()).toBe(10000);
  });

  it('keeps API_PORT as the explicit local override', () => {
    process.env.API_PORT = '3001';
    process.env.PORT = '10000';
    expect(apiPort()).toBe(3001);
  });

  it('rejects an invalid Render PORT', () => {
    delete process.env.API_PORT;
    process.env.PORT = 'not-a-port';
    expect(() => apiPort()).toThrow(/API_PORT\/PORT is invalid/);
  });
});
