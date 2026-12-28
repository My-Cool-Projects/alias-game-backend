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
import type { TeamNumber } from '../rooms/rooms.types.js';
import { GameTeam } from './game-team.entity.js';
import { SCORE_REASONS } from './game.constants.js';
import type { ScoreReason } from './game.types.js';
import { RoundWord } from './round-word.entity.js';
import { Round } from './round.entity.js';

/**
 * A change of a team's score and why; `game_teams.score` is their sum. A word
 * counts once per reason, so a repeated answer cannot score twice.
 */
@Entity('score_events')
@Index('scoreEventsGameIdx', ['gameId'])
@Index('scoreEventsRoundIdx', ['roundId'])
@Index('scoreEventsWordReasonUq', ['roundWordId', 'reason'], { unique: true })
@Check('scoreEventsReasonCheck', `"reason" IN (${sqlStringList(SCORE_REASONS)})`)
export class ScoreEvent {
  /** bigint: arrives as a string from the driver. */
  @PrimaryGeneratedColumn('identity', {
    name: 'id',
    type: 'bigint',
    generatedIdentity: 'ALWAYS',
    primaryKeyConstraintName: 'scoreEventsPk',
  })
  id!: string;

  @Column({ name: 'gameId', type: 'uuid' })
  gameId!: string;

  @Column({ name: 'teamNo', type: 'smallint' })
  teamNo!: TeamNumber;

  @ManyToOne(() => GameTeam, { onDelete: 'CASCADE' })
  @JoinColumn([
    {
      name: 'gameId',
      referencedColumnName: 'gameId',
      foreignKeyConstraintName: 'scoreEventsTeamFk',
    },
    {
      name: 'teamNo',
      referencedColumnName: 'teamNo',
      foreignKeyConstraintName: 'scoreEventsTeamFk',
    },
  ])
  team?: Relation<GameTeam>;

  @Column({ name: 'roundId', type: 'uuid' })
  roundId!: string;

  @ManyToOne(() => Round, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'roundId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'scoreEventsRoundFk',
  })
  round?: Relation<Round>;

  /** The word it is about; NULL for a change that is about none. */
  @Column({ name: 'roundWordId', type: 'uuid', nullable: true })
  roundWordId!: string | null;

  @ManyToOne(() => RoundWord, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'roundWordId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'scoreEventsRoundWordFk',
  })
  roundWord?: Relation<RoundWord>;

  @Column({ name: 'reason', type: 'varchar', length: 20 })
  reason!: ScoreReason;

  /** The change actually made: a penalty at score 0 is stored as 0. */
  @Column({ name: 'delta', type: 'smallint' })
  delta!: number;

  @CreateDateColumn({ name: 'createdAt', type: 'timestamptz' })
  createdAt!: Date;
}
