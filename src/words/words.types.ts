import type { Locale } from '../common/index.js';

/** A theme with its titles and how many live words it has per game language. */
export interface AdminTheme {
  id: number;
  code: string;
  isActive: boolean;
  titles: Record<Locale, string>;
  liveWords: Record<Locale, number>;
}

export interface NewTheme {
  code: string;
  isActive: boolean;
  titles: Record<Locale, string>;
}

/** Changes to a theme; a field left out stays as it is. */
export interface ThemeChanges {
  code?: string;
  isActive?: boolean;
  titles?: Partial<Record<Locale, string>>;
}
