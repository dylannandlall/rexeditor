//! Read Kaitai Struct sequences directly from a piece-table snapshot. Only leaf
//! ranges are retained. No generated code, imports or external tools are run.
mod builtins;
mod expr;

use crate::ByteBuffer;
pub use builtins::{BUILTINS, Builtin, detect};
use kaitai_ksy::{Attr, TypeSpec, Value};
use std::{collections::HashMap, ops::Range};

type Result<T> = std::result::Result<T, String>;
pub const MAX_SCHEMA_BYTES: usize = 256 * 1024;

#[derive(Debug)]
pub struct Field {
    pub path: String,
    pub enclosing_type: Option<String>,
    pub range: Range<usize>,
    /// Ordinal of the visible byte span. Multiple packed fields may share it.
    pub span_index: usize,
    pub value: Option<i128>,
    pub enum_label: Option<String>,
}

#[derive(Debug, Default)]
pub struct Report {
    pub fields: Vec<Field>,
    pub warning: Option<String>,
}

impl Report {
    // End offsets are monotonic even for bit fields sharing a byte.
    pub fn index_at(&self, offset: usize) -> Option<usize> {
        let first = self.fields.partition_point(|f| f.range.end <= offset);
        self.fields
            .get(first)
            .filter(|f| f.range.start <= offset)
            .map(|_| first)
    }

    pub fn at(&self, offset: usize) -> &[Field] {
        let Some(first) = self.index_at(offset) else {
            return &[];
        };
        let rest = &self.fields[first..];
        &rest[..rest.partition_point(|f| f.range.start <= offset)]
    }
}

pub fn parse(buffer: &ByteBuffer, schema: &str, entry: Option<&str>) -> Result<Report> {
    if schema.len() > MAX_SCHEMA_BYTES {
        return Err("KSY exceeds 256 KiB".into());
    }
    let root = kaitai_ksy::parse(schema).map_err(|e| e.to_string())?;
    let spec = match entry {
        Some(name) => root.types.get(name).ok_or("unknown entry type")?,
        None => &root,
    };
    if spec.seq.is_empty() {
        return Err("schema has no sequence".into());
    }
    let mut reader = Reader {
        buffer,
        root: &root,
        pos: 0,
        bits_left: 0,
        fields: Vec::new(),
        values: HashMap::new(),
        remaining: 100_000,
        operations: 1_000_000,
    };
    let scope = Scope {
        spec,
        enclosing_type: None,
        parent: "",
        prefix: String::new(),
        current: String::new(),
        start: 0,
        end: buffer.len(),
        little: None,
        bit_le: false,
        index: 0,
    };
    let warning = reader.sequence(scope, 0).err();
    Ok(Report {
        fields: reader.fields,
        warning,
    })
}

struct Reader<'a> {
    buffer: &'a ByteBuffer,
    root: &'a TypeSpec,
    pos: usize,
    bits_left: u8,
    fields: Vec<Field>,
    values: HashMap<String, i128>,
    remaining: usize,
    operations: usize,
}

struct Scope<'a> {
    spec: &'a TypeSpec,
    enclosing_type: Option<&'a str>,
    parent: &'a str,
    prefix: String,
    current: String,
    start: usize,
    end: usize,
    little: Option<bool>,
    bit_le: bool,
    index: usize,
}

fn little_endian(name: &str) -> Result<bool> {
    match name {
        "le" => Ok(true),
        "be" => Ok(false),
        _ => Err("unsupported endianness".into()),
    }
}

