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

import { LOCALES, sqlStringList, type Locale } from '../common/index.js';
import { Theme } from './theme.entity.js';
import { WORD_MAX_LENGTH } from './words.constants.js';

/**
 * A word (or a phrase of several words) of one game language and theme.
 *
 * Words are never edited or deleted: a room plays the dictionary as it was
 * when the room was created, so it picks the words with `addedAt` before that
 * moment and `retiredAt` empty or after it. To change a word, retire it and
 * add the new spelling.
 */
@Entity('words')
// One live spelling per language and theme; a retired word may come back as a new row.
@Index('wordsLiveTextUq', ['language', 'themeId', 'textNorm'], {
  unique: true,
  where: '"retiredAt" IS NULL',
})
// Picking words for a room: by language and theme, then by the dates.
@Index('wordsPickIdx', ['language', 'themeId'])
@Check('wordsLanguageCheck', `"language" IN (${sqlStringList(LOCALES)})`)
// Trimmed, one space between the words of a phrase.
@Check('wordsTextCheck', `"text" = btrim("text") AND "text" <> '' AND "text" !~ '\\s\\s'`)
// Only the case: "е" and "ё" stay different letters.
@Check('wordsTextNormCheck', `"textNorm" = lower("text")`)
@Check('wordsRetiredAtCheck', `"retiredAt" IS NULL OR "retiredAt" >= "addedAt"`)
export class Word {
  @PrimaryGeneratedColumn('identity', {
    name: 'id',
    type: 'integer',
    generatedIdentity: 'ALWAYS',
    primaryKeyConstraintName: 'wordsPk',
  })
  id!: number;

  @Column({ name: 'themeId', type: 'smallint' })
  themeId!: number;

  @ManyToOne(() => Theme)
  @JoinColumn({
    name: 'themeId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'wordsThemeFk',
  })
  theme?: Relation<Theme>;

  /** The game language. */
  @Column({ name: 'language', type: 'varchar', length: 2 })
  language!: Locale;

  /** As the explainer sees it. */
  @Column({ name: 'text', type: 'varchar', length: WORD_MAX_LENGTH })
  text!: string;

  /** lower(text): answers are compared to it. Set together with `text`; a CHECK keeps them in step. */
  @Column({ name: 'textNorm', type: 'varchar', length: WORD_MAX_LENGTH })
  textNorm!: string;

  @CreateDateColumn({ name: 'addedAt', type: 'timestamptz' })
  addedAt!: Date;

  /** When the word left the dictionary; rooms created before still play it. */
  @Column({ name: 'retiredAt', type: 'timestamptz', nullable: true })
  retiredAt!: Date | null;
}
