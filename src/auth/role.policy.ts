import { Policy } from '@nestjs/authorization';

import type { User } from '../users/user.entity.js';
import type { UserRole } from '../users/user.types.js';

/**
 * Account roles, checked by @Roles(). The user is the one AccessTokenAuth
 * loaded from the database on this request, so a role change applies to the
 * next request, not when the access token expires.
 */
@Policy()
export class RolePolicy {
  /** Whether the signed-in user has one of the roles; a guest has none. */
  hasRole(user: User | null, ...roles: UserRole[]): boolean {
    return user !== null && roles.includes(user.role);
  }
}
