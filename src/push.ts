import type { PGlite, Transaction } from "@electric-sql/pglite";
import {
  createCommit, getChangedFiles, getNewCommits, readBlob, readCommit, resolveRef,
  updateTree, writeBlob, type GitRepo, type TreeUpdate,
} from "just-git/repo";
import type { ServerHooks } from "just-git/server";
import { applyEdits, insertMortgage, json, type Column, type Edit } from "./database.ts";
import { rowSchema } from "./schema.ts";

export const author = { name: "anygit", email: "snapshot@anygit.local" };
const main = "refs/heads/main";
const decoder = new TextDecoder("utf-8", { fatal: true });

type Draft = { path: string; data: Record<string, unknown> };

async function assignIds(repo: GitRepo, tx: Transaction, parent: string, drafts: Draft[]) {
  if (!drafts.length) return parent;
  const updates: TreeUpdate[] = [];
  const ids: number[] = [];
  for (const { path, data } of drafts) {
    const id = await insertMortgage(tx, data);
    const hash = await writeBlob(repo, json({ id, ...data }));
    updates.push({ path, hash: null }, { path: `mortgages/${id}.json`, hash });
    ids.push(id);
  }
  const { tree } = await readCommit(repo, parent);
  return createCommit(repo, {
    tree: await updateTree(repo, tree, updates),
    parents: [parent],
    author,
    message: `Assign mortgage IDs: ${ids.join(", ")}`,
  });
}

function parseJson(bytes: Uint8Array, path: string): unknown {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    throw new Error(`${path}: invalid JSON`);
  }
}

export function mortgageHooks(db: PGlite, columns: Column[]): ServerHooks {
  const schema = rowSchema(columns);
  const draftSchema = rowSchema(columns.filter(column => !column.generated));
  let writing = false;

  async function changes(repo: GitRepo, from: string | null, to: string) {
    const edits: Edit[] = [];
    const drafts: Draft[] = [];
    for (const { path, newHash, newMode } of await getChangedFiles(repo, from, to)) {
      const match = /^mortgages\/(-?\d+|new-[^/]+)\.json$/.exec(path);
      if (!match || (newHash && newMode !== "100644")) {
        throw new Error("Only regular mortgages/<id>.json or mortgages/new-<name>.json files can change");
      }
      const key = match[1];
      const draft = key.startsWith("new-");
      if (!newHash) {
        if (!draft) edits.push({ id: Number(key), data: null });
        continue;
      }

      const value = parseJson(await readBlob(repo, newHash), path);
      const result = (draft ? draftSchema : schema).safeParse(value);
      if (!result.success) {
        const issue = result.error.issues[0];
        throw new Error(`${path}: ${issue.path.join(".")} ${issue.message}`);
      }
      if (draft) {
        drafts.push({ path, data: result.data });
      } else {
        if (String(result.data.id) !== key) throw new Error(`${path}: id must match filename`);
        edits.push({ id: Number(key), data: result.data });
      }
    }
    return { edits, drafts };
  }

  return {
    async preReceive({ repo, updates }) {
      const update = updates[0];
      if (updates.length !== 1 || update.ref !== main || !update.isFF) {
        return { reject: true, message: "Only fast-forward pushes to main are allowed" };
      }
      // Keep the writer exclusive until Git advances main after the SQL commit.
      if (writing) return { reject: true, message: "Push in progress, pull and retry" };
      writing = true;
      const { oldHash, newHash } = update;
      try {
        // Validate all new commits, but apply only the final diff to Postgres.
        for await (const commit of getNewCommits(repo, oldHash, newHash)) {
          if (commit.hash !== newHash) await changes(repo, commit.parents[0] ?? null, commit.hash);
        }
        const { edits, drafts } = await changes(repo, oldHash, newHash);
        // Publish the follow-up in the same ref update, only after SQL succeeds.
        update.newHash = await db.transaction(async tx => {
          if (await resolveRef(repo, main) !== oldHash) throw new Error("Stale main, pull first");
          await applyEdits(tx, edits);
          return assignIds(repo, tx, newHash, drafts);
        });
      } catch (error) {
        writing = false;
        const message = error instanceof Error ? error.message : "Invalid push";
        return { reject: true, message: message.replace(/[\r\n]/g, " ").slice(0, 300) };
      }
    },
    postReceive() {
      writing = false;
    },
  };
}
