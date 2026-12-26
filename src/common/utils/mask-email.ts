/**
 * An address with its local part hidden but its first character, for a
 * message that names it to someone else: `nick@example.com` → `n***@example.com`.
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) {
    return '***';
  }
  return `${email[0]}***${email.slice(at)}`;
}
