import { Injectable, type ExecutionContext } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Counts requests per signed-in user, else per client address (see
 * TRUST_PROXY). Runs after authentication, so `request.user` is set on routes
 * that need sign-in.
 *
 * HTTP only: socket events have limits of their own (SocketLimits, ChatService).
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  override async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    return await super.canActivate(context);
  }

  protected override async getTracker(request: Record<string, unknown>): Promise<string> {
    const user = request.user as { id?: unknown } | undefined;
    if (typeof user?.id === 'string') return `user:${user.id}`;
    return `ip:${await super.getTracker(request)}`;
  }
}
