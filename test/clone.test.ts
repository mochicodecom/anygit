import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { parse } from "csv-parse/sync";
import { createServer } from "../src/server.ts";

const exec = promisify(execFile);

async function expectedRows() {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("../seed.sql", import.meta.url), "utf8"));
    // Read native values independently of the exporter's text and JSON projections.
    const { rows } = await db.query<Record<string, unknown>>(`
      SELECT id, borrower, principal, rate, term_months, start_date::text, is_fixed, note
      FROM public.mortgage ORDER BY id
    `);
    return rows;
  } finally {
    await db.close();
  }
}

test("git clone returns shared metadata and one JSON and CSV file per mortgage", async (t) => {
  let base = process.env.BASE_URL;
  if (!base) {
    const server = await createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server[Symbol.asyncDispose]());
    const address = server.address();
    assert(address && typeof address === "object");
    base = `http://127.0.0.1:${address.port}`;
  }

  const dir = await mkdtemp(join(tmpdir(), "anygit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await exec("git", ["clone", new URL("/mortgage", base).href, dir]);
  const run = (...args: string[]) => exec("git", ["-C", dir, ...args]);
  await run("fsck", "--strict");
  assert.equal((await run("branch", "--show-current")).stdout.trim(), "main");
  assert.equal((await run("rev-list", "--count", "HEAD")).stdout.trim(), "1");

  const expected = await expectedRows();
  assert.equal(expected.length, 104);
  const paths = ["mortgages/_meta.json"];
  for (const { id } of expected) {
    paths.push(`mortgages/${id}.json`, `mortgages/${id}.csv`);
  }
  assert.deepEqual((await run("ls-files")).stdout.trim().split("\n"), paths.sort());

  const read = (file: string) => readFile(join(dir, "mortgages", file), "utf8");
  const meta = JSON.parse(await read("_meta.json"));
  assert.deepEqual(meta.source, { schema: "public", table: "mortgage" });
  assert.equal(new Date(meta.snapshot_at).toISOString(), meta.snapshot_at);
  assert.equal(meta.sorted_by, "id");
  assert.equal(meta.row_count, expected.length);
  assert.ok(!("rows" in meta));
  assert.deepEqual(meta.columns, [
    { name: "id", type: "integer", nullable: false },
    { name: "borrower", type: "text", nullable: false },
    { name: "principal", type: "numeric(12,2)", nullable: false },
    { name: "rate", type: "numeric(5,3)", nullable: false },
    { name: "term_months", type: "integer", nullable: false },
    { name: "start_date", type: "date", nullable: false },
    { name: "is_fixed", type: "boolean", nullable: false },
    { name: "note", type: "text", nullable: true },
  ]);
  for (const row of expected) {
    const json = JSON.parse(await read(`${row.id}.json`));
    assert.deepEqual(json, {
      ...row, principal: Number(row.principal), rate: Number(row.rate),
    }, `${row.id}.json`);
    const csv = parse(await read(`${row.id}.csv`));
    const fields = meta.columns.map(({ name }: { name: string }) => String(row[name] ?? ""));
    assert.deepEqual(csv, [fields], `${row.id}.csv`);
  }

  // Avoid creating a branch if a deployed server accidentally permits writes.
  const flags = process.env.BASE_URL ? ["--dry-run"] : [];
  await assert.rejects(run("push", ...flags, "origin", "HEAD:refs/heads/write-test"), /403/);
  const receive = await fetch(new URL("/mortgage/git-receive-pack", base), {
    method: "POST",
    headers: { "Content-Type": "application/x-git-receive-pack-request" },
    body: "0000",
  });
  assert.equal(receive.status, 403);
  const head = (await run("rev-parse", "HEAD")).stdout.trim();
  assert.equal((await run("ls-remote", "--heads", "origin")).stdout, `${head}\trefs/heads/main\n`);
});
