import { readFile } from "node:fs/promises";
import type { PGlite, Transaction } from "@electric-sql/pglite";

export const table = "mortgage";
export type Column = { name: string; type: string; nullable: boolean; generated?: boolean };

function json(value: object) {
  return JSON.stringify(value, null, 2) + "\n";
}

export async function seed(db: PGlite) {
  await db.exec(await readFile(new URL("../seed.sql", import.meta.url), "utf8"));
  const { rows: columns } = await db.query<Column>(`
    SELECT attname AS name, format_type(atttypid, atttypmod) AS type,
           NOT attnotnull AS nullable, attidentity <> '' AS generated
    FROM pg_attribute
    WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped
    ORDER BY attnum
  `, [`public.${table}`]);

  const { rows } = await db.query<{ data: { id: number } & Record<string, unknown> }>(`
    SELECT row_to_json(m) AS data FROM public.mortgage AS m ORDER BY id
  `);
  const files: Record<string, string> = {};
  files["mortgages/_meta.json"] = json({
    source: { schema: "public", table },
    primary_key: "id",
    columns: columns.map(({ generated, ...column }) => generated ? { ...column, generated } : column),
  });
  for (const { data } of rows) {
    const { id, ...fields } = data;
    files[`mortgages/${id}.json`] = json(fields);
  }
  return { columns, files };
}

export type Edit = { id: number; data: Record<string, unknown> | null };

export async function insertMortgage(tx: Transaction, data: Record<string, unknown>) {
  const { borrower, principal, rate, term_months, start_date, is_fixed, note } = data;
  // Explicit IDs don't advance the identity sequence. Skip any they occupy.
  while (true) {
    const { rows } = await tx.query<{ id: number }>(`
      INSERT INTO public.mortgage (borrower, principal, rate, term_months, start_date, is_fixed, note)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (id) DO NOTHING RETURNING id
    `, [borrower, principal, rate, term_months, start_date, is_fixed, note]);
    if (rows.length) return rows[0].id;
  }
}

export async function applyEdits(tx: Transaction, edits: Edit[]) {
  for (const { id, data } of edits) {
    if (data === null) {
      await tx.query("DELETE FROM public.mortgage WHERE id = $1", [id]);
      continue;
    }
    await tx.query(`
      INSERT INTO public.mortgage
      SELECT * FROM json_populate_record(NULL::public.mortgage, $1::json)
      ON CONFLICT (id) DO UPDATE SET
        borrower = excluded.borrower, principal = excluded.principal,
        rate = excluded.rate, term_months = excluded.term_months,
        start_date = excluded.start_date, is_fixed = excluded.is_fixed,
        note = excluded.note
    `, [JSON.stringify({ ...data, id })]);
  }
}
