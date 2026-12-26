import { Can } from '@nestjs/authorization';
import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension, ApiForbiddenResponse } from '@nestjs/swagger';

import { ErrorResponseDto } from '../common/index.js';
import type { UserRole } from '../users/user.types.js';
import { RolePolicy } from './role.policy.js';

/** Where @Roles() records its roles, for the access matrix test. */
export const ROLES_METADATA = 'alias:roles';

/** The OpenAPI extension that lists the roles of an operation (shown in Swagger UI). */
export const ROLES_OPENAPI_EXTENSION = 'x-roles';

/**
 * Lets only signed-in users with one of the roles call the route: anyone else
 * signed in gets 403 FORBIDDEN, a guest 401. For a route any signed-in user
 * may call, use `@Can.Anyone()`; for an open one, `@Public()`. A route with
 * none of the three answers 403 to everyone (AuthorizationModule).
 *
 * The role is read from the database on each request (see RolePolicy).
 */
export const Roles = (...roles: [UserRole, ...UserRole[]]) =>
  applyDecorators(
    Can(RolePolicy, 'hasRole', () => roles),
    SetMetadata(ROLES_METADATA, roles),
    ApiExtension(ROLES_OPENAPI_EXTENSION, roles),
    ApiForbiddenResponse({
      type: ErrorResponseDto,
      description: `code FORBIDDEN: the account's role is not ${roles.join(' or ')}.`,
    }),
  );
