import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';

import { sqlStringList } from '../common/index.js';
import { EMAIL_MAX_LENGTH } from '../users/user.constants.js';
import { User } from '../users/user.entity.js';
import { EMAIL_TOKEN_PURPOSES } from './auth.constants.js';
import type { EmailTokenPurpose } from './auth.types.js';

/**
 * A one-time link sent by email. Only the SHA-256 of the token is stored: the
 * token itself exists in the email alone. A token is spent by setting `usedAt`.
 */
@Entity('email_tokens')
@Index('emailTokensUserIdx', ['userId'])
// The expired links the maintenance job deletes.
@Index('emailTokensExpiresAtIdx', ['expiresAt'])
@Check('emailTokensPurposeCheck', `"purpose" IN (${sqlStringList(EMAIL_TOKEN_PURPOSES)})`)
// The new address goes with an email change link, and with no other.
@Check(
  'emailTokensNewEmailCheck',
  `("purpose" = 'emailChange') = ("newEmail" IS NOT NULL) AND "newEmail" = lower("newEmail")`,
)
export class EmailToken {
  @PrimaryGeneratedColumn('uuid', { name: 'id', primaryKeyConstraintName: 'emailTokensPk' })
  id!: string;

  @Column({ name: 'userId', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'userId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'emailTokensUserFk',
  })
  user?: Relation<User>;

  @Column({ name: 'purpose', type: 'varchar', length: 20 })
  purpose!: EmailTokenPurpose;

  /** SHA-256 of the token, hex. */
  @Index('emailTokensTokenHashUq', { unique: true })
  @Column({ name: 'tokenHash', type: 'char', length: 64 })
  tokenHash!: string;

  /**
   * emailChange only: the address the account moves to once the link (sent
   * there) is opened. Lower-cased, as users.email.
   */
  @Column({ name: 'newEmail', type: 'varchar', length: EMAIL_MAX_LENGTH, nullable: true })
  newEmail!: string | null;

  @Column({ name: 'expiresAt', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'usedAt', type: 'timestamptz', nullable: true })
  usedAt!: Date | null;

  @CreateDateColumn({ name: 'createdAt', type: 'timestamptz' })
  createdAt!: Date;
}
