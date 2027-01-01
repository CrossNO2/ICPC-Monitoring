import test from 'node:test';
import assert from 'node:assert/strict';
import { credentials } from '../src/credentials';

test('first admin setup enforces server username and password boundaries before provisioning', () => {
  for (const username of ['', 'Quản lý', 'with space', 'a'.repeat(65)]) {
    assert.throws(() => credentials({ username, password: 'a'.repeat(12) }, true), /Tên đăng nhập/);
  }
  for (const length of [0, 8, 11, 513]) {
    assert.throws(() => credentials({ username: 'bduc', password: 'a'.repeat(length) }, true), /12.*512/);
  }
  for (const length of [12, 256, 257, 512]) {
    const input = { username: 'A_1.-'.repeat(12), password: 'a'.repeat(length) };
    assert.deepEqual(credentials(input, true), input);
  }
});

test('login preserves existing short student passwords and accepts the server maximum unchanged', () => {
  for (const password of ['123', ' a password ', 'a'.repeat(512)]) {
    assert.deepEqual(credentials({ username: 'student', password }), { username: 'student', password });
  }
  for (const value of [null, {}, { username: 'x', password: 12 }, { username: 'x', password: 'a'.repeat(513) }]) {
    assert.throws(() => credentials(value), /Thông tin/);
  }
});
