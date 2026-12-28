//! Safe recursive-descent arithmetic expression evaluator for amount inputs.

use rust_decimal::{Decimal, RoundingStrategy};

use crate::error::FinncaError;

const MAX_EXPRESSION_DEPTH: usize = 32;
const MAX_EXPRESSION_BYTES: usize = 512;
const MAX_EXPRESSION_TOKENS: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Token {
    Number(Decimal),
    Plus,
    Minus,
    Star,
    Slash,
    LParen,
    RParen,
}

fn tokenize(input: &str) -> Result<Vec<Token>, FinncaError> {
    if input.len() > MAX_EXPRESSION_BYTES {
        return Err(FinncaError::InvalidExpression {
            input: input.chars().take(64).collect(),
            reason: format!("expression length exceeds maximum of {MAX_EXPRESSION_BYTES} bytes"),
        });
    }
    let mut tokens = Vec::new();
    let mut chars = input.char_indices().peekable();

    while let Some(&(idx, ch)) = chars.peek() {
        if ch.is_whitespace() {
            chars.next();
            continue;
        }
        if tokens.len() >= MAX_EXPRESSION_TOKENS {
            return Err(FinncaError::InvalidExpression {
                input: input.chars().take(64).collect(),
                reason: format!("expression exceeds maximum of {MAX_EXPRESSION_TOKENS} tokens"),
            });
        }

        match ch {
            '+' => {
                chars.next();
                tokens.push(Token::Plus);
            }
            '-' => {
                chars.next();
                tokens.push(Token::Minus);
            }
            '*' => {
                chars.next();
                tokens.push(Token::Star);
            }
            '/' => {
                chars.next();
                tokens.push(Token::Slash);
            }
            '(' => {
                chars.next();
                tokens.push(Token::LParen);
            }
            ')' => {
                chars.next();
                tokens.push(Token::RParen);
            }
            c if c.is_ascii_digit() || c == '.' => {
                let start = idx;
                let mut end = idx + ch.len_utf8();
                chars.next();
                while let Some(&(next_idx, next_ch)) = chars.peek() {
                    if next_ch.is_ascii_digit() || next_ch == '.' {
                        end = next_idx + next_ch.len_utf8();
                        chars.next();
                    } else {
                        break;
                    }
                }
                let slice = &input[start..end];
                if slice.chars().filter(|&c| c == '.').count() > 1
                    || !slice.chars().any(|c| c.is_ascii_digit())
                {
                    return Err(FinncaError::InvalidExpression {
                        input: input.to_string(),
                        reason: format!("invalid numeric literal '{slice}'"),
                    });
                }
                let value = Decimal::from_str_exact(slice).map_err(|err| {
                    FinncaError::InvalidExpression {
                        input: input.to_string(),
                        reason: format!("invalid numeric literal '{slice}': {err}"),
                    }
                })?;
                tokens.push(Token::Number(value));
            }
            other => {
                return Err(FinncaError::InvalidExpression {
                    input: input.to_string(),
                    reason: format!("unexpected character '{other}'"),
                });
            }
        }
    }

    if tokens.is_empty() {
        return Err(FinncaError::InvalidExpression {
            input: input.to_string(),
            reason: "expression cannot be empty".to_string(),
        });
    }

    Ok(tokens)
}

struct Parser<'a> {
    input: &'a str,
    tokens: Vec<Token>,
    pos: usize,
}

impl<'a> Parser<'a> {
    const fn new(input: &'a str, tokens: Vec<Token>) -> Self {
        Self {
            input,
            tokens,
            pos: 0,
        }
    }

    fn peek(&self) -> Option<Token> {
        self.tokens.get(self.pos).copied()
    }

    fn advance(&mut self) {
        self.pos += 1;
    }

    fn error(&self, reason: &str) -> FinncaError {
        FinncaError::InvalidExpression {
            input: self.input.to_string(),
            reason: reason.to_string(),
        }
    }

    fn parse_expr(&mut self, depth: usize) -> Result<Decimal, FinncaError> {
        let mut lhs = self.parse_term(depth)?;

        while let Some(op @ (Token::Plus | Token::Minus)) = self.peek() {
            self.advance();
            let rhs = self.parse_term(depth)?;
            lhs = match op {
                Token::Plus => lhs
                    .checked_add(rhs)
                    .ok_or_else(|| self.error("arithmetic overflow"))?,
                Token::Minus => lhs
                    .checked_sub(rhs)
                    .ok_or_else(|| self.error("arithmetic overflow"))?,
                _ => unreachable!(),
            };
        }

        Ok(lhs)
    }

    fn parse_term(&mut self, depth: usize) -> Result<Decimal, FinncaError> {
        let mut lhs = self.parse_unary(depth)?;

        while let Some(op @ (Token::Star | Token::Slash)) = self.peek() {
            self.advance();
            let rhs = self.parse_unary(depth)?;
            lhs = match op {
                Token::Star => lhs
                    .checked_mul(rhs)
                    .ok_or_else(|| self.error("arithmetic overflow"))?,
                Token::Slash => {
                    if rhs.is_zero() {
                        return Err(self.error("division by zero"));
                    }
                    lhs.checked_div(rhs)
                        .ok_or_else(|| self.error("arithmetic overflow"))?
                }
                _ => unreachable!(),
            };
        }

        Ok(lhs)
    }

