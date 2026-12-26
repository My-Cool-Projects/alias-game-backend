import { PasswordHasher } from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  DEFAULT_LOCALE,
  fieldValidationErrors,
  uniqueViolationConstraint,
  type FieldValidationError,
} from '../common/index.js';
import { UsersRepository } from '../users/users.repository.js';
import type { CreatedAdmin } from './cli.types.js';
import { CreateAdminDto } from './dto/create-admin.dto.js';

/** Why `admin:create` made no account; `fields` lists the rules the input failed. */
export class CreateAdminError extends Error {
  constructor(
    message: string,
    readonly fields: FieldValidationError[] = [],
  ) {
    super(message);
    this.name = 'CreateAdminError';
  }
}

/**
 * Creates administrator accounts for `npm run admin:create`. Registration
 * never makes an admin; this is the only way to get the first one.
 *
 * The account is activated at once, with the password the operator typed, in
 * the default interface language (the admin changes it in the profile).
 */
@Injectable()
export class CreateAdminService {
  constructor(
    private readonly users: UsersRepository,
    private readonly hasher: PasswordHasher,
  ) {}

  async create(input: Record<string, unknown>): Promise<CreatedAdmin> {
    const admin = plainToInstance(CreateAdminDto, input);
    const errors = await validate(admin, {
      whitelist: true,
      forbidNonWhitelisted: true,
      validationError: { target: false, value: false },
    });
    if (errors.length > 0) {
      throw new CreateAdminError('The account details are invalid', fieldValidationErrors(errors));
    }

    try {
      const user = await this.users.insertAdmin({
        email: admin.email,
        nickname: admin.nickname,
        passwordHash: await this.hasher.hash(admin.password),
        uiLocale: DEFAULT_LOCALE,
        createdAt: new Date(),
      });
      return { id: user.id, email: user.email, nickname: user.nickname };
    } catch (error) {
      // Checked by the unique indexes. An account that is not activated yet
      // counts too: its owner may still activate it.
      switch (uniqueViolationConstraint(error)) {
        case 'usersEmailUq':
          throw new CreateAdminError('An account with this email exists already');
        case 'usersNicknameNormUq':
          throw new CreateAdminError('An account with this nickname exists already');
        default:
          throw error;
      }
    }
  }
}
