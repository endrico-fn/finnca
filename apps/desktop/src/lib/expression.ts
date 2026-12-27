import { parsePositiveDecimalToMinorBigInt } from "@/lib/money";

const MAX_EXPR_LENGTH = 512;
const MAX_EXPR_TOKENS = 128;
const MAX_EXPR_DEPTH = 32;

type Token =
  | { kind: "num"; value: number }
  | { kind: "op"; value: "+" | "-" | "*" | "/" }
  | { kind: "lparen" }
  | { kind: "rparen" };

function tokenize(input: string): Token[] | null {
  if (input.length === 0 || input.length > MAX_EXPR_LENGTH) {
    return null;
  }
  const tokens: Token[] = [];
  let idx = 0;

  while (idx < input.length) {
    const ch = input[idx] ?? "";
    if (/\s/.test(ch)) {
      idx += 1;
      continue;
    }
    if (tokens.length >= MAX_EXPR_TOKENS) {
      return null;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ kind: "op", value: ch });
      idx += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen" });
      idx += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen" });
      idx += 1;
      continue;
    }
    if ((ch >= "0" && ch <= "9") || ch === ".") {
      const start = idx;
      let dots = 0;
      let digits = 0;
      while (idx < input.length) {
        const cur = input[idx] ?? "";
        if (cur >= "0" && cur <= "9") {
          digits += 1;
          idx += 1;
        } else if (cur === ".") {
          dots += 1;
          idx += 1;
        } else {
          break;
        }
      }
      if (dots > 1 || digits === 0) {
        return null;
      }
      const value = Number(input.slice(start, idx));
      if (!Number.isFinite(value)) {
        return null;
      }
      tokens.push({ kind: "num", value });
      continue;
    }
    return null;
  }

  return tokens.length > 0 ? tokens : null;
}

/**
 * Evaluates a safe arithmetic expression (`+`, `-`, `*`, `/`, unary signs, parentheses)
 * without using `eval` or `Function`. Returns `null` on invalid syntax, division by zero,
 * non-finite results, or nesting deeper than 32 levels.
 */
export function evaluateSafeArithmetic(input: string): number | null {
  const tokens = tokenize(input.trim());
  if (!tokens) {
    return null;
  }
  let pos = 0;

  const peek = (): Token | undefined => tokens[pos];

  const parseExpr = (depth: number): number | null => {
    let lhs = parseTerm(depth);
    if (lhs === null) {
      return null;
    }
    while (true) {
      const tok = peek();
      if (tok?.kind !== "op" || (tok.value !== "+" && tok.value !== "-")) {
        break;
      }
      pos += 1;
      const rhs = parseTerm(depth);
      if (rhs === null) {
        return null;
      }
      lhs = tok.value === "+" ? lhs + rhs : lhs - rhs;
      if (!Number.isFinite(lhs)) {
        return null;
      }
    }
    return lhs;
  };

  const parseTerm = (depth: number): number | null => {
    let lhs = parseUnary(depth);
    if (lhs === null) {
      return null;
    }
    while (true) {
      const tok = peek();
      if (tok?.kind !== "op" || (tok.value !== "*" && tok.value !== "/")) {
        break;
      }
      pos += 1;
      const rhs = parseUnary(depth);
      if (rhs === null) {
        return null;
      }
      if (tok.value === "/") {
        if (rhs === 0) {
          return null;
        }
        lhs = lhs / rhs;
      } else {
        lhs = lhs * rhs;
      }
      if (!Number.isFinite(lhs)) {
        return null;
      }
    }
    return lhs;
  };

  const parseUnary = (depth: number): number | null => {
    let negate = false;
    let unaryCount = 0;
    while (true) {
      const tok = peek();
      if (tok?.kind !== "op" || (tok.value !== "+" && tok.value !== "-")) {
        break;
      }
      pos += 1;
      if (tok.value === "-") {
        negate = !negate;
      }
      unaryCount += 1;
      if (unaryCount > MAX_EXPR_DEPTH) {
        return null;
      }
    }
    const val = parsePrimary(depth);
    if (val === null) {
      return null;
    }
    return negate ? -val : val;
  };

  const parsePrimary = (depth: number): number | null => {
    const tok = peek();
    if (!tok) {
      return null;
    }
    if (tok.kind === "num") {
      pos += 1;
      return tok.value;
    }
    if (tok.kind === "lparen") {
      if (depth >= MAX_EXPR_DEPTH) {
        return null;
      }
      pos += 1;
      const inner = parseExpr(depth + 1);
      if (inner === null) {
        return null;
      }
      const close = peek();
      if (close?.kind !== "rparen") {
        return null;
      }
      pos += 1;
      return inner;
    }
    return null;
  };

  const result = parseExpr(0);
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) {
    return null;
  }
  return result;
}

/**
 * Parses either a plain positive decimal string or an arithmetic expression (e.g. `100 + 25`)
 * into positive minor units (`bigint`). Rejects non-positive values and excessive fractional precision.
 */
export function parsePositiveExpressionToMinorBigInt(raw: string, exponent: number): bigint | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  // Fast exact path for plain decimal strings (avoids floating-point precision loss).
  const direct = parsePositiveDecimalToMinorBigInt(trimmed, exponent);
  if (direct !== null) {
    return direct;
  }
  if (!/[+\-*/()]/.test(trimmed)) {
    return null;
  }
  const evaluated = evaluateSafeArithmetic(trimmed);
  if (evaluated === null || evaluated <= 0) {
    return null;
  }
  // Snap tiny IEEE-754 noise (e.g. 0.1 + 0.2 = 0.30000000000000004) to 12 significant decimals,
  // then validate exact exponent precision via parsePositiveDecimalToMinorBigInt.
  const normalized = Number(evaluated.toPrecision(12)).toString();
  return parsePositiveDecimalToMinorBigInt(normalized, exponent);
}
