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
import { User } from '../users/user.entity.js';
import { Word } from '../words/word.entity.js';
import { ROUND_WORD_RESULTS } from './game.constants.js';
import type { RoundWordResult } from './game.types.js';
import { Round } from './round.entity.js';

/**
 * A word shown in a round, and what became of it. A skipped word goes back
 * to the deck and may come up again in the same round, once the other words
 * are out: each showing is a row of its own.
 */
@Entity('round_words')
@Index('roundWordsRoundIdx', ['roundId'])
// One word on the screen at a time.
@Index('roundWordsOnePendingUq', ['roundId'], { unique: true, where: `"result" = 'pending'` })
@Check('roundWordsResultCheck', `"result" IN (${sqlStringList(ROUND_WORD_RESULTS)})`)
// A word is resolved exactly when it has a result.
@Check('roundWordsResolvedAtCheck', `("result" = 'pending') = ("resolvedAt" IS NULL)`)
// Only a guessed word has who guessed it.
@Check('roundWordsGuessedByCheck', `("guessedBy" IS NOT NULL) = ("result" = 'guessed')`)
export class RoundWord {
  @PrimaryGeneratedColumn('uuid', { name: 'id', primaryKeyConstraintName: 'roundWordsPk' })
  id!: string;

  @Column({ name: 'roundId', type: 'uuid' })
  roundId!: string;

  @ManyToOne(() => Round, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'roundId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'roundWordsRoundFk',
  })
  round?: Relation<Round>;

  @Column({ name: 'wordId', type: 'integer' })
  wordId!: number;

  @ManyToOne(() => Word)
  @JoinColumn({
    name: 'wordId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'roundWordsWordFk',
  })
  word?: Relation<Word>;

  @Column({ name: 'result', type: 'varchar', length: 10, default: 'pending' })
  result!: RoundWordResult;

  @Column({ name: 'guessedBy', type: 'uuid', nullable: true })
  guessedBy!: string | null;

  @ManyToOne(() => User)
  @JoinColumn({
    name: 'guessedBy',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'roundWordsGuessedByFk',
  })
  guesser?: Relation<User>;

  @Column({ name: 'shownAt', type: 'timestamptz', default: () => 'now()' })
  shownAt!: Date;

  @Column({ name: 'resolvedAt', type: 'timestamptz', nullable: true })
  resolvedAt!: Date | null;
}
