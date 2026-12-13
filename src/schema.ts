import { z } from "zod";
import type { Column } from "./database.ts";

function field(type: string): z.ZodType {
  switch (type) {
    case "integer": return z.int32();
    case "text": return z.string().refine(value => !value.includes("\0"), "NUL in text");
    case "boolean": return z.boolean();
    case "date": return z.iso.date().refine(value => !value.startsWith("0000-"), "Invalid year");
  }

  const numeric = /^numeric\((\d+),(\d+)\)$/.exec(type);
  if (!numeric) throw new Error(`Unsupported column type: ${type}`);
  const [, precision, scale] = numeric.map(Number);
  const limit = 10 ** (precision - scale);
  return z.number().gt(-limit).lt(limit).refine(
    value => Number(value.toFixed(scale)) === value,
    `Expected at most ${scale} decimal places`,
  );
}

export function rowSchema(columns: Column[]) {
  return z.strictObject(Object.fromEntries(columns.map(({ name, type, nullable }) => {
    const schema = field(type);
    return [name, nullable ? schema.nullable() : schema];
  })));
}
