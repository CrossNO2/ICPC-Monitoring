import { describe, expect, it } from 'vitest';
import { AdminCreatedLoginError, managerAuthError, validateAdminSetup } from './admin-setup';

describe('first administrator setup', () => {
  it('accepts only 1–64 ASCII username characters from the supported set', () => {
    for (const name of ['bduc', 'A0_.-', 'a'.repeat(64)]) expect(validateAdminSetup(name, 'a'.repeat(12)).username).toBe('');
    for (const name of ['', 'a'.repeat(65), 'nguyễn', 'abc def', 'abc\n']) expect(validateAdminSetup(name, 'a'.repeat(12)).username).not.toBe('');
  });
  it('enforces password boundaries without trimming', () => {
    for (const length of [12, 512]) expect(validateAdminSetup('bduc', ' '.repeat(length)).password).toBe('');
    for (const length of [11, 513]) expect(validateAdminSetup('bduc', 'a'.repeat(length)).password).not.toBe('');
  });
  it('uses safe messages appropriate to each stage', () => {
    const internal = new Error('secret-host internal stack');
    expect(managerAuthError(internal, true)).toContain('tạo tài khoản quản trị');
    expect(managerAuthError(internal, false)).toContain('đăng nhập');
    expect(managerAuthError(internal, true)).not.toContain('secret-host');
    expect(managerAuthError(new AdminCreatedLoginError(), true)).toContain('đã được tạo');
  });
});
