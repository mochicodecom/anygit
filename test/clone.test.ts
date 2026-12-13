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

test("git clone returns a single mortgage snapshot on main", async (t) => {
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

  const csv = parse(await readFile(join(dir, "mortgage.csv"), "utf8"));
  assert.equal(csv.length, 105);
  assert.deepEqual(csv[1], ["1", "Borrower 1", "100000.00", "6.250", "180", "2026-01-15", "true", ""]);
  assert.deepEqual(csv.slice(-4).map((row: string[]) => row[7]), [
    "paid early, no penalty", 'marked "paid"', "line one\nline two", "",
  ]);

  const expected = await expectedRows();
  assert.deepEqual(csv[0], Object.keys(expected[0]));
  assert.deepEqual(csv.slice(1), expected.map(row =>
    Object.values(row).map(value => String(value ?? ""))
  ));

  const json = JSON.parse(await readFile(join(dir, "mortgage.json"), "utf8"));
  assert.equal((await run("ls-files")).stdout, "mortgage.csv\nmortgage.json\n");
  assert.deepEqual(json.source, { schema: "public", table: "mortgage" });
  assert.equal(new Date(json.snapshot_at).toISOString(), json.snapshot_at);
  assert.equal(json.sorted_by, "id");
  assert.equal(json.row_count, csv.length - 1);
  assert.deepEqual(json.columns, [
    { name: "id", type: "integer", nullable: false },
    { name: "borrower", type: "text", nullable: false },
    { name: "principal", type: "numeric(12,2)", nullable: false },
    { name: "rate", type: "numeric(5,3)", nullable: false },
    { name: "term_months", type: "integer", nullable: false },
    { name: "start_date", type: "date", nullable: false },
    { name: "is_fixed", type: "boolean", nullable: false },
    { name: "note", type: "text", nullable: true },
  ]);
  assert.deepEqual(json.rows, expected.map(row => ({
    ...row, principal: Number(row.principal), rate: Number(row.rate),
  })));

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
