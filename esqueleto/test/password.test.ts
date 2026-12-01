import { describe, expect, it } from 'vitest';
import { hashPassword, passwordProblem, verifyPassword } from '../src/auth/password';

describe('senha', () => {
  it('confere a senha certa e recusa a errada; hash com sal diferente a cada vez', async () => {
    const h = await hashPassword('minhaSenha123');
    expect(h).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(await verifyPassword('minhaSenha123', h)).toBe(true);
    expect(await verifyPassword('minhaSenha124', h)).toBe(false);
    expect(await hashPassword('minhaSenha123')).not.toBe(h);
  });
  it('sem hash ou hash inválido: recusa', async () => {
    expect(await verifyPassword('x', null)).toBe(false);
    expect(await verifyPassword('x', 'lixo')).toBe(false);
  });
  it('mínimo de 8 caracteres', () => {
    expect(passwordProblem('1234567')).toMatch(/8/);
    expect(passwordProblem('12345678')).toBeNull();
    expect(passwordProblem(undefined)).not.toBeNull();
  });
});
