# anygit

Clone a Postgres table with stock Git. At startup, the server seeds 104 synthetic
mortgages in PGlite, exports both files from one ordered query, then closes the
database. It serves one read-only commit on `main` from memory.

## Run

Use Node 22.18+ and Git.

```sh
npm ci
npm test
npm start
```

In another terminal, clone the snapshot. Set `PORT` on the server to change the
default port of 8080.

```sh
git clone http://localhost:8080/mortgage
git -C mortgage fsck --strict
```

- `mortgage.csv` preserves Postgres text formatting. NULL and empty strings both produce empty fields.
- `mortgage.json` includes column types, nullability, row count, sort key and snapshot time. JSON preserves nulls and drops trailing zeros on numbers.

Restarting creates a fresh snapshot with no history. Anyone who can reach the
server can clone it. Pushes return HTTP 403.

## Fly.io

Choose an available app name in `fly.toml`. Keep the existing configuration when
launching. Deploy one Machine so every clone sees the same commit until restart.

```sh
fly auth login
fly launch --no-deploy
fly deploy --ha=false
BASE_URL=https://anygit.fly.dev npm test
```

Use your app's URL for `BASE_URL`. This runs the clone and integrity checks
against that server, compares both files with a fresh local seed, and checks
write rejection using a dry-run push and an empty receive-pack request.
