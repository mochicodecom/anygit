import type { PGlite } from "@electric-sql/pglite";
import { getChangedFiles, getNewCommits, readBlob, resolveRef, type GitRepo } from "just-git/repo";
import type { ServerHooks } from "just-git/server";
import { applyEdits, type Column, type Edit } from "./database.ts";
import { rowSchema } from "./schema.ts";

const main = "refs/heads/main";
const decoder = new TextDecoder("utf-8", { fatal: true });

function parseJson(bytes: Uint8Array, path: string): unknown {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    throw new Error(`${path}: invalid JSON`);
  }
}

export function mortgageHooks(db: PGlite, columns: Column[]): ServerHooks {
  const schema = rowSchema(columns);
  let writing = false;

  async function changes(repo: GitRepo, from: string | null, to: string) {
    const edits: Edit[] = [];
    for (const { path, newHash, newMode } of await getChangedFiles(repo, from, to)) {
      const match = /^mortgages\/(-?\d+)\.json$/.exec(path);
      if (!match || (newHash && newMode !== "100644")) {
        throw new Error("Only regular mortgages/<id>.json files can change");
      }
      const id = Number(match[1]);
      if (!newHash) {
        edits.push({ id, data: null });
        continue;
      }

      const value = parseJson(await readBlob(repo, newHash), path);
      const result = schema.safeParse(value);
      if (!result.success) {
        const issue = result.error.issues[0];
        throw new Error(`${path}: ${issue.path.join(".")} ${issue.message}`);
      }
      if (String(result.data.id) !== match[1]) throw new Error(`${path}: id must match filename`);
      edits.push({ id, data: result.data });
    }
    return edits;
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
        const edits = await changes(repo, oldHash, newHash);
        await db.transaction(async tx => {
          if (await resolveRef(repo, main) !== oldHash) throw new Error("Stale main, pull first");
          await applyEdits(tx, edits);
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
