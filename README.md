# alias-game

Real-time browser word-guessing game Alias for two teams.

## Create an administrator

Registration never makes an admin. Create one from the command line, with the
database settings of the target environment:

```bash
npm run admin:create -- --email admin@example.com --nickname Admin
```

The password is asked twice and not shown. The account is activated at once.
In a built image, run `npm run admin:create:prod -- ...` instead (no build step).

## Import the dictionary

The words of the game live in `data/dictionary`: `themes.csv` (`code,en,ru,uk`:
the theme code and its title in each interface language) and one
`words.<language>.csv` per game language (`theme,text`). Load them into the
database of the target environment after the migrations:

```bash
npm run words:import -- --dry-run   # check the files and show what would change
npm run words:import
```

The import is all or nothing, and a second run with the same files changes
nothing. New themes and words are added and listed themes get their titles.
Words are never edited: to fix a spelling, list the new one and run with
`--retire-missing`, which retires the live words of each file that it no longer
lists. Use `--dir <directory>` for other files, and `npm run words:import:prod
-- ...` in a built image.
