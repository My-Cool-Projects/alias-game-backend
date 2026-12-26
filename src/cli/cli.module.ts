import { PasswordHasher } from '@nestjs/authentication';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { validate } from '../config/env.validation.js';
import { DatabaseModule } from '../database/database.module.js';
import { UsersModule } from '../users/users.module.js';
import { CreateAdminService } from './create-admin.service.js';

/**
 * Root module of the CLI commands: the database and the users, without HTTP,
 * Redis, queues or mail. The environment is validated as at app startup.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate }),
    DatabaseModule,
    UsersModule,
  ],
  providers: [
    CreateAdminService,
    // The app gets it from AuthenticationModule, with the same defaults.
    { provide: PasswordHasher, useValue: new PasswordHasher() },
  ],
})
export class CliModule {}
