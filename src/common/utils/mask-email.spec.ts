import { maskEmail } from './mask-email.js';

describe('maskEmail', () => {
  it.each([
    ['nick@example.com', 'n***@example.com'],
    ['a@example.com', 'a***@example.com'],
    ['first.last@mail.example.org', 'f***@mail.example.org'],
  ])('masks %s as %s', (email, masked) => {
    expect(maskEmail(email)).toBe(masked);
  });

  it.each(['', 'no-at-sign', '@example.com'])('hides all of %j', (email) => {
    expect(maskEmail(email)).toBe('***');
  });
});
