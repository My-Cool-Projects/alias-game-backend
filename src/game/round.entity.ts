import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';

import { sqlStringList } from '../common/index.js';
import { GamePlayer } from './game-player.entity.js';
import { ROUND_STATUSES } from './game.constants.js';
import { Game } from './game.entity.js';
import type { RoundStatus } from './game.types.js';

/**
 * A round: one team's turn, explained by one of its players until the
 * deadline the server set (`endsAt`). It is created `ready`, with its
 * explainer picked, and starts (`startedAt`) when the explainer says so.
 */
@Entity('rounds')
@Index('roundsNumberUq', ['gameId', 'number'], { unique: true })
// One open round per game: ready, active or paused.
@Index('roundsOneOpenUq', ['gameId'], {
  unique: true,
  where: `"status" IN ('ready', 'active', 'paused')`,
})
@Check('roundsStatusCheck', `"status" IN (${sqlStringList(ROUND_STATUSES)})`)
@Check('roundsNumberCheck', `"number" > 0`)
// The limit is the room's rules (skipLimit), which may change for new rooms.
@Check('roundsSkipsUsedCheck', `"skipsUsed" >= 0`)
@Check('roundsStreakCheck', `"streak" >= 0`)
@Check('roundsRemainingMsCheck', `"remainingMs" >= 0`)
@Check('roundsRemainingMsPausedCheck', `("status" = 'paused') = ("remainingMs" IS NOT NULL)`)
@Check('roundsStartedAtCheck', `("status" = 'ready') = ("startedAt" IS NULL)`)
export class Round {
  @PrimaryGeneratedColumn('uuid', { name: 'id', primaryKeyConstraintName: 'roundsPk' })
  id!: string;

  @Column({ name: 'gameId', type: 'uuid' })
  gameId!: string;

  @ManyToOne(() => Game, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'gameId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'roundsGameFk',
  })
  game?: Relation<Game>;

  /** 1, 2, ... in the order the rounds were played. */
  @Column({ name: 'number', type: 'smallint' })
  number!: number;

  @Column({ name: 'explainerId', type: 'uuid' })
  explainerId!: string;

  /** The explainer is a player of the game; their team is the one playing. */
  @ManyToOne(() => GamePlayer)
  @JoinColumn([
    {
      name: 'gameId',
      referencedColumnName: 'gameId',
      foreignKeyConstraintName: 'roundsExplainerFk',
    },
    {
      name: 'explainerId',
      referencedColumnName: 'userId',
      foreignKeyConstraintName: 'roundsExplainerFk',
    },
  ])
  explainer?: Relation<GamePlayer>;

  @Column({ name: 'status', type: 'varchar', length: 10, default: 'ready' })
  status!: RoundStatus;

  @Column({ name: 'skipsUsed', type: 'smallint', default: 0 })
  skipsUsed!: number;

  /** Words guessed in a row without a skip, for the streak bonus. */
  @Column({ name: 'streak', type: 'smallint', default: 0 })
  streak!: number;

  /** When the explainer started the round; NULL while it is ready. */
  @Column({ name: 'startedAt', type: 'timestamptz', nullable: true })
  startedAt!: Date | null;

  /** The server's deadline; NULL while the round is paused. */
  @Column({ name: 'endsAt', type: 'timestamptz', nullable: true })
  endsAt!: Date | null;

  /** Time left when the round was paused. */
  @Column({ name: 'remainingMs', type: 'integer', nullable: true })
  remainingMs!: number | null;

  /**
   * While the explainer of the open round has no socket: the round is aborted
   * then, unless they come back.
   */
  @Column({ name: 'explainerAwayUntil', type: 'timestamptz', nullable: true })
  explainerAwayUntil!: Date | null;

  @Column({ name: 'finishedAt', type: 'timestamptz', nullable: true })
  finishedAt!: Date | null;
}
