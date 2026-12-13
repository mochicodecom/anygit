# anygit

Edit a Postgres table with stock Git. The server starts with 104 synthetic
mortgages in PGlite. Git history and rows live in memory and reset on restart.

## Run

Use Node 22.18+ and Git. Set `PORT` to override 8080.

```sh
npm ci
npm test
npm start
```

## Create, update, delete

In another terminal, use `jq` to copy mortgage 1 as 105. Each push writes to Postgres.

```sh
git clone http://localhost:8080/mortgage
cd mortgage
file=mortgages/105.json

jq '.id = 105 | .borrower = "Alex Kim"' mortgages/1.json > "$file"
git add "$file" && git commit -m "Create mortgage 105" && git push

git show "HEAD:$file" | jq '.note = "Paid"' > "$file"
git add "$file" && git commit -m "Mark mortgage 105 paid" && git push

git rm "$file" && git commit -m "Delete mortgage 105" && git push
git log --oneline -- "$file"
```

Use `git pull --ff-only` to get changes from other clients.

## Write rules

- The integer ID must match `mortgages/<id>.json`.
- Zod checks each commit against the schema in read-only `mortgages/_meta.json`. Include every field, even nullable ones, and no extra keys.
- Push fast-forward changes to `main` only. Each push runs in one SQL transaction.

## Deployment

**Anyone who can reach the server can read and change the data.** Use a trusted
network. Fly's idle shutdown resets this in-memory demo.

Choose an available app name in `fly.toml` and keep the existing configuration.

```sh
fly auth login
fly launch --no-deploy
fly deploy --ha=false
BASE_URL=https://anygit.fly.dev npm test
```

Use your app's URL for `BASE_URL` to check a freshly seeded clone. Write tests
always run against temporary local servers.
