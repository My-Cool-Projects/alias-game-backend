import type { PasswordHasher, TokenService } from '@nestjs/authentication';

import { TooManyRequestsException } from '../common/index.js';
import type { User } from '../users/user.entity.js';
import type { UsersRepository } from '../users/users.repository.js';
import type { ActiveSessionService } from './active-session.service.js';
import type { EmailRateLimits } from './email-rate-limits.service.js';
import { LoginService } from './login.service.js';

const tokens = { accessToken: 'access', expiresIn: 900, refreshToken: 'refresh' };

function setup(user: Partial<User> | null, passwordValid: boolean) {
  const users = { findByEmail: vi.fn().mockResolvedValue(user) };
  const passwords = { verify: vi.fn().mockResolvedValue(passwordValid) };
  const tokenService = {
    issue: vi.fn().mockResolvedValue(tokens),
    revokeAll: vi.fn().mockResolvedValue(undefined),
  };
  const sessions = { start: vi.fn().mockResolvedValue('new-sid') };
  const rateLimits = {
    assertSignInAllowed: vi.fn().mockResolvedValue(undefined),
    recordFailedSignIn: vi.fn().mockResolvedValue(undefined),
    clearFailedSignIns: vi.fn().mockResolvedValue(undefined),
  };
  const service = new LoginService(
    users as unknown as UsersRepository,
    passwords as unknown as PasswordHasher,
    tokenService as unknown as TokenService,
    sessions as unknown as ActiveSessionService,
    rateLimits as unknown as EmailRateLimits,
  );
  return { service, passwords, tokenService, sessions, rateLimits };
}

const activeUser: Partial<User> = {
  id: 'user-1',
  passwordHash: 'stored-hash',
  activatedAt: new Date(),
  blockedAt: null,
};

describe('LoginService', () => {
  it('ends the previous session and issues tokens of a new one', async () => {
    const { service, tokenService, sessions } = setup(activeUser, true);

    await expect(service.login('player@example.com', 'secret')).resolves.toEqual(tokens);
    expect(tokenService.revokeAll).toHaveBeenCalledWith('user-1');
    expect(sessions.start).toHaveBeenCalledWith('user-1');
    expect(tokenService.issue).toHaveBeenCalledWith('user-1', {
      method: 'password',
      claims: { amr: ['pwd'], sid: 'new-sid' },
    });
  });

  // Every answer costs one hash check, so timing does not reveal the account.
  it.each([
    ['no account', null, false, 'INVALID_CREDENTIALS'],
    ['a wrong password', activeUser, false, 'INVALID_CREDENTIALS'],
    [
      'an account without a password',
      { ...activeUser, passwordHash: null, activatedAt: null },
      false,
      'ACCOUNT_NOT_ACTIVATED',
    ],
    ['a blocked account', { ...activeUser, blockedAt: new Date() }, true, 'ACCOUNT_BLOCKED'],
  ])('checks the password hash for %s', async (_, user, valid, code) => {
    const { service, passwords, tokenService, sessions } = setup(user, valid);

    await expect(service.login('player@example.com', 'secret')).rejects.toMatchObject({
      errorCode: code,
    });
    expect(passwords.verify).toHaveBeenCalledWith('secret', user?.passwordHash);
    expect(tokenService.issue).not.toHaveBeenCalled();
    expect(sessions.start).not.toHaveBeenCalled();
  });

  it('starts the failed sign-ins of the email over after a sign-in', async () => {
    const { service, rateLimits } = setup(activeUser, true);

    await service.login('player@example.com', 'secret');

    expect(rateLimits.clearFailedSignIns).toHaveBeenCalledWith('player@example.com');
    expect(rateLimits.recordFailedSignIn).not.toHaveBeenCalled();
  });

  it.each([
    ['counts', 'no account', null, false, 1],
    ['counts', 'a wrong password', activeUser, false, 1],
    ['does not count', 'an account not activated', { ...activeUser, activatedAt: null }, false, 0],
    ['does not count', 'a blocked account', { ...activeUser, blockedAt: new Date() }, true, 0],
  ])('%s a failed sign-in for %s', async (_, _case, user, valid, times) => {
    const { service, rateLimits } = setup(user, valid);

    await expect(service.login('player@example.com', 'secret')).rejects.toThrow();

    expect(rateLimits.recordFailedSignIn).toHaveBeenCalledTimes(times);
    expect(rateLimits.clearFailedSignIns).not.toHaveBeenCalled();
  });

  it('refuses before looking up the account once the email has too many failures', async () => {
    const { service, rateLimits, passwords, tokenService } = setup(activeUser, true);
    rateLimits.assertSignInAllowed.mockRejectedValue(new TooManyRequestsException(60));

    await expect(service.login('player@example.com', 'secret')).rejects.toBeInstanceOf(
      TooManyRequestsException,
    );
    expect(passwords.verify).not.toHaveBeenCalled();
    expect(tokenService.issue).not.toHaveBeenCalled();
  });
});