impl Reader<'_> {
    fn spend(&mut self, amount: usize) -> Result<()> {
        self.operations = self
            .operations
            .checked_sub(amount)
            .ok_or("parse limit reached")?;
        Ok(())
    }

    fn sequence(&mut self, mut scope: Scope, depth: usize) -> Result<()> {
        if depth > 24 || scope.prefix.len() > 512 {
            return Err("type nesting limit reached".into());
        }
        if let Some(meta) = &scope.spec.meta {
            if let Some(endian) = &meta.endian {
                scope.little = Some(little_endian(
                    endian.as_str().ok_or("dynamic endian unsupported")?,
                )?);
            }
            if let Some(endian) = &meta.bit_endian {
                scope.bit_le = little_endian(endian)?;
            }
        }
        for (n, attr) in scope.spec.seq.iter().enumerate() {
            self.spend(1)?;
            let id = attr.id.clone().unwrap_or_else(|| format!("field_{n}"));
            if id.len() > 128 {
                return Err("field name too long".into());
            }
            if let Some(test) = &attr.if_
                && self.number(&scope, &test.0)? == 0
            {
                continue;
            }
            let count = match attr.repeat.as_deref() {
                None => 1,
                Some("expr") => self.size(
                    &scope,
                    attr.repeat_expr.as_ref().ok_or("missing repeat-expr")?,
                )?,
                Some("until" | "eos") => usize::MAX,
                Some(_) => return Err("unknown repeat mode".into()),
            };
            for i in 0..count {
                if attr.repeat.as_deref() == Some("eos") && self.pos == scope.end {
                    break;
                }
                if self.remaining == 0 {
                    return Err("field limit reached".into());
                }
                self.remaining -= 1;
                scope.index = i;
                scope.current = format!("{}{id}", scope.prefix);
                if attr.repeat.is_some() {
                    scope.current.push_str(&format!("[{i}]"));
                }
                let before = (self.pos, self.bits_left);
                self.item(&scope, attr, depth)
                    .map_err(|e| format!("{id}: {e}"))?;
                if attr.repeat.as_deref() == Some("until") {
                    let test = attr.repeat_until.as_ref().ok_or("missing repeat-until")?;
                    if self.number(&scope, &test.0)? != 0 {
                        break;
                    }
                }
                if count == usize::MAX && before == (self.pos, self.bits_left) {
                    return Err(format!("{id}: repeat made no progress"));
                }
            }
        }
        Ok(())
    }

    fn size(&mut self, scope: &Scope, expr: &kaitai_ksy::Expr) -> Result<usize> {
        usize::try_from(self.number(scope, &expr.0)?).map_err(|_| "invalid length".into())
    }

    fn case_value(&mut self, scope: &Scope, key: &Value) -> Result<i128> {
        self.spend(1)?;
        match key.as_i64() {
            Some(n) => Ok(n as i128),
            None => self.number(scope, key.as_str().ok_or("expected numeric case")?),
        }
    }

    fn field_type<'a>(&mut self, scope: &Scope, ty: Option<&'a Value>) -> Result<Option<&'a str>> {
        let Some(ty) = ty else { return Ok(None) };
        if let Some(name) = ty.as_str() {
            return Ok(Some(name));
        }
        let switch = ty
            .get("switch-on")
            .and_then(Value::as_str)
            .ok_or("expected switch-on")?;
        let tag = self.number(scope, switch)?;
        let cases = ty
            .get("cases")
            .and_then(Value::as_mapping)
            .ok_or("expected switch cases")?;
        let mut fallback = None;
        for (key, value) in cases {
            let name = value.as_str().ok_or("expected a type name")?;
            if key.as_str() == Some("_") {
                fallback = Some(name);
            } else if self.case_value(scope, key)? == tag {
                return Ok(Some(name));
            }
        }
        Ok(fallback)
    }

    fn item(&mut self, scope: &Scope, attr: &Attr, depth: usize) -> Result<()> {
        if attr.process.is_some() || attr.io.is_some() || attr.pos.is_some() {
            return Err("unsupported stream transformation".into());
        }
        let ty = self.field_type(scope, attr.ty.as_ref())?;
        let start = self.pos;
        let size = if attr.size_eos {
            Some(scope.end - start)
        } else {
            attr.size
                .as_ref()
                .map(|e| self.size(scope, e))
                .transpose()?
        };
        if size.is_some_and(|n| n > scope.end - start) {
            return Err("truncated field".into());
        }
        if let Some(width) = ty
            .and_then(|t| t.strip_prefix('b'))
            .and_then(|s| s.parse::<u8>().ok())
        {
            let bit_start = start - usize::from(self.bits_left != 0);
            let value = self.bits(scope, width)?;
            return self.record(scope, attr, bit_start, Some(value));
        }
        self.bits_left = 0;
        if let Some(name) = ty
            && let Some(spec) = scope
                .spec
                .types
                .get(name)
                .or_else(|| self.root.types.get(name))
        {
            if name.len() > 128 {
                return Err("type name too long".into());
            }
            let end = size.map_or(scope.end, |n| start + n);
            self.sequence(
                Scope {
                    spec,
                    enclosing_type: Some(name),
                    parent: &scope.prefix,
                    prefix: format!("{}.", scope.current),
                    current: String::new(),
                    index: 0,
                    start: if size.is_some() { start } else { scope.start },
                    end,
                    little: scope.little,
                    bit_le: scope.bit_le,
                },
                depth + 1,
            )?;
            self.bits_left = 0;
            if size.is_some() {
                self.pos = end;
            }
            return Ok(());
        }

        let mut value = None;
        if let Some(contents) = &attr.contents {
            let mut expected = Vec::new();
            for part in contents
                .as_sequence()
                .map(Vec::as_slice)
                .unwrap_or(std::slice::from_ref(contents))
            {
                if let Some(s) = part.as_str() {
                    expected.extend_from_slice(s.as_bytes());
                } else {
                    expected.push(
                        u8::try_from(part.as_u64().ok_or("invalid contents")?)
                            .map_err(|_| "invalid byte")?,
                    );
                }
            }
            self.spend(expected.len())?;
            if expected.len() > scope.end - start
                || self.buffer.read_range(start, expected.len()) != expected
            {
                return Err("signature mismatch".into());
            }
            self.pos += expected.len();
        } else if let Some(name) = ty.filter(|t| !matches!(*t, "str" | "strz")) {
            let bytes = name.as_bytes();
            let [
                kind @ (b'u' | b's' | b'f'),
                width @ (b'1' | b'2' | b'4' | b'8'),
                ..,
            ] = bytes
            else {
                return Err(format!("unsupported type {name}"));
            };
            let width = (width - b'0') as usize;
            if width > scope.end - start {
                return Err("truncated number".into());
            }
            let little = if name.len() > 2 {
                little_endian(&name[2..])?
            } else if width == 1 {
                false
            } else {
                scope.little.ok_or("missing endian")?
            };
            let mut n = 0i128;
            for i in 0..width {
                let byte = self.buffer.get(start + i).ok_or("truncated number")?;
                let shift = if little { i } else { width - i - 1 };
                n |= (byte as i128) << (8 * shift);
            }
            if *kind == b's' && n >= 1 << (width * 8 - 1) {
                n -= 1 << (width * 8);
            }
            if *kind != b'f' {
                value = Some(n);
            }
            self.pos += width;
        } else if let Some(size) = size {
            self.pos += size;
        } else if let Some(term) = attr.terminator.or((ty == Some("strz")).then_some(0)) {
            let term = u8::try_from(term).map_err(|_| "invalid terminator")?;
            while self.pos < scope.end && self.buffer.get(self.pos) != Some(term) {
                self.spend(1)?;
                self.pos += 1;
            }
            if self.pos < scope.end {
                self.pos += usize::from(attr.consume.unwrap_or(true));
            } else if attr.eos_error.unwrap_or(true) {
                return Err("missing terminator".into());
            }
        } else if attr.ty.is_none() || ty.is_some() {
            return Err("expected type or size".into());
        }
        self.record(scope, attr, start, value)
    }

    fn bits(&mut self, scope: &Scope, width: u8) -> Result<i128> {
        if !(1..=64).contains(&width) {
            return Err("unsupported bit width".into());
        }
        let mut n = 0i128;
        for i in 0..width {
            if self.bits_left == 0 {
                if self.pos == scope.end {
                    return Err("truncated bits".into());
                }
                self.pos += 1;
                self.bits_left = 8;
            }
            let byte = self.buffer.get(self.pos - 1).ok_or("truncated bits")?;
            if scope.bit_le {
                n |= (((byte >> (8 - self.bits_left)) & 1) as i128) << i;
            } else {
                n = (n << 1) | ((byte >> (self.bits_left - 1)) & 1) as i128;
            }
            self.bits_left -= 1;
        }
        Ok(n)
    }

    fn record(
        &mut self,
        scope: &Scope,
        attr: &Attr,
        start: usize,
        value: Option<i128>,
    ) -> Result<()> {
        let mut enum_label = None;
        if let Some(n) = value {
            // An invalid discriminator can desynchronize every following record.
            if let Some(cases) = attr.valid.as_ref().and_then(|v| v.get("any-of")) {
                let mut matched = false;
                for key in cases.as_sequence().ok_or("expected any-of list")? {
                    if n == self.case_value(scope, key)? {
                        matched = true;
                        break;
                    }
                }
                if !matched {
                    return Err(format!("unexpected value {n} at 0x{start:X}"));
                }
            }
            if let Some(name) = &attr.enum_
                && let Some(items) = scope
                    .spec
                    .enums
                    .get(name)
                    .or_else(|| self.root.enums.get(name))
                && let Ok(key) = i64::try_from(n)
                && let Some(item) = items.get(&Value::from(key))
            {
                enum_label = item
                    .as_str()
                    .or_else(|| item.get("id")?.as_str())
                    .map(|label| label.chars().take(128).collect());
            }
            self.values.insert(scope.current.clone(), n);
        }
        if self.pos > start {
            // Only advance the span when a field reaches a new byte. The
            // individual bit fields remain available to the hover tooltip.
            let span_index = self.fields.last().map_or(0, |previous| {
                previous.span_index + usize::from(self.pos > previous.range.end)
            });
            self.fields.push(Field {
                span_index,
                path: scope.current.clone(),
                enclosing_type: scope.enclosing_type.map(str::to_owned),
                range: start..self.pos,
                value,
                enum_label,
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
