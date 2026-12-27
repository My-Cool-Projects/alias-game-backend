import {
  Check,
  Column,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';

import { ThemeTranslation } from './theme-translation.entity.js';
import { THEME_CODE_MAX_LENGTH, THEME_CODE_PATTERN } from './words.constants.js';

/**
 * A theme of words (animals, food...). The same theme in every game language:
 * its words carry their language, its title comes in each interface language
 * (ThemeTranslation).
 */
@Entity('themes')
@Index('themesCodeUq', ['code'], { unique: true })
@Check('themesCodeCheck', `"code" ~ '${THEME_CODE_PATTERN}'`)
export class Theme {
  @PrimaryGeneratedColumn('identity', {
    name: 'id',
    type: 'smallint',
    generatedIdentity: 'ALWAYS',
    primaryKeyConstraintName: 'themesPk',
  })
  id!: number;

  /** Stable identifier for the import and the frontend; titles are translated. */
  @Column({ name: 'code', type: 'varchar', length: THEME_CODE_MAX_LENGTH })
  code!: string;

  /** False: not offered for new rooms. Rooms created before keep the theme. */
  @Column({ name: 'isActive', type: 'boolean', default: true })
  isActive!: boolean;

  @OneToMany(() => ThemeTranslation, (translation) => translation.theme)
  translations?: Relation<ThemeTranslation[]>;
}
