import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  type Relation,
} from 'typeorm';

import type { TeamNumber } from '../rooms/rooms.types.js';
import { User } from '../users/user.entity.js';
import { GameTeam } from './game-team.entity.js';

/**
 * A player of a game, in the team they had at its start. The row stays when
 * they leave (`leftAt`): rounds keep referring to their explainers.
 */
@Entity('game_players')
// The games of a user, e.g. for statistics.
@Index('gamePlayersUserIdx', ['userId'])
export class GamePlayer {
  @PrimaryColumn({ name: 'gameId', type: 'uuid', primaryKeyConstraintName: 'gamePlayersPk' })
  gameId!: string;

  @PrimaryColumn({ name: 'userId', type: 'uuid', primaryKeyConstraintName: 'gamePlayersPk' })
  userId!: string;

  @ManyToOne(() => User)
  @JoinColumn({
    name: 'userId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'gamePlayersUserFk',
  })
  user?: Relation<User>;

  @Column({ name: 'teamNo', type: 'smallint' })
  teamNo!: TeamNumber;

  @ManyToOne(() => GameTeam, { onDelete: 'CASCADE' })
  @JoinColumn([
    {
      name: 'gameId',
      referencedColumnName: 'gameId',
      foreignKeyConstraintName: 'gamePlayersTeamFk',
    },
    {
      name: 'teamNo',
      referencedColumnName: 'teamNo',
      foreignKeyConstraintName: 'gamePlayersTeamFk',
    },
  ])
  team?: Relation<GameTeam>;

  /** When the player left the room during the game; NULL while they are in it. */
  @Column({ name: 'leftAt', type: 'timestamptz', nullable: true })
  leftAt!: Date | null;
}
