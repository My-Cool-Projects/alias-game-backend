import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';

import { LOCALES, sqlStringList, type Locale } from '../common/index.js';
import { User } from '../users/user.entity.js';
import { Theme } from '../words/theme.entity.js';
import { RoomPlayer } from './room-player.entity.js';
import {
  ROOM_CODE_LENGTH,
  ROOM_CODE_PATTERN,
  ROOM_STATUSES,
  ROUND_SECONDS,
} from './rooms.constants.js';
import type { RoomRules, RoomStatus, RoundSeconds } from './rooms.types.js';

/**
 * A room: its players gather in the lobby, pick teams and play games one
 * after another. The game language, theme, round length, target score and
 * rules are fixed for its games; so is the dictionary version, by
 * `createdAt` (see Word).
 */
@Entity('rooms')
@Index('roomsCodeUq', ['code'], { unique: true })
// Open lobbies by language, newest first.
@Index('roomsOpenIdx', ['language', 'createdAt'], { where: `"status" = 'lobby'` })
@Check('roomsCodeCheck', `"code" ~ '${ROOM_CODE_PATTERN}'`)
@Check('roomsLanguageCheck', `"language" IN (${sqlStringList(LOCALES)})`)
@Check('roomsRoundSecondsCheck', `"roundSeconds" IN (${ROUND_SECONDS.join(', ')})`)
@Check('roomsTargetScoreCheck', `"targetScore" > 0`)
@Check('roomsRulesCheck', `jsonb_typeof("rules") = 'object'`)
@Check('roomsStatusCheck', `"status" IN (${sqlStringList(ROOM_STATUSES)})`)
@Check('roomsVersionCheck', `"version" >= 0`)
// A room is closed exactly when it has a closing time.
@Check('roomsClosedAtCheck', `("status" = 'closed') = ("closedAt" IS NOT NULL)`)
// Only a lobby waits to be found abandoned.
@Check('roomsEmptySinceCheck', `"emptySince" IS NULL OR "status" = 'lobby'`)
// The lobbies nobody is online in, the longest empty first.
@Index('roomsEmptySinceIdx', ['emptySince'], { where: `"emptySince" IS NOT NULL` })
export class Room {
  @PrimaryGeneratedColumn('uuid', { name: 'id', primaryKeyConstraintName: 'roomsPk' })
  id!: string;

  /** What players type or follow a link with, upper case; unique for good. */
  @Column({ name: 'code', type: 'varchar', length: ROOM_CODE_LENGTH })
  code!: string;

  /** The host: who created the room, then the next player when the host leaves. */
  @Column({ name: 'ownerId', type: 'uuid' })
  ownerId!: string;

  @ManyToOne(() => User)
  @JoinColumn({
    name: 'ownerId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'roomsOwnerFk',
  })
  owner?: Relation<User>;

  /** The game language, independent of the players' interface languages. */
  @Column({ name: 'language', type: 'varchar', length: 2 })
  language!: Locale;

  @Column({ name: 'themeId', type: 'smallint' })
  themeId!: number;

  @ManyToOne(() => Theme)
  @JoinColumn({
    name: 'themeId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'roomsThemeFk',
  })
  theme?: Relation<Theme>;

  @Column({ name: 'roundSeconds', type: 'smallint' })
  roundSeconds!: RoundSeconds;

  /** The score that wins (game rules: 30 by default). */
  @Column({ name: 'targetScore', type: 'smallint', default: 30 })
  targetScore!: number;

  /** The scoring rules, a copy of the defaults at creation time. */
  @Column({ name: 'rules', type: 'jsonb' })
  rules!: RoomRules;

  @Column({ name: 'status', type: 'varchar', length: 10, default: 'lobby' })
  status!: RoomStatus;

  /**
   * Goes up by one with every change players see (a player joins, leaves or
   * is removed, picks a team, the host or the settings change), in the
   * transaction of the change: the `version` of `room:state`, so clients
   * keep the newest snapshot.
   */
  @Column({ name: 'version', type: 'integer', default: 0 })
  version!: number;

  /** Also the dictionary version the room plays. */
  @CreateDateColumn({ name: 'createdAt', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'closedAt', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  /**
   * Since when none of the lobby's players is online, as the maintenance job
   * last found it; null while someone is, or the room is not in its lobby.
   * The job closes a lobby empty for 30 minutes.
   */
  @Column({ name: 'emptySince', type: 'timestamptz', nullable: true })
  emptySince!: Date | null;

  @OneToMany(() => RoomPlayer, (player) => player.room)
  players?: Relation<RoomPlayer[]>;
}
