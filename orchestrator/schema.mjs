// Structured stage outputs (T13): the JSON Schemas in orchestrator/schemas/ and a small draft-07 validator for the
// subset they use (type, enum, required, properties, additionalProperties: false, items, min/maxItems,
// min/maxLength, minimum/maximum). Claude Code validates `outputFormat` itself and retries; this second check guards
// what the orchestrator writes to disk (qc/review.json, plan/creative_brief.json) and runs in tests.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SCHEMAS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "schemas");
const cache = new Map();

/** Schema by name (`review` -> schemas/review.json). Throws if missing or not JSON. */
export function loadSchema(name) {
  if (!cache.has(name)) cache.set(name, JSON.parse(fs.readFileSync(path.join(SCHEMAS_DIR, `${name}.json`), "utf8")));
  return cache.get(name);
}

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
const isType = (v, t) => (t === "number" ? typeof v === "number" && Number.isFinite(v) : t === "integer" ? Number.isInteger(v) : typeOf(v) === t);

/** Errors of `value` against `schema` ([] = valid), each "path: problem". */
export function validate(schema, value, at = "$") {
  const errs = [];
  if (!schema || typeof schema !== "object") return errs;
  if (schema.type) {
    const types = [].concat(schema.type);
    if (!types.some((t) => isType(value, t))) return [`${at}: expected ${types.join(" or ")}, got ${typeOf(value)}`];
  }
  if (schema.enum && !schema.enum.some((e) => e === value)) errs.push(`${at}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`);
  if (typeof value === "string") {
    if (schema.minLength != null && [...value].length < schema.minLength) errs.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.maxLength != null && [...value].length > schema.maxLength) errs.push(`${at}: longer than ${schema.maxLength}`);
  }
  if (typeof value === "number") {
    if (schema.minimum != null && value < schema.minimum) errs.push(`${at}: below ${schema.minimum}`);
    if (schema.maximum != null && value > schema.maximum) errs.push(`${at}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) errs.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.maxItems != null && value.length > schema.maxItems) errs.push(`${at}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errs.push(...validate(schema.items, v, `${at}[${i}]`)));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const k of schema.required || []) if (!(k in value)) errs.push(`${at}: missing "${k}"`);
    const props = schema.properties || {};
    for (const [k, v] of Object.entries(value)) {
      if (props[k]) errs.push(...validate(props[k], v, `${at}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${at}: unexpected "${k}"`);
    }
  }
  return errs;
}

/** query() outputFormat for a schema name. */
export function outputFormat(name) {
  return { type: "json_schema", schema: loadSchema(name) };
}
