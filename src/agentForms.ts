import type { FormAnswer, FormField } from "../media/chatProtocol.js";

export type FormValidationError = { key: string; reason: string };

function defaultValue(field: FormField): FormAnswer[string] | undefined {
  if (field.default !== undefined) return field.default;
  if (field.type === "boolean") return false;
  if (field.type === "multiselect") return [];
  return undefined;
}

function conditionMatches(field: FormField, answer: FormAnswer, fields: Map<string, FormField>): boolean {
  if (field.hidden) return false;
  for (const condition of field.when ?? []) {
    const source = fields.get(condition.key);
    const actual = Object.prototype.hasOwnProperty.call(answer, condition.key)
      ? answer[condition.key] : source ? defaultValue(source) : undefined;
    const matches = Array.isArray(actual) ? actual.includes(String(condition.value)) : actual === condition.value;
    if (condition.op === "eq" ? !matches : matches) return false;
  }
  return true;
}

function validStringFormat(value: string, format: NonNullable<FormField["format"]>): boolean {
  if (format === "email") return /^[^\s@]+@[^\s@]+$/.test(value);
  if (format === "uri") {
    try {
      new URL(value);
      return true;
    } catch {
      return false;
    }
  }
  if (format === "date") return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
  return !Number.isNaN(Date.parse(value));
}

function validString(field: FormField, value: unknown): string | undefined {
  if (typeof value !== "string") return "type";
  if (value.length === 0) return field.required ? "required" : undefined;
  if (field.required && value.trim().length === 0) return "required";
  if (field.options?.length && !field.options.some(option => option.value === value) &&
      !(field.custom && value.trim().length > 0)) return "options";
  if (field.minLength !== undefined && value.length < field.minLength) return "length";
  if (field.maxLength !== undefined && value.length > field.maxLength) return "length";
  if (field.pattern) {
    try {
      if (!new RegExp(`^(?:${field.pattern})$`).test(value)) return "pattern";
    } catch {
      // Ignore malformed patterns supplied by the service.
    }
  }
  if (field.format && !validStringFormat(value, field.format)) return "format";
  return undefined;
}

function validNumber(field: FormField, value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return "type";
  if (field.type === "integer" && !Number.isInteger(value)) return "type";
  if (typeof field.minimum === "number" && value < field.minimum) return "range";
  if (typeof field.maximum === "number" && value > field.maximum) return "range";
  return undefined;
}

function validMultiselect(field: FormField, value: unknown): string | undefined {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) return "type";
  if (new Set(value).size !== value.length) return "type";
  const options = new Set((field.options ?? []).map(option => option.value));
  if (value.some(item => item.length === 0 || item.trim().length === 0 || (!options.has(item) && !field.custom))) return "options";
  const minimum = field.minItems ?? (field.required ? 1 : 0);
  if (value.length < minimum) return "required";
  if (field.maxItems !== undefined && value.length > field.maxItems) return "range";
  return undefined;
}

export function validateFormAnswer(fields: FormField[], answer: FormAnswer): FormValidationError | undefined {
  const fieldMap = new Map(fields.map(field => [field.key, field]));
  for (const key of Object.keys(answer)) {
    const field = fieldMap.get(key);
    if (!field) return { key, reason: "unknown" };
    if (field.type === "external" || !conditionMatches(field, answer, fieldMap)) return { key, reason: "hidden" };
    let reason: string | undefined;
    if (field.type === "string") reason = validString(field, answer[key]);
    else if (field.type === "number" || field.type === "integer") reason = validNumber(field, answer[key]);
    else if (field.type === "boolean") reason = typeof answer[key] === "boolean" ? undefined : "type";
    else if (field.type === "multiselect") reason = validMultiselect(field, answer[key]);
    if (reason) return { key, reason };
  }
  for (const field of fields) {
    if (field.type === "external" || !conditionMatches(field, answer, fieldMap)) continue;
    if (!field.required) continue;
    if (!Object.prototype.hasOwnProperty.call(answer, field.key)) return { key: field.key, reason: "required" };
    if (field.type === "string" && answer[field.key] === "") return { key: field.key, reason: "required" };
    if (field.type === "multiselect" && Array.isArray(answer[field.key]) && (answer[field.key] as string[]).length === 0) {
      return { key: field.key, reason: "required" };
    }
  }
  return undefined;
}