    fn parse_unary(&mut self, depth: usize) -> Result<Decimal, FinncaError> {
        let mut negate = false;
        let mut unary_count = 0_usize;

        while let Some(tok) = self.peek() {
            match tok {
                Token::Plus => {
                    self.advance();
                }
                Token::Minus => {
                    self.advance();
                    negate = !negate;
                }
                _ => break,
            }
            unary_count += 1;
            if unary_count > MAX_EXPRESSION_DEPTH {
                return Err(self.error("unary operator nesting depth exceeds maximum of 32"));
            }
        }

        let value = self.parse_primary(depth)?;
        if negate {
            Decimal::ZERO
                .checked_sub(value)
                .ok_or_else(|| self.error("arithmetic overflow"))
        } else {
            Ok(value)
        }
    }

    fn parse_primary(&mut self, depth: usize) -> Result<Decimal, FinncaError> {
        match self.peek() {
            Some(Token::Number(val)) => {
                self.advance();
                Ok(val)
            }
            Some(Token::LParen) => {
                if depth >= MAX_EXPRESSION_DEPTH {
                    return Err(self.error("nesting depth exceeds maximum of 32"));
                }
                self.advance();
                let inner = self.parse_expr(depth + 1)?;
                match self.peek() {
                    Some(Token::RParen) => {
                        self.advance();
                        Ok(inner)
                    }
                    _ => Err(self.error("missing closing parenthesis")),
                }
            }
            _ => Err(self.error("expected number or '('")),
        }
    }
}

/// Evaluates an arithmetic expression string using exact [`Decimal`] checked math.
///
/// Supports binary `+`, `-`, `*`, `/`, unary `+` and `-`, parentheses `(...)`, whitespace,
/// and decimal literals.
///
/// # Errors
///
/// Returns [`FinncaError::InvalidExpression`] on syntax errors, empty input, division by zero,
/// arithmetic overflow, trailing tokens, or nesting depth exceeding 32 levels.
pub fn evaluate_expression(input: &str) -> Result<Decimal, FinncaError> {
    let tokens = tokenize(input)?;
    let mut parser = Parser::new(input, tokens);
    let value = parser.parse_expr(0)?;
    if parser.peek().is_some() {
        return Err(parser.error("unexpected trailing token"));
    }
    // Snap 28-digit repeating decimal artifacts such as `(100 / 3) * 3 = 99.99999999999999999999999999`
    // back to exact values when rounding at 18 decimal places collapses trailing 9s/0s, without
    // hiding genuinely repeating fractions like `10 / 3`.
    let snapped = if value.scale() >= 24 {
        let candidate = value
            .round_dp_with_strategy(18, RoundingStrategy::MidpointAwayFromZero)
            .normalize();
        if candidate.scale() <= 12 {
            candidate
        } else {
            value
        }
    } else {
        value
    };
    Ok(snapped)
}

#[cfg(test)]
mod tests {
    use rust_decimal::Decimal;

    use crate::error::FinncaError;

    use super::evaluate_expression;

    #[test]
    fn evaluate_expression_handles_precedence_and_rejects_div_by_zero() {
        assert_eq!(
            evaluate_expression("45000 + 12500 * 2"),
            Ok(Decimal::from(70_000))
        );
        assert_eq!(evaluate_expression("(100 + 50) / 3"), Ok(Decimal::from(50)));
        assert_eq!(evaluate_expression("-25.5 + 10.5"), Ok(Decimal::from(-15)));

        for invalid in ["10 / 0", "10 / 0.0", "10 / (5 - 5)", "(1 + 2", ""] {
            assert!(
                matches!(
                    evaluate_expression(invalid),
                    Err(FinncaError::InvalidExpression { .. })
                ),
                "expected InvalidExpression for '{invalid}'"
            );
        }
    }

    #[test]
    fn evaluate_expression_handles_unary_nested_parens_and_depth_limit() {
        assert_eq!(evaluate_expression("-(10 + 5) * 2"), Ok(Decimal::from(-30)));
        assert_eq!(evaluate_expression("--5 + +3"), Ok(Decimal::from(8)));
        assert_eq!(evaluate_expression("10 * -2"), Ok(Decimal::from(-20)));

        let depth_32 = format!("{}1{}", "(".repeat(32), ")".repeat(32));
        assert_eq!(evaluate_expression(&depth_32), Ok(Decimal::from(1)));

        let depth_33 = format!("{}1{}", "(".repeat(33), ")".repeat(33));
        assert!(matches!(
            evaluate_expression(&depth_33),
            Err(FinncaError::InvalidExpression { .. })
        ));
    }

    #[test]
    fn evaluate_expression_rejects_malformed_tokens_and_trailing_input() {
        for invalid in [
            "   ",
            "1 + 2)",
            "1 2",
            "1 + * 2",
            "1e2 + 1",
            "1_000 + 1",
            "1.2.3",
            ".",
            "99999999999999999999999999999 * 99999999999999999999999999999",
        ] {
            assert!(
                matches!(
                    evaluate_expression(invalid),
                    Err(FinncaError::InvalidExpression { .. })
                ),
                "expected InvalidExpression for '{invalid}'"
            );
        }

        // Oversized input / token DoS bounds
        let huge = format!("{}1", "1+".repeat(200));
        assert!(matches!(
            evaluate_expression(&huge),
            Err(FinncaError::InvalidExpression { .. })
        ));

        // Repeating decimal cancellation `(100 / 3) * 3` snaps to exact 100
        assert_eq!(evaluate_expression("(100 / 3) * 3"), Ok(Decimal::from(100)));
    }
}
