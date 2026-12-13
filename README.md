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

Omit `id` and use a unique `new-<name>.json` per row. Push, then pull the
server's assignment commit. This example uses `jq` and creates one row.

```sh
git clone http://localhost:8080/mortgage
cd mortgage
jq 'del(.id) | .borrower = "Alex Kim"' mortgages/1.json > mortgages/new-alex.json
git add mortgages/new-alex.json && git commit -m "Create mortgage" && git push
git pull --ff-only
file=$(git diff --no-renames --name-only --diff-filter=A HEAD^ HEAD)
cat "$file"  # mortgages/105.json on a fresh server

git show "HEAD:$file" | jq '.note = "Paid"' > "$file"
git add "$file" && git commit -m "Mark mortgage paid" && git push

git rm "$file" && git commit -m "Delete mortgage" && git push
git log --oneline -- "$file"
```

## Write rules

- For explicit IDs and updates, `id` must match `mortgages/<id>.json`.
- Zod checks each commit against read-only `mortgages/_meta.json`. Include all other fields, even nullable ones, and no extra keys.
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
