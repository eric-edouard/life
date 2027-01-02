import { z } from "zod";

export const MAX_VAULT_BYTES = 8 * 1024 * 1024;
const vault = z.string().regex(/^[0-9a-f]{64}$/u);
const id = z.string().regex(/^[0-9a-f]{32}$/u);
const sealed = z
  .string()
  .min(40)
  .max(87384)
  .refine((value) => {
    const bytes = Buffer.from(value, "base64");
    return (
      bytes.length >= 28 &&
      bytes.length <= 65536 &&
      bytes.toString("base64") === value
    );
  });
const record = z.strictObject({ id, sealed });

export const CodeSaves = z
  .strictObject({
    vault,
    records: z.array(record),
    deleted: z.array(id),
  })
  .refine(
    ({ records, deleted }) =>
      new Set([...deleted, ...records.map((r) => r.id)]).size ===
      records.length + deleted.length
  );
export type CodeSaves = z.infer<typeof CodeSaves>;

export const CodeChange = z
  .strictObject({
    vault,
    save: record.optional(),
    remove: id.optional(),
    unlessCommitted: z.literal(true).optional(),
  })
  .refine(({ save, remove, unlessCommitted }) =>
    save ? !unlessCommitted && save.id !== remove : remove !== undefined
  );
export type CodeChange = z.infer<typeof CodeChange>;

export const VaultReplacement = z.strictObject({
  expected: CodeSaves.nullable(),
  replacement: CodeSaves.refine((value) => value.deleted.length === 0),
});
export type VaultReplacement = z.infer<typeof VaultReplacement>;
