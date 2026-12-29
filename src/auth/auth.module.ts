import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';

import type { AppConfig } from '../config/config.types.js';
import { EmailModule } from '../email/email.module.js';
import { UsersModule } from '../users/users.module.js';
import { AccessTokenAuth } from './access-token.auth.js';
import { ActivationLinksService } from './activation-links.service.js';
import { ActivationService } from './activation.service.js';
import { ActiveSessionService } from './active-session.service.js';
import { ACCESS_TOKEN_TTL, REFRESH_FAMILY_TTL, REFRESH_TOKEN_TTL } from './auth.constants.js';
import { AuthController } from './auth.controller.js';
import { EmailChangeController } from './email-change.controller.js';
import { EmailChangeService } from './email-change.service.js';
import { EmailRateLimits } from './email-rate-limits.service.js';
import { EmailToken } from './email-token.entity.js';
import { EmailTokensRepository } from './email-tokens.repository.js';
import { ExpiredTokens } from './expired-tokens.service.js';
import { LoginService } from './login.service.js';
import { PasswordChangeController } from './password-change.controller.js';
import { PasswordChangeService } from './password-change.service.js';
import { PasswordResetLinksService } from './password-reset-links.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { RefreshTokenFamily } from './refresh-token-family.entity.js';
import { RefreshToken } from './refresh-token.entity.js';
import { RefreshTokensStore } from './refresh-tokens.store.js';
import { RegistrationService } from './registration.service.js';
import { RolePolicy } from './role.policy.js';
import { SessionTokensService } from './session-tokens.service.js';

@Module({
  imports: [
    // Global: its guard puts every route behind sign-in (open ones carry
    // @Public()), and it provides PasswordHasher (scrypt, the package's
    // defaults: N=2^17, r=8, p=1) and TokenService.
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: AppConfig) => ({
        accessToken: {
          key: config.get('ACCESS_TOKEN_SECRET', { infer: true }),
          ttl: ACCESS_TOKEN_TTL,
        },
        refreshToken: { ttl: REFRESH_TOKEN_TTL, absoluteTtl: REFRESH_FAMILY_TTL },
      }),
    }),
    // Global, after AuthenticationModule: its guard reads the user that one set.
    // Denies by default: a route needs @Public(), @Can.Anyone() or @Roles().
    AuthorizationModule.forRoot(),
    TypeOrmModule.forFeature([EmailToken, RefreshTokenFamily, RefreshToken]),
    UsersModule,
    EmailModule,
  ],
  controllers: [AuthController, PasswordChangeController, EmailChangeController],
  providers: [
    RegistrationService,
    ActivationService,
    ActivationLinksService,
    EmailTokensRepository,
    LoginService,
    SessionTokensService,
    PasswordResetService,
    PasswordChangeService,
    EmailChangeService,
    PasswordResetLinksService,
    ActiveSessionService,
    AccessTokenAuth,
    RefreshTokensStore,
    RolePolicy,
    EmailRateLimits,
    ExpiredTokens,
  ],
  // For the game gateway: which sessions ended, to close their sockets.
  // For the maintenance job: expired tokens go.
  exports: [ActiveSessionService, ExpiredTokens],
})
export class AuthModule {}
