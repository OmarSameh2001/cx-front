import type { JsonValue, Rule } from "@/utils/rules/engine";

// A calculated measure's formula (T4.7.1) as people write it, "(A - B) / C * 100",
// and as it is stored, a rule in the shared format. Both ways say the same:
// what can't be written as text (made outside this app) gives null.

const FUNCTIONS = ["round", "min", "max", "abs", "sum", "avg", "if", "and", "or", "not", "empty"];
const COMPARISONS = ["==", "!=", "<=", ">=", "<", ">"];
// how many of each it takes
const LEAST: Record<string, number> = { if: 2 };
const MOST: Record<string, number> = { round: 2, abs: 1, not: 1, empty: 1 };
const TOKEN = /\s*(?:((?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?)|([A-Za-z][A-Za-z0-9_]*)|(==|!=|<=|>=|[-+*/%<>(),]))/y;

export type Parsed = { rule: Rule } | { problem: "syntax" } | { problem: "noNumber" } | { problem: "unknown"; name: string };

class Wrong extends Error {
  constructor(readonly found: Exclude<Parsed, { rule: Rule }>) {
    super(found.problem);
  }
}
const syntax = () => new Wrong({ problem: "syntax" });

const ARITHMETIC = ["+", "-", "*", "/", "%", "abs", "round", "min", "max", "sum", "avg"];

/** Whether it can come to a number, not to a yes or no: as the API asks (schemas/dto.py). */
function givesNumber(node: JsonValue): boolean {
  if (node === null || typeof node !== "object" || Array.isArray(node)) return typeof node === "number";
  const [[op, raw]] = Object.entries(node);
  const args = (Array.isArray(raw) ? raw : [raw]) as JsonValue[];
  // condition, then, condition, then, else
  if (op === "if") return args.every((a, i) => (i % 2 === 0 && (i < args.length - 1 || args.length % 2 === 0)) || givesNumber(a));
  return op === "var" || (ARITHMETIC.includes(op) && args.every(givesNumber));
}

/** Arabic digits and signs as a keyboard may give them. */
const plain = (text: string) =>
  text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/٫/g, ".").replace(/،/g, ",").replace(/×/g, "*").replace(/÷/g, "/").replace(/[−–]/g, "-");

function tokensOf(text: string): string[] {
  const out: string[] = [];
  const source = plain(text).trimEnd();
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const found = TOKEN.exec(source);
    if (!found) throw syntax();
    out.push(found[1] ?? found[2] ?? found[3]);
  }
  return out;
}

/** `names`: of the numbers the formula may read. */
export function parseFormula(text: string, names: string[]): Parsed {
  try {
    const tokens = tokensOf(text);
    let at = 0;
    const next = () => tokens[at];
    const take = (wanted?: string) => {
      const token = tokens[at];
      if (token === undefined || (wanted !== undefined && token !== wanted)) throw syntax();
      at += 1;
      return token;
    };
    const binary = (operators: string[], inner: () => Rule): Rule => {
      let left = inner();
      while (operators.includes(next())) left = { [take()]: [left, inner()] } as Rule;
      return left;
    };
    const sum = (): Rule => binary(["+", "-"], () => binary(["*", "/", "%"], unary));
    const whole = (): Rule => {
      const left = sum();
      return COMPARISONS.includes(next()) ? ({ [take()]: [left, sum()] } as Rule) : left;
    };
    function unary(): Rule {
      if (next() === "-") {
        take();
        return { "-": [unary()] } as Rule;
      }
      return part();
    }
    function part(): Rule {
      const token = take();
      if (token === "(") {
        const inner = whole();
        take(")");
        return inner;
      }
      if (/^[\d.]/.test(token)) {
        if (!Number.isFinite(Number(token))) throw syntax();
        return Number(token);
      }
      if (!/^[A-Za-z]/.test(token)) throw syntax();
      if (next() !== "(") {
        if (!names.includes(token)) throw new Wrong({ problem: "unknown", name: token });
        return { var: token } as Rule;
      }
      if (!FUNCTIONS.includes(token)) throw new Wrong({ problem: "unknown", name: token });
      take("(");
      const args: Rule[] = [whole()];
      while (next() === ",") {
        take();
        args.push(whole());
      }
      take(")");
      if (args.length < (LEAST[token] ?? 1) || args.length > (MOST[token] ?? 50)) throw syntax();
      return { [token]: args } as Rule;
    }
    const rule = whole();
    if (at !== tokens.length) throw syntax();
    if (!givesNumber(rule as JsonValue)) throw new Wrong({ problem: "noNumber" });
    return { rule };
  } catch (e) {
    if (e instanceof Wrong) return e.found;
    throw e;
  }
}

const STRENGTH: Record<string, number> = { "+": 2, "-": 2, "*": 3, "/": 3, "%": 3 };

/** A stored formula as text; null when it says something text can't. */
export function formulaText(rule: Rule): string | null {
  // `strength`: of what is around it, so parentheses are only where they're needed
  const write = (node: JsonValue, strength: number): string | null => {
    if (typeof node === "number") return node < 0 ? `(${node})` : String(node);
    if (node === null || typeof node !== "object" || Array.isArray(node)) return null;
    const [[op, raw]] = Object.entries(node);
    const args = (Array.isArray(raw) ? raw : [raw]) as JsonValue[];
    if (op === "var") return args.length === 1 && typeof args[0] === "string" ? args[0] : null;
    const own = COMPARISONS.includes(op) ? 1 : STRENGTH[op];
    if (own === undefined) {
      if (!FUNCTIONS.includes(op)) return null;
      const inside = args.map((a) => write(a, 0));
      return inside.includes(null) ? null : `${op}(${inside.join(", ")})`;
    }
    if (args.length === 1) {
      if (op !== "-") return write(args[0], strength);
      const inner = write(args[0], 4);
      return inner === null ? null : strength > 1 ? `(-${inner})` : `-${inner}`;
    }
    if (own === 1 && args.length !== 2) return null;
    const parts = args.map((a, i) => write(a, i === 0 && own > 1 ? own : own + 1));
    if (parts.includes(null)) return null;
    const text = parts.join(` ${op} `);
    return own < strength ? `(${text})` : text;
  };
  return write(rule as JsonValue, 0);
}
