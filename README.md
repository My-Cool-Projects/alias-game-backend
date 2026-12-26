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
