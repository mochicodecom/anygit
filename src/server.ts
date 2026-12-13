import http from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { createServer as createGitServer } from "just-git/server";
import { seed, table } from "./database.ts";
import { mortgageHooks } from "./push.ts";

export async function createServer(db = new PGlite()) {
  try {
    const { files, columns } = await seed(db);
    const git = createGitServer({ hooks: mortgageHooks(db, columns) });
    await git.createRepo(table, { defaultBranch: "main" });
    await git.commit(table, {
      branch: "main",
      author: { name: "anygit", email: "snapshot@anygit.local" },
      message: `Snapshot public.${table}`,
      files,
    });
    const server = http.createServer(git.nodeHandler);
    server.once("close", () => db.close());
    return server;
  } catch (error) {
    await db.close();
    throw error;
  }
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8080);
  const server = await createServer();
  server.listen(port, "0.0.0.0", () => console.log(`Serving /${table} on port ${port}`));
}
