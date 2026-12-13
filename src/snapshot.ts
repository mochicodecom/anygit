import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { stringify } from "csv-stringify/sync";

export const table = "mortgage";
const sortedBy = "id";

type Column = { name: string; type: string; nullable: boolean };
type Row = { csv: (string | null)[]; json: { id: number } & Record<string, unknown> };

function json(value: object) {
  return JSON.stringify(value, null, 2) + "\n";
}

function mortgageFiles(columns: Column[], rows: Row[]) {
  const files: Record<string, string> = {};
  files["mortgages/_meta.json"] = json({
    source: { schema: "public", table },
    snapshot_at: new Date().toISOString(),
    sorted_by: sortedBy,
    row_count: rows.length,
    columns,
  });
  for (const row of rows) {
    const path = `mortgages/${row.json.id}`;
    files[`${path}.json`] = json(row.json);
    files[`${path}.csv`] = stringify([row.csv]);
  }
  return files;
}

export async function snapshot() {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL("../seed.sql", import.meta.url), "utf8"));
    const { rows: columns } = await db.query<Column>(`
      SELECT attname AS name, format_type(atttypid, atttypmod) AS type,
             NOT attnotnull AS nullable
      FROM pg_attribute
      WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped
      ORDER BY attnum
    `, [`public.${table}`]);

    const fields = columns.map(({ name }) => `m."${name.replaceAll('"', '""')}"::text`);
    const { rows } = await db.query<Row>(`
      SELECT ARRAY[${fields.join(", ")}] AS csv, row_to_json(m) AS json
      FROM public.${table} AS m ORDER BY m.${sortedBy}
    `);
    return mortgageFiles(columns, rows);
  } finally {
    await db.close();
  }
}
