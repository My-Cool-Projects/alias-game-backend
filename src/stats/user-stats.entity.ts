import {
  Check,
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
  type Relation,
} from 'typeorm';

import { User } from '../users/user.entity.js';

/**
 * A player's own statistics (game rules, section 11; decisions of
 * 29.12.2026). Games count only when finished with a result (by score or with
 * no word left), and only for players still in them at the end; the words a
 * player guessed, explained or skipped count in any finished game. They never
 * change a team's score.
 */
@Entity('user_stats')
@Check('userStatsGamesCheck', `"games" = "wins" + "draws" + "losses"`)
@Check(
  'userStatsNotNegativeCheck',
  `"wins" >= 0 AND "draws" >= 0 AND "losses" >= 0 AND "wordsGuessed" >= 0 AND "wordsExplained" >= 0 AND "wordsSkipped" >= 0`,
)
export class UserStats {
  @PrimaryColumn({ name: 'userId', type: 'uuid', primaryKeyConstraintName: 'userStatsPk' })
  userId!: string;

  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'userId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'userStatsUserFk',
  })
  user?: Relation<User>;

  @Column({ name: 'games', type: 'integer', default: 0 })
  games!: number;

  @Column({ name: 'wins', type: 'integer', default: 0 })
  wins!: number;

  @Column({ name: 'draws', type: 'integer', default: 0 })
  draws!: number;

  @Column({ name: 'losses', type: 'integer', default: 0 })
  losses!: number;

  /** Words the player guessed. */
  @Column({ name: 'wordsGuessed', type: 'integer', default: 0 })
  wordsGuessed!: number;

  /** Words guessed while the player explained. */
  @Column({ name: 'wordsExplained', type: 'integer', default: 0 })
  wordsExplained!: number;

  /** Words the player skipped as the explainer. */
  @Column({ name: 'wordsSkipped', type: 'integer', default: 0 })
  wordsSkipped!: number;

  @UpdateDateColumn({ name: 'updatedAt', type: 'timestamptz' })
  updatedAt!: Date;
}
