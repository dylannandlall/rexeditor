//! Evaluate only the integer/boolean subset needed for byte layout.
use kaitai_expr::{BinOp, Expr, UnOp};
use kaitai_ksy::Value;

use super::{Reader, Result, Scope};

impl Reader<'_> {
    pub(super) fn number(&mut self, scope: &Scope, text: &str) -> Result<i128> {
        if text.len() > 256 {
            return Err("expression too long".into());
        }
        if let Ok(n) = text.parse() {
            return Ok(n);
        }
        let expr = kaitai_expr::parse(text).map_err(|e| e.to_string())?;
        self.eval(scope, &expr, 0)
    }

    fn eval(&mut self, scope: &Scope, expr: &Expr, depth: usize) -> Result<i128> {
        if depth > 48 || self.operations == 0 {
            return Err("expression limit reached".into());
        }
        self.operations -= 1;
        let next = depth + 1;
        match expr {
            Expr::Int(n) => Ok(*n),
            Expr::Bool(b) => Ok(*b as i128),
            Expr::Name(n) if n == "_index" => Ok(scope.index as i128),
            Expr::Name(n) if n == "_" => self.lookup(&scope.current),
            Expr::Name(n) => {
                if let Some(value) = scope.spec.instances.get(n).and_then(|a| a.value.as_ref()) {
                    if value.0.len() > 256 {
                        return Err("expression too long".into());
                    }
                    let e = kaitai_expr::parse(&value.0).map_err(|e| e.to_string())?;
                    return self.eval(scope, &e, next);
                }
                self.lookup(&format!("{}{n}", scope.prefix))
            }
            Expr::Attr { e, name } if matches!(e.as_ref(), Expr::Name(n) if n == "_io") => {
                match name.as_str() {
                    "size" => Ok((scope.end - scope.start) as i128),
                    "pos" => Ok((self.pos - scope.start) as i128),
                    "eof" => Ok((self.pos == scope.end) as i128),
                    _ => Err(format!("unsupported _io.{name}")),
                }
            }
            Expr::Attr { e, name } if name == "to_i" => self.eval(scope, e, next),
            Expr::Attr { .. } | Expr::Index { .. } => {
                let path = self.path(scope, expr, next)?;
                self.lookup(&path)
            }
            Expr::EnumRef { path, value } if path.len() == 1 => scope
                .spec
                .enums
                .get(&path[0])
                .or_else(|| self.root.enums.get(&path[0]))
                .and_then(|items| {
                    items.iter().find(|(_, v)| {
                        v.as_str().or_else(|| v.get("id").and_then(Value::as_str)) == Some(value)
                    })
                })
                .and_then(|(key, _)| key.as_i64())
                .map(i128::from)
                .ok_or_else(|| format!("unknown enum {expr}")),
            Expr::Unary { op, e } => {
                let n = self.eval(scope, e, next)?;
                match op {
                    UnOp::Neg => n.checked_neg().ok_or_else(|| "integer overflow".into()),
                    UnOp::Not => Ok((n == 0) as i128),
                    UnOp::BitNot => Ok(!n),
                }
            }
            Expr::Ternary { cond, then, else_ } => {
                let test = self.eval(scope, cond, next)?;
                self.eval(scope, if test != 0 { then } else { else_ }, next)
            }
            Expr::Binary { op, l, r } => {
                let a = self.eval(scope, l, next)?;
                if *op == BinOp::And && a == 0 {
                    return Ok(0);
                }
                if *op == BinOp::Or && a != 0 {
                    return Ok(1);
                }
                let b = self.eval(scope, r, next)?;
                match op {
                    BinOp::Add => a.checked_add(b),
                    BinOp::Sub => a.checked_sub(b),
                    BinOp::Mul => a.checked_mul(b),
                    BinOp::Div => a.checked_div(b),
                    BinOp::Mod => a.checked_rem_euclid(b),
                    BinOp::Shl => u32::try_from(b).ok().and_then(|n| a.checked_shl(n)),
                    BinOp::Shr => u32::try_from(b).ok().and_then(|n| a.checked_shr(n)),
                    BinOp::BitAnd => Some(a & b),
                    BinOp::BitOr => Some(a | b),
                    BinOp::BitXor => Some(a ^ b),
                    BinOp::And | BinOp::Or => Some((b != 0) as i128),
                    BinOp::Eq => Some((a == b) as i128),
                    BinOp::Ne => Some((a != b) as i128),
                    BinOp::Lt => Some((a < b) as i128),
                    BinOp::Gt => Some((a > b) as i128),
                    BinOp::Le => Some((a <= b) as i128),
                    BinOp::Ge => Some((a >= b) as i128),
                }
                .ok_or_else(|| "invalid arithmetic".into())
            }
            _ => Err(format!("unsupported expression: {expr}")),
        }
    }

    // Build the same qualified paths used for the ranges, including array
    // indexes such as records[_index].length.
    fn path(&mut self, scope: &Scope, expr: &Expr, depth: usize) -> Result<String> {
        if depth > 48 {
            return Err("field reference too deep".into());
        }
        match expr {
            Expr::Name(n) if n == "_root" => Ok(String::new()),
            Expr::Name(n) if n == "_parent" => Ok(scope.parent.trim_end_matches('.').into()),
            Expr::Name(n) if n == "_" => Ok(scope.current.clone()),
            Expr::Name(n) => Ok(format!("{}{n}", scope.prefix)),
            Expr::Attr { e, name } => {
                let mut path = self.path(scope, e, depth + 1)?;
                if !path.is_empty() {
                    path.push('.');
                }
                path.push_str(name);
                Ok(path)
            }
            Expr::Index { e, idx } => {
                let path = self.path(scope, e, depth + 1)?;
                let index = self.eval(scope, idx, depth + 1)?;
                Ok(format!("{path}[{index}]"))
            }
            _ => Err("unsupported field reference".into()),
        }
    }

    fn lookup(&self, path: &str) -> Result<i128> {
        self.values
            .get(path)
            .copied()
            .ok_or_else(|| format!("unknown numeric field {path}"))
    }
}
