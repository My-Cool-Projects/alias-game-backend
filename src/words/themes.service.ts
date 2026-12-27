import { Injectable } from '@nestjs/common';

import { DataSource } from 'typeorm';

import {
  foreignKeyViolationConstraint,
  LOCALES,
  uniqueViolationConstraint,
  ValidationErrorCode,
  validationFailed,
  type Locale,
} from '../common/index.js';
import type { Theme } from './theme.entity.js';
import { ThemesRepository, type LiveWordCount } from './themes.repository.js';
import { themeCodeTaken, themeHasWords, themeNotFound } from './words.errors.js';
import type { AdminTheme, NewTheme, PlayableTheme, ThemeChanges } from './words.types.js';

/**
 * Themes of the dictionary, for the admin routes. A theme with words is never
 * deleted (rooms keep the words they played): it is turned off instead.
 */
@Injectable()
export class ThemesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly themes: ThemesRepository,
  ) {}

  async list(): Promise<AdminTheme[]> {
    const [themes, counts] = await Promise.all([
      this.themes.findAll(),
      this.themes.countLiveWords(),
    ]);
    return themes.map((theme) => toAdminTheme(theme, counts));
  }

  /**
   * Themes a room can be created with: active ones with live words, in the
   * game language when one is given.
   */
  async listPlayable(language?: Locale): Promise<PlayableTheme[]> {
    const [themes, counts] = await Promise.all([
      this.themes.findActive(),
      this.themes.countLiveWords(),
    ]);
    return themes
      .map((theme) => toAdminTheme(theme, counts))
      .filter(({ liveWords }) =>
        language ? liveWords[language] > 0 : LOCALES.some((locale) => liveWords[locale] > 0),
      )
      .map(({ id, code, titles, liveWords }) => ({ id, code, titles, words: liveWords }));
  }

  async create(theme: NewTheme): Promise<AdminTheme> {
    const id = await this.mapCodeTaken(
      this.dataSource.transaction(async (manager) => {
        const id = await this.themes.insert(manager, theme);
        await this.themes.saveTitles(manager, id, theme.titles);
        return id;
      }),
    );
    return await this.get(id);
  }

  /** Applies the changes and returns the theme as stored afterwards. */
  async update(id: number, changes: ThemeChanges): Promise<AdminTheme> {
    const titles = Object.values(changes.titles ?? {}).some((title) => title !== undefined);
    if (changes.code === undefined && changes.isActive === undefined && !titles) {
      throw validationFailed([{ field: '', code: ValidationErrorCode.NOTHING_TO_UPDATE }]);
    }

    await this.mapCodeTaken(
      this.dataSource.transaction(async (manager) => {
        // Locked: a concurrent delete waits, so the titles never land on a deleted theme.
        if (!(await this.themes.lock(manager, id))) throw themeNotFound();
        if (changes.code !== undefined || changes.isActive !== undefined) {
          await this.themes.update(manager, id, { code: changes.code, isActive: changes.isActive });
        }
        await this.themes.saveTitles(manager, id, changes.titles ?? {});
      }),
    );
    return await this.get(id);
  }

  /** Deletes a theme without words, with its titles. */
  async delete(id: number): Promise<void> {
    let deleted: boolean;
    try {
      deleted = await this.themes.delete(id);
    } catch (error) {
      // Checked by the foreign keys, not before deleting: a word added meanwhile
      // would pass a check. A room's theme has words too (they are never deleted).
      const constraint = foreignKeyViolationConstraint(error);
      if (constraint === 'wordsThemeFk' || constraint === 'roomsThemeFk') throw themeHasWords();
      throw error;
    }
    if (!deleted) throw themeNotFound();
  }

  private async get(id: number): Promise<AdminTheme> {
    const [theme, counts] = await Promise.all([
      this.themes.findById(id),
      this.themes.countLiveWords([id]),
    ]);
    // Deleted during the request.
    if (!theme) throw themeNotFound();
    return toAdminTheme(theme, counts);
  }

  /** Checked by the unique index: two concurrent requests would both pass a check. */
  private async mapCodeTaken<T>(write: Promise<T>): Promise<T> {
    try {
      return await write;
    } catch (error) {
      if (uniqueViolationConstraint(error) === 'themesCodeUq') throw themeCodeTaken();
      throw error;
    }
  }
}

function toAdminTheme(theme: Theme, counts: LiveWordCount[]): AdminTheme {
  const translations = theme.translations ?? [];
  const ofTheme = counts.filter((count) => count.themeId === theme.id);
  return {
    id: theme.id,
    code: theme.code,
    isActive: theme.isActive,
    titles: Object.fromEntries(
      LOCALES.map((locale) => [
        locale,
        translations.find((translation) => translation.locale === locale)?.title ?? '',
      ]),
    ) as AdminTheme['titles'],
    liveWords: Object.fromEntries(
      LOCALES.map((locale) => [
        locale,
        ofTheme.find((count) => count.language === locale)?.count ?? 0,
      ]),
    ) as AdminTheme['liveWords'],
  };
}
