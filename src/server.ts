import http from "node:http";
import { createServer as createGitServer } from "just-git/server";
import { snapshot, table } from "./snapshot.ts";

export async function createServer() {
  const git = createGitServer({});
  await git.createRepo(table, { defaultBranch: "main" });
  await git.commit(table, {
    branch: "main",
    author: { name: "anygit", email: "snapshot@anygit.local" },
    message: `Snapshot public.${table}`,
    files: await snapshot(),
  });
  // Only expose Git's two read endpoints. Reject writes before parsing a pack.
  return http.createServer((req, res) => {
    if (
      (req.method === "GET" && req.url === `/${table}/info/refs?service=git-upload-pack`) ||
      (req.method === "POST" && req.url === `/${table}/git-upload-pack`)
    ) {
      return git.nodeHandler(req, res);
    }
    res.writeHead(403).end("Read-only repository\n");
  });
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8080);
  const server = await createServer();
  server.listen(port, "0.0.0.0", () => console.log(`Serving /${table} on port ${port}`));
}
