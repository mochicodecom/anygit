import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { createServer } from "../src/server.ts";

const exec = promisify(execFile);

async function expectedRows() {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("../seed.sql", import.meta.url), "utf8"));
    // Read native values independently of the exporter's JSON projection.
    const { rows } = await db.query<Record<string, unknown>>(`
      SELECT id, borrower, principal, rate, term_months, start_date::text, is_fixed, note
      FROM public.mortgage ORDER BY id
    `);
    return rows;
  } finally {
    await db.close();
  }
}

async function start(t: TestContext) {
  const db = new PGlite();
  const server = await createServer(db);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server[Symbol.asyncDispose]());
  const address = server.address();
  assert(address && typeof address === "object");
  return { db, base: `http://127.0.0.1:${address.port}` };
}

async function clone(t: TestContext, base: string) {
  const dir = await mkdtemp(join(tmpdir(), "anygit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await exec("git", ["clone", new URL("/mortgage", base).href, dir]);
  const run = (...args: string[]) => exec("git", ["-C", dir, ...args]);
  const read = (file: string) => readFile(join(dir, "mortgages", file), "utf8");
  const write = (file: string, text: string) => writeFile(join(dir, "mortgages", file), text);
  async function commit() {
    await run("add", "-A");
    await run("-c", "user.name=Test", "-c", "user.email=test@example.org",
      "commit", "--no-gpg-sign", "-m", "Change mortgages");
  }
  return { run, read, write, commit };
}

test("git clone returns only shared metadata and one JSON file per mortgage", async (t) => {
  const base = process.env.BASE_URL || (await start(t)).base;
  const { run, read } = await clone(t, base);
  await run("fsck", "--strict");
  assert.equal((await run("branch", "--show-current")).stdout.trim(), "main");
  assert.equal((await run("rev-list", "--count", "HEAD")).stdout.trim(), "1");

  const expected = await expectedRows();
  assert.equal(expected.length, 104);
  const paths = expected.map(({ id }) => `mortgages/${id}.json`);
  paths.push("mortgages/_meta.json");
  assert.deepEqual((await run("ls-files")).stdout.trim().split("\n"), paths.sort());

  const meta = JSON.parse(await read("_meta.json"));
  assert.deepEqual(meta.source, { schema: "public", table: "mortgage" });
  assert.equal(meta.primary_key, "id");
  assert.deepEqual(Object.keys(meta).sort(), ["columns", "primary_key", "source"]);
  assert.deepEqual(meta.columns, [
    { name: "id", type: "integer", nullable: false, generated: true },
    { name: "borrower", type: "text", nullable: false },
    { name: "principal", type: "numeric(12,2)", nullable: false },
    { name: "rate", type: "numeric(5,3)", nullable: false },
    { name: "term_months", type: "integer", nullable: false },
    { name: "start_date", type: "date", nullable: false },
    { name: "is_fixed", type: "boolean", nullable: false },
    { name: "note", type: "text", nullable: true },
  ]);
  for (const { id, principal, rate, ...fields } of expected) {
    const json = JSON.parse(await read(`${id}.json`));
    assert.deepEqual(json, { ...fields, principal: Number(principal), rate: Number(rate) }, `${id}.json`);
  }

  const head = (await run("rev-parse", "HEAD")).stdout.trim();
  assert.equal((await run("ls-remote", "--heads", "origin")).stdout, `${head}\trefs/heads/main\n`);
});

test("a push creates, updates and deletes rows in Postgres and another clone can pull", async (t) => {
  const { db, base } = await start(t);
  const a = await clone(t, base);
  const b = await clone(t, base);
  const first = JSON.parse(await a.read("1.json"));
  const added = { ...first, borrower: "O'Brien", note: null };
  const updated = { ...first, note: "repaid", rate: 5.125, is_fixed: false };
  await a.write("105.json", JSON.stringify(added));
  await a.commit();
  await a.run("push", "origin", "main");
  await b.run("pull", "--ff-only");
  assert.deepEqual(JSON.parse(await b.read("105.json")), added);
  assert.equal(await b.read("_meta.json"), await a.read("_meta.json"));
  await a.write("1.json", JSON.stringify(updated));
  await a.commit();
  await a.run("rm", "mortgages/2.json");
  await a.commit();
  await a.run("push", "origin", "main");

  const result = await db.query("SELECT row_to_json(m) AS data FROM mortgage m WHERE id IN (1,2,105) ORDER BY id");
  assert.deepEqual(result.rows, [{ data: { id: 1, ...updated } }, { data: { id: 105, ...added } }]);
  await b.run("pull", "--ff-only");
  assert.deepEqual(JSON.parse(await b.read("105.json")), added);
  assert.deepEqual(JSON.parse(await b.read("1.json")), updated);
  await assert.rejects(b.read("2.json"), { code: "ENOENT" });
  await b.run("fsck", "--strict");
  await assert.rejects(a.run("push", "--force", "origin", "HEAD~1:main"), /fast-forward pushes/);
  await assert.rejects(a.run("push", "origin", "HEAD:refs/heads/other"), /fast-forward pushes/);
});

test("pull replaces temporary files with Postgres IDs in one follow-up commit", async (t) => {
  const { db, base } = await start(t);
  const { run, read, write, commit } = await clone(t, base);
  const row = JSON.parse(await read("1.json"));
  const alex = { ...row, borrower: "Alex Kim" };
  const sam = { ...row, borrower: "Sam Lee", note: "second" };
  const alexFile = JSON.stringify(alex, null, 4) + "\n";
  const samFile = JSON.stringify(sam);
  await write("new-alex.json", alexFile);
  await write("new-sam.json", samFile);
  await commit();
  const parent = (await run("rev-parse", "HEAD")).stdout;
  await run("push", "origin", "main");
  await run("pull", "--ff-only");
  assert.equal((await run("rev-parse", "HEAD^")).stdout, parent);
  assert.equal((await run("ls-files", "mortgages/new-*")).stdout, "");
  const expected = [{ id: 105, ...alex }, { id: 106, ...sam }];
  const result = await db.query("SELECT row_to_json(m) AS data FROM mortgage m WHERE id > 104 ORDER BY id");
  assert.deepEqual(result.rows, expected.map(data => ({ data })));
  assert.equal(await read("105.json"), alexFile);
  assert.equal(await read("106.json"), samFile);

  // The next sequence value is already claimed by an explicit ID in this push.
  await write("107.json", JSON.stringify(row));
  await write("new-alex.json", JSON.stringify(alex));
  await commit();
  await run("push", "origin", "main");
  await run("pull", "--ff-only");
  assert.deepEqual(JSON.parse(await read("107.json")), row);
  assert.deepEqual(JSON.parse(await read("108.json")), alex);
  await assert.rejects(read("new-alex.json"), { code: "ENOENT" });
  await run("fsck", "--strict");
});

test("invalid commits leave main and Postgres unchanged", async (t) => {
  const { db, base } = await start(t);
  const { run, read, write, commit } = await clone(t, base);
  const initial = (await run("rev-parse", "HEAD")).stdout.trim();
  const row = JSON.parse(await read("1.json"));
  const edit = (fields: object) => JSON.stringify({ ...row, ...fields });
  const invalid: [string, string, RegExp][] = [
    ["1.json", "{", /invalid JSON/],
    ["1.json", edit({ id: 1 }), /Unrecognized key: "id"/],
    ["01.json", edit({}), /Invalid ID/],
    ["2147483648.json", edit({}), /Invalid ID/],
    ["new-alex.json", edit({ id: 105 }), /Unrecognized key: "id"/],
    ["new-alex.json", edit({ rate: "6.25" }), /rate/],
    ["1.json", edit({ borrower: null }), /borrower/],
    ["1.json", edit({ is_fixed: "false" }), /is_fixed/],
    ["1.json", edit({ note: undefined }), /note/],
    ["1.json", edit({ term_months: 1.5 }), /term_months/],
    ["1.json", edit({ start_date: "2026-02-29" }), /start_date/],
    ["1.json", edit({ principal: 1.001 }), /principal/],
    ["1.json", edit({ rate: 100 }), /rate/],
    ["1.json", edit({ extra: 1 }), /extra/],
    ["_meta.json", "{}", /Only regular/],
    ["notes.txt", "ignored", /Only regular/],
  ];
  for (const [file, content, reason] of invalid) {
    await write(file, content);
    await run("rm", "mortgages/2.json");
    await commit();
    await assert.rejects(run("push", "origin", "main"), reason);
    await run("switch", "-C", "main", initial);
  }
  // Force a SQL failure after the first edit to exercise transaction rollback.
  await db.exec("ALTER TABLE mortgage ADD CHECK (id <> 105)");
  await run("rm", "mortgages/1.json");
  await write("105.json", edit({}));
  await commit();
  await assert.rejects(run("push", "origin", "main"), /check constraint/);
  await run("switch", "-C", "main", initial);

  await write("1.json", "{}");
  await commit();
  await write("1.json", JSON.stringify(row));
  await commit();
  await assert.rejects(run("push", "origin", "main"), /1.json/);
  assert.equal((await run("ls-remote", "--heads", "origin")).stdout, `${initial}\trefs/heads/main\n`);
  const { rows } = await db.query("SELECT id FROM mortgage WHERE id IN (1,2) ORDER BY id");
  assert.deepEqual(rows, [{ id: 1 }, { id: 2 }]);
});

test("competing pushes leave Postgres matching the winning commit", async (t) => {
  const { db, base } = await start(t);
  const clients = [await clone(t, base), await clone(t, base)];
  for (const [index, client] of clients.entries()) {
    const row = JSON.parse(await client.read("1.json"));
    await client.write("1.json", JSON.stringify({ ...row, note: String(index) }));
    await client.commit();
  }
  const results = await Promise.allSettled(clients.map(c => c.run("push", "origin", "main")));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  const latest = await clone(t, base);
  const winner = JSON.parse(await latest.read("1.json")).note;
  assert.equal(winner, String(results.findIndex(r => r.status === "fulfilled")));
  assert.deepEqual((await db.query("SELECT note FROM mortgage WHERE id = 1")).rows, [{ note: winner }]);
});
