import { afterEach, describe, expect, it } from 'vitest';
import { ApiException } from './api-exception';
import { assertFictitiousWorkflow } from './domain';

const originalNodeEnv = process.env.NODE_ENV;
const originalFlag = process.env.ENABLE_REAL_APPROVALS;

afterEach(() => {
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
  if (originalFlag === undefined) delete process.env.ENABLE_REAL_APPROVALS;
  else process.env.ENABLE_REAL_APPROVALS = originalFlag;
});

describe('fictitious workflow guard', () => {
  it('allows the explicitly fictitious local workflow', () => {
    process.env.NODE_ENV = 'test';
    process.env.ENABLE_REAL_APPROVALS = 'false';
    expect(() => assertFictitiousWorkflow()).not.toThrow();
  });

  it.each(['true', 'false'])('locks real workflows in production even when the flag is %s', (flag) => {
    process.env.NODE_ENV = 'production';
    process.env.ENABLE_REAL_APPROVALS = flag;
    expectLocked();
  });

  it('does not enable the fictitious workflow when the real flag is true', () => {
    process.env.NODE_ENV = 'test';
    process.env.ENABLE_REAL_APPROVALS = 'true';
    expectLocked();
  });
});

function expectLocked(): void {
  try {
    assertFictitiousWorkflow();
    throw new Error('Expected REAL_WORKFLOW_LOCKED');
  } catch (error) {
    expect(error).toBeInstanceOf(ApiException);
    expect(error).toMatchObject({ status: 503, code: 'REAL_WORKFLOW_LOCKED' });
  }
}
