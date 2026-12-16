// A small JSON Schema (2020-12) checker for the keywords the console's kb_nav contract files use (tests/fixtures/kb_nav/*.schema.json):
// type (incl. lists and "integer"), enum, const, pattern, minLength, minimum, maxItems, required, properties, additionalProperties: false,
// items, $ref (local #/$defs/...), oneOf, not. An unknown keyword fails loudly, so a schema change the checker cannot read is never
// silently passed. Returns a list of errors ("" path = the root); empty = valid.
"use strict";
const KNOWN = new Set(["$schema", "$id", "title", "description", "type", "enum", "const", "pattern", "minLength", "minimum", "maxItems",
  "required", "properties", "additionalProperties", "items", "$ref", "$defs", "oneOf", "not"]);

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}
const isType = (v, t) => t === typeOf(v) || (t === "number" && typeOf(v) === "integer");

function validate(schema, value, root = schema, at = "") {
  const errs = [];
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) throw new Error(`json-schema-mini: unsupported keyword ${k} at ${at || "/"}`);
  if (schema.$ref) {
    const m = /^#\/\$defs\/([A-Za-z0-9_]+)$/.exec(schema.$ref);
    if (!m || !root.$defs || !root.$defs[m[1]]) throw new Error(`json-schema-mini: unresolvable $ref ${schema.$ref}`);
    errs.push(...validate(root.$defs[m[1]], value, root, at));
  }
  if (schema.type !== undefined) {
    const ts = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!ts.some((t) => isType(value, t))) { errs.push(`${at}: ${typeOf(value)} is not ${ts.join("|")}`); return errs; }
  }
  if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) errs.push(`${at}: not the constant ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) errs.push(`${at}: ${JSON.stringify(value)} not in enum`);
  if (typeof value === "string") {
    // JSON Schema patterns are ECMA-262 regexes, unanchored
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) errs.push(`${at}: ${JSON.stringify(value)} does not match ${schema.pattern}`);
    if (schema.minLength !== undefined && [...value].length < schema.minLength) errs.push(`${at}: shorter than ${schema.minLength}`);
  }
  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum) errs.push(`${at}: below ${schema.minimum}`);
  if (Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errs.push(`${at}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errs.push(...validate(schema.items, v, root, `${at}/${i}`)));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const r of schema.required || []) if (!(r in value)) errs.push(`${at}: missing ${r}`);
    const props = schema.properties || {};
    for (const [k, v] of Object.entries(value)) {
      if (props[k]) errs.push(...validate(props[k], v, root, `${at}/${k}`));
      else if (schema.additionalProperties === false) errs.push(`${at}: unexpected field ${k}`);
    }
  }
  if (schema.oneOf) {
    const ok = schema.oneOf.filter((s) => validate(s, value, root, at).length === 0).length;
    if (ok !== 1) errs.push(`${at}: matches ${ok} of oneOf (exactly one required)`);
  }
  if (schema.not && validate(schema.not, value, root, at).length === 0) errs.push(`${at}: matches a forbidden schema`);
  return errs;
}

module.exports = { validate };
