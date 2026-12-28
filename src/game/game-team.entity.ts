import {
  Check,
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  type Relation,
} from 'typeorm';

import { TEAM_NUMBERS } from '../rooms/rooms.constants.js';
import type { TeamNumber } from '../rooms/rooms.types.js';
import { Game } from './game.entity.js';

/** One of the two teams of a game, with its score. */
@Entity('game_teams')
@Check('gameTeamsTeamNoCheck', `"teamNo" IN (${TEAM_NUMBERS.join(', ')})`)
@Check('gameTeamsScoreCheck', `"score" >= 0`)
export class GameTeam {
  @PrimaryColumn({ name: 'gameId', type: 'uuid', primaryKeyConstraintName: 'gameTeamsPk' })
  gameId!: string;

  @PrimaryColumn({ name: 'teamNo', type: 'smallint', primaryKeyConstraintName: 'gameTeamsPk' })
  teamNo!: TeamNumber;

  @ManyToOne(() => Game, (game) => game.teams, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'gameId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'gameTeamsGameFk',
  })
  game?: Relation<Game>;

  /** Never below zero (game rules, section 11); score_events say how it came about. */
  @Column({ name: 'score', type: 'integer', default: 0 })
  score!: number;
}
