import {
  Check,
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  type Relation,
} from 'typeorm';

import { LOCALES, sqlStringList, type Locale } from '../common/index.js';
import { Theme } from './theme.entity.js';
import { THEME_TITLE_MAX_LENGTH } from './words.constants.js';

/** The title of a theme in one interface language. */
@Entity('theme_translations')
@Check('themeTranslationsLocaleCheck', `"locale" IN (${sqlStringList(LOCALES)})`)
@Check('themeTranslationsTitleCheck', `"title" = btrim("title") AND "title" <> ''`)
export class ThemeTranslation {
  @PrimaryColumn({
    name: 'themeId',
    type: 'smallint',
    primaryKeyConstraintName: 'themeTranslationsPk',
  })
  themeId!: number;

  @PrimaryColumn({
    name: 'locale',
    type: 'varchar',
    length: 2,
    primaryKeyConstraintName: 'themeTranslationsPk',
  })
  locale!: Locale;

  @ManyToOne(() => Theme, (theme) => theme.translations, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'themeId',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'themeTranslationsThemeFk',
  })
  theme?: Relation<Theme>;

  @Column({ name: 'title', type: 'varchar', length: THEME_TITLE_MAX_LENGTH })
  title!: string;
}
