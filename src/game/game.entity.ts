import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';

import { sqlStringList } from '../common/index.js';
import { Room } from '../rooms/room.entity.js';
import { TEAM_NUMBERS } from '../rooms/rooms.constants.js';
import type { TeamNumber } from '../rooms/rooms.types.js';
import { GameTeam } from './game-team.entity.js';
import { GAME_STATUSES } from './game.constants.js';
import type { GameStatus } from './game.types.js';

/**
 * A game played in a room, from its start to its result. The room plays its
 * games one after another; its teams and players are copied at the start
 * (GameTeam, GamePlayer), so the lobby can change while the game runs.
 */
@Entity('games')
// One running game per room.
@Index('gamesOneRunningUq', ['roomId'], {
  unique: true,
  where: `"status" IN ('active', 'paused')`,
})
@Check('gamesStatusCheck', `"status" IN (${sqlStringList(GAME_STATUSES)})`)
@Check('gamesWinnerTeamCheck', `"winnerTeam" IN (${TEAM_NUMBERS.join(', ')})`)
@Check('gamesVersionCheck', `"version" >= 0`)
// A game has an end exactly when it is over.
@Check('gamesPausedUntilCheck', `("status" = 'paused') = ("pausedUntil" IS NOT NULL)`)
@Check('gamesFinishedAtCheck', `("status" IN ('finished', 'aborted')) = ("finishedAt" IS NOT NULL)`)
// Only a game with a result goes into the players' statistics.
@Check('gamesStatsRecordedAtCheck', `"statsRecordedAt" IS NULL OR "status" = 'finished'`)
// The finished games whose statistics are still to be recorded.
@Index('gamesStatsPendingIdx', ['finishedAt'], {
  where: `"status" = 'finished' AND "statsRecordedAt" IS NULL`,
})
export class Game {
  @PrimaryGeneratedColumn('uuid', { name: 'id', primaryKeyConstraintName: 'gamesPk' })
  id!: string;

  @Column({ name: 'roomId', type: 'uuid' })
  roomId!: string;

  @ManyToOne(() => Room)
  @JoinColumn({
    name: 'roomId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'gamesRoomFk',
  })
  room?: Relation<Room>;

  @Column({ name: 'status', type: 'varchar', length: 10, default: 'active' })
  status!: GameStatus;

  /** The team that won; NULL while the game runs, and for a draw or an aborted game. */
  @Column({ name: 'winnerTeam', type: 'smallint', nullable: true })
  winnerTeam!: TeamNumber | null;

  /** Goes up with every change players see, in its transaction (like `rooms.version`). */
  @Column({ name: 'version', type: 'integer', default: 0 })
  version!: number;

  /** While a team has fewer than two connected players: the game ends without a winner then. */
  @Column({ name: 'pausedUntil', type: 'timestamptz', nullable: true })
  pausedUntil!: Date | null;

  @Column({ name: 'startedAt', type: 'timestamptz', default: () => 'now()' })
  startedAt!: Date;

  @Column({ name: 'finishedAt', type: 'timestamptz', nullable: true })
  finishedAt!: Date | null;

  /** When the game went into its players' statistics (user_stats); once only. */
  @Column({ name: 'statsRecordedAt', type: 'timestamptz', nullable: true })
  statsRecordedAt!: Date | null;

  @OneToMany(() => GameTeam, (team) => team.game)
  teams?: Relation<GameTeam[]>;
}
