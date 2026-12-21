//! Delimited (CSV/TSV) parsing and table normalization.
//!
//! The parser follows the same lenient RFC 4180 rules as the UI's
//! `delimited-table.ts`: quoted fields may contain delimiters, line breaks and
//! `""` escaped quotes; blank lines are skipped; ragged rows are kept and
//! padded. Both in-memory text and streaming `BufRead` inputs are supported.

use std::borrow::Cow;
use std::collections::VecDeque;
use std::io::{BufRead, ErrorKind};

use chrono::{DateTime, NaiveDate, NaiveDateTime};
use serde::Serialize;
use serde_json::{Map, Number, Value};

const DELIMITER_CANDIDATES: [char; 4] = [',', ';', '\t', '|'];
const DETECT_SAMPLE_CHARS: usize = 64 * 1024;
const DETECT_SAMPLE_RECORDS: usize = 20;

/// Inferred type of a delimited column.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ColumnType {
    Number,
    Boolean,
    Date,
    Text,
    Empty,
}

/// A parsed delimited table with typed column metadata and source line numbers.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedTable {
    pub columns: Vec<String>,
    pub column_types: Vec<ColumnType>,
    pub rows: Vec<Map<String, Value>>,
    /// 1-based physical line each data row starts on.
    pub row_lines: Vec<usize>,
}

/// Choose the delimiter whose sample records most consistently have the same
/// width. Ties keep the earlier candidate, so `,` wins ambiguous files.
pub fn detect_delimiter(text: &str) -> char {
    let mut end = text.len().min(DETECT_SAMPLE_CHARS);
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    let sample = &text[..end];
    let complete = end == text.len();

    let mut best = ',';
    let mut best_score = 0usize;
    for candidate in DELIMITER_CANDIDATES {
        let records = parse_records(sample, candidate, Some(DETECT_SAMPLE_RECORDS), complete)
            .unwrap_or_default();
        let Some(first) = records.first() else {
            continue;
        };
        let width = first.0.len();
        if width < 2 {
            continue;
        }
        let consistent = records
            .iter()
            .filter(|(fields, _)| fields.len() == width)
            .count();
        let score = consistent * 1000 + width.min(999);
        if score > best_score {
            best = candidate;
            best_score = score;
        }
    }
    best
}

/// Parse delimited text into a table. With `header` the first non-blank record
/// names the columns; otherwise columns are `column_1`, `column_2`, ...
pub fn parse_delimited(text: &str, delimiter: char, header: bool) -> Result<ParsedTable, String> {
    if !delimiter.is_ascii() || delimiter == '\n' || delimiter == '\r' || delimiter == '"' {
        return Err(format!("Invalid delimiter: {delimiter:?}"));
    }

    let records = parse_records(text, delimiter, None, true)?;
    build_table(records, header)
}

/// Parse delimited text from a streaming reader without buffering the whole
/// input as a single string. Produces the same table as [`parse_delimited`].
pub fn parse_delimited_reader<R: BufRead>(
    reader: R,
    delimiter: char,
    header: bool,
) -> Result<ParsedTable, String> {
    if !delimiter.is_ascii() || delimiter == '\n' || delimiter == '\r' || delimiter == '"' {
        return Err(format!("Invalid delimiter: {delimiter:?}"));
    }

    let records = parse_records_reader(reader, delimiter)?;
    build_table(records, header)
}

fn build_table(records: Vec<(Vec<String>, usize)>, header: bool) -> Result<ParsedTable, String> {
    if records.is_empty() {
        return Ok(ParsedTable {
            columns: Vec::new(),
            column_types: Vec::new(),
            rows: Vec::new(),
            row_lines: Vec::new(),
        });
    }

    let (mut columns, data_start) = if header {
        (records[0].0.clone(), 1)
    } else {
        let width = records
            .iter()
            .map(|(fields, _)| fields.len())
            .max()
            .unwrap_or(0);
        (
            (1..=width).map(|index| format!("column_{index}")).collect(),
            0,
        )
    };

    let width = records
        .iter()
        .skip(data_start)
        .map(|(fields, _)| fields.len())
        .max()
        .unwrap_or(0)
        .max(columns.len());
    for index in columns.len()..width {
        columns.push(format!("column_{}", index + 1));
    }

    let mut matrix: Vec<Vec<String>> = Vec::new();
    let mut row_lines: Vec<usize> = Vec::new();
    for (fields, line) in records.iter().skip(data_start) {
        let mut row = fields.clone();
        row.resize(columns.len(), String::new());
        matrix.push(row);
        row_lines.push(*line);
    }

    let column_types: Vec<ColumnType> = (0..columns.len())
        .map(|column| infer_column_type(matrix.iter().map(|row| row[column].as_str())))
        .collect();

    let rows = matrix
        .iter()
        .map(|row| {
            let mut map = Map::new();
            for (index, name) in columns.iter().enumerate() {
                let value = convert_value(&row[index], column_types[index]);
                map.insert(name.clone(), value);
            }
            map
        })
        .collect();

    Ok(ParsedTable {
        columns,
        column_types,
        rows,
        row_lines,
    })
}

fn parse_records(
    text: &str,
    delimiter: char,
    max_records: Option<usize>,
    complete: bool,
) -> Result<Vec<(Vec<String>, usize)>, String> {
    let normalized: Cow<'_, str> = if text.contains("\r\n") {
        Cow::Owned(text.replace("\r\n", "\n"))
    } else {
        Cow::Borrowed(text)
    };
    let body = normalized
        .strip_prefix('\u{feff}')
        .unwrap_or(normalized.as_ref());
    let bytes = body.as_bytes();
    let delimiter_byte = delimiter as u8;
    let length = bytes.len();

    let mut records: Vec<(Vec<String>, usize)> = Vec::new();
    let mut index = 0usize;
    let mut line = 1usize;
    let mut record_line = 1usize;
    let mut record: Vec<String> = Vec::new();
    let mut record_was_quoted = false;

    let end_record = |records: &mut Vec<(Vec<String>, usize)>,
                      record: &mut Vec<String>,
                      record_was_quoted: &mut bool,
                      record_line: usize| {
        if !(record.len() == 1 && record[0].is_empty() && !*record_was_quoted) {
            records.push((std::mem::take(record), record_line));
        } else {
            record.clear();
        }
        *record_was_quoted = false;
    };

    while index < length && max_records.map_or(true, |max| records.len() < max) {
        let mut value = String::new();

        if bytes[index] == b'"' {
            record_was_quoted = true;
            index += 1;
            let mut quoted_open = true;
            let mut segment = index;
            while index < length {
                if bytes[index] == b'"' {
                    if index + 1 < length && bytes[index + 1] == b'"' {
                        value.push_str(&body[segment..=index]);
                        index += 2;
                        segment = index;
                        continue;
                    }
                    value.push_str(&body[segment..index]);
                    index += 1;
                    quoted_open = false;
                    break;
                }
                index += 1;
            }
            if quoted_open {
                value.push_str(&body[segment..]);
                index = length;
            }
            line += value.matches('\n').count();
        }

        // The unquoted field, or text after a closing quote, runs to the next
        // delimiter or line break.
        let start = index;
        while index < length && bytes[index] != delimiter_byte && bytes[index] != b'\n' {
            index += 1;
        }
        let stop = if index < length {
            Some(bytes[index])
        } else {
            None
        };
        let mut field_end = index;
        if stop != Some(delimiter_byte) && field_end > start && bytes[field_end - 1] == b'\r' {
            field_end -= 1;
        }
        value.push_str(&body[start..field_end]);
        record.push(value);

        if stop == Some(delimiter_byte) {
            index += 1;
            if index == length {
                // "a,b," at the very end opens one final empty field.
                record.push(String::new());
                if complete {
                    end_record(
                        &mut records,
                        &mut record,
                        &mut record_was_quoted,
                        record_line,
                    );
                }
            }
        } else if stop == Some(b'\n') {
            index += 1;
            line += 1;
            end_record(
                &mut records,
                &mut record,
                &mut record_was_quoted,
                record_line,
            );
            record_line = line;
        } else if complete {
            end_record(
                &mut records,
                &mut record,
                &mut record_was_quoted,
                record_line,
            );
        }
    }

    Ok(records)
}

/// Byte stream wrapper that strips a leading UTF-8 BOM and normalizes CRLF to
/// LF on the fly, matching the normalization done by `parse_records`.
struct NormalizedStream<R: BufRead> {
    reader: R,
    raw: VecDeque<u8>,
    normalized: VecDeque<u8>,
    bom_checked: bool,
    eof_raw: bool,
}

impl<R: BufRead> NormalizedStream<R> {
    fn new(reader: R) -> Self {
        Self {
            reader,
            raw: VecDeque::new(),
            normalized: VecDeque::new(),
            bom_checked: false,
            eof_raw: false,
        }
    }

    fn pull_raw(&mut self) -> Result<bool, String> {
        if self.eof_raw {
            return Ok(false);
        }
        let mut byte = [0u8; 1];
        loop {
            match self.reader.read(&mut byte) {
                Ok(0) => {
                    self.eof_raw = true;
                    return Ok(false);
                }
                Ok(_) => {
                    self.raw.push_back(byte[0]);
                    return Ok(true);
                }
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(error) => return Err(error.to_string()),
            }
        }
    }

    fn raw_next(&mut self) -> Result<Option<u8>, String> {
        if self.raw.is_empty() && !self.pull_raw()? {
            return Ok(None);
        }
        Ok(self.raw.pop_front())
    }

    fn raw_peek(&mut self) -> Result<Option<u8>, String> {
        if self.raw.is_empty() && !self.pull_raw()? {
            return Ok(None);
        }
        Ok(self.raw.front().copied())
    }

    fn ensure_bom(&mut self) -> Result<(), String> {
        if self.bom_checked {
            return Ok(());
        }
        self.bom_checked = true;
        while self.raw.len() < 3 && self.pull_raw()? {}
        if self.raw.len() >= 3 && self.raw[0] == 0xEF && self.raw[1] == 0xBB && self.raw[2] == 0xBF
        {
            self.raw.pop_front();
            self.raw.pop_front();
            self.raw.pop_front();
        }
        Ok(())
    }

    fn next_normalized(&mut self) -> Result<Option<u8>, String> {
        self.ensure_bom()?;
        if let Some(byte) = self.normalized.pop_front() {
            return Ok(Some(byte));
        }
        let Some(byte) = self.raw_next()? else {
            return Ok(None);
        };
        if byte == b'\r' && self.raw_peek()? == Some(b'\n') {
            self.raw_next()?;
            return Ok(Some(b'\n'));
        }
        Ok(Some(byte))
    }

    fn peek_normalized(&mut self) -> Result<Option<u8>, String> {
        if let Some(byte) = self.normalized.front() {
            return Ok(Some(*byte));
        }
        let Some(byte) = self.next_normalized()? else {
            return Ok(None);
        };
        self.normalized.push_back(byte);
        Ok(Some(byte))
    }
}

/// Streaming record iterator over a delimited reader. Each call yields one
/// non-blank record and the physical line it starts on, without buffering the
/// rest of the file.
pub struct RecordReader<R: BufRead> {
    stream: NormalizedStream<R>,
    delimiter: u8,
    line: usize,
}

impl<R: BufRead> RecordReader<R> {
    pub fn new(reader: R, delimiter: char) -> Result<Self, String> {
        if !delimiter.is_ascii() || delimiter == '\n' || delimiter == '\r' || delimiter == '"' {
            return Err(format!("Invalid delimiter: {delimiter:?}"));
        }
        Ok(Self {
            stream: NormalizedStream::new(reader),
            delimiter: delimiter as u8,
            line: 1,
        })
    }

    pub fn next_record(&mut self) -> Result<Option<(Vec<String>, usize)>, String> {
        loop {
            if self.stream.peek_normalized()?.is_none() {
                return Ok(None);
            }
            let record_line = self.line;
            let mut record: Vec<String> = Vec::new();
            let mut record_was_quoted = false;

            loop {
                let first = self.stream.peek_normalized()?;
                let mut field_bytes: Vec<u8> = Vec::new();
                if first == Some(b'"') {
                    record_was_quoted = true;
                    self.stream.next_normalized()?;
                    loop {
                        match self.stream.next_normalized()? {
                            None => break,
                            Some(b'"') => {
                                if self.stream.peek_normalized()? == Some(b'"') {
                                    self.stream.next_normalized()?;
                                    field_bytes.push(b'"');
                                } else {
                                    break;
                                }
                            }
                            Some(byte) => {
                                if byte == b'\n' {
                                    self.line += 1;
                                }
                                field_bytes.push(byte);
                            }
                        }
                    }
                }

                let mut tail_len = 0usize;
                let stop = loop {
                    match self.stream.next_normalized()? {
                        None => break None,
                        Some(byte) if byte == self.delimiter => {
                            break Some(self.delimiter);
                        }
                        Some(b'\n') => break Some(b'\n'),
                        Some(byte) => {
                            field_bytes.push(byte);
                            tail_len += 1;
                        }
                    }
                };
                if stop != Some(self.delimiter)
                    && tail_len > 0
                    && field_bytes.last() == Some(&b'\r')
                {
                    field_bytes.pop();
                }
                let field = String::from_utf8(field_bytes)
                    .map_err(|error| format!("Invalid UTF-8 in delimited input: {error}"))?;
                record.push(field);

                match stop {
                    Some(byte) if byte == self.delimiter => {
                        if self.stream.peek_normalized()?.is_none() {
                            record.push(String::new());
                            break;
                        }
                    }
                    Some(_) => {
                        self.line += 1;
                        break;
                    }
                    None => break,
                }
            }

            if record.len() == 1 && record[0].is_empty() && !record_was_quoted {
                continue;
            }
            return Ok(Some((record, record_line)));
        }
    }
}

fn parse_records_reader<R: BufRead>(
    reader: R,
    delimiter: char,
) -> Result<Vec<(Vec<String>, usize)>, String> {
    let mut reader = RecordReader::new(reader, delimiter)?;
    let mut records = Vec::new();
    while let Some(record) = reader.next_record()? {
        records.push(record);
    }
    Ok(records)
}

pub(crate) fn infer_column_type<'a>(values: impl Iterator<Item = &'a str>) -> ColumnType {
    let mut inferred: Option<ColumnType> = None;
    for value in values {
        let Some(kind) = infer_value_kind(value) else {
            continue;
        };
        match inferred {
            None => inferred = Some(kind),
            Some(previous) if previous == kind => {}
            Some(_) => return ColumnType::Text,
        }
    }
    inferred.unwrap_or(ColumnType::Empty)
}

pub(crate) fn infer_value_kind(value: &str) -> Option<ColumnType> {
    if value.is_empty() {
        return None;
    }
    let trimmed = value.trim();
    if parse_number(trimmed).is_some() {
        Some(ColumnType::Number)
    } else if is_boolean(trimmed) {
        Some(ColumnType::Boolean)
    } else if is_date(trimmed) {
        Some(ColumnType::Date)
    } else {
        Some(ColumnType::Text)
    }
}

pub(crate) fn convert_value(value: &str, column_type: ColumnType) -> Value {
    if value.is_empty() {
        return Value::Null;
    }
    match column_type {
        ColumnType::Number => parse_number(value.trim())
            .map(Value::Number)
            .unwrap_or_else(|| Value::String(value.to_string())),
        ColumnType::Boolean => {
            let trimmed = value.trim();
            if is_boolean(trimmed) {
                Value::Bool(trimmed.eq_ignore_ascii_case("true"))
            } else {
                Value::String(value.to_string())
            }
        }
        ColumnType::Date | ColumnType::Text => Value::String(value.to_string()),
        ColumnType::Empty => Value::Null,
    }
}

pub(crate) fn parse_number(value: &str) -> Option<Number> {
    if value.is_empty() {
        return None;
    }
    if let Ok(number) = value.parse::<i64>() {
        return Some(Number::from(number));
    }
    if let Ok(number) = value.parse::<u64>() {
        return Some(Number::from(number));
    }
    let number = value.parse::<f64>().ok()?;
    if number.is_finite() {
        Number::from_f64(number)
    } else {
        None
    }
}

pub(crate) fn is_boolean(value: &str) -> bool {
    value.eq_ignore_ascii_case("true") || value.eq_ignore_ascii_case("false")
}

fn is_date(value: &str) -> bool {
    if value.len() < 8 {
        return false;
    }
    NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok()
        || NaiveDate::parse_from_str(value, "%Y/%m/%d").is_ok()
        || DateTime::parse_from_rfc3339(value).is_ok()
        || NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S").is_ok()
        || NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S").is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::BufReader;

    #[test]
    fn detects_delimiter_by_consistency_and_defaults_to_comma() {
        let semicolon = "id;name;total\n1;A;10,5\n2;B;20,5\n";
        assert_eq!(detect_delimiter(semicolon), ';');

        let pipe = "id|name|note\n1|A|x\n2|B|y\n";
        assert_eq!(detect_delimiter(pipe), '|');

        // No candidate splits into more than one column: comma wins the tie.
        assert_eq!(detect_delimiter("single\ncolumn\n"), ',');
        assert_eq!(detect_delimiter(""), ',');
    }

    #[test]
    fn parses_quoted_fields_escaped_quotes_and_embedded_newlines() {
        let text =
            "name,note\n\"Alice \"\"A\"\"\",\"line one\nline two\"\n\nBob,\"\"\"quoted\"\"\"\n";
        let table = parse_delimited(text, ',', true).unwrap();
        assert_eq!(table.columns, ["name", "note"]);
        assert_eq!(table.rows.len(), 2);
        assert_eq!(table.rows[0]["name"], json!("Alice \"A\""));
        assert_eq!(table.rows[0]["note"], json!("line one\nline two"));
        assert_eq!(table.rows[1]["name"], json!("Bob"));
        assert_eq!(table.rows[1]["note"], json!("\"quoted\""));
        // The blank line is skipped and the embedded newline still advances
        // the physical line counter for the next row.
        assert_eq!(table.row_lines, [2, 5]);
    }

    #[test]
    fn strips_bom_handles_crlf_and_pads_ragged_rows() {
        let text = "\u{feff}id,name\r\n1,Alice\r\n2\r\n3,Bob,extra\r\n";
        let table = parse_delimited(text, ',', true).unwrap();
        assert_eq!(table.columns, ["id", "name", "column_3"]);
        assert_eq!(table.rows.len(), 3);
        assert_eq!(table.rows[0]["id"], json!(1));
        assert_eq!(table.rows[0]["name"], json!("Alice"));
        assert_eq!(table.rows[0]["column_3"], Value::Null);
        assert_eq!(table.rows[1]["name"], Value::Null);
        assert_eq!(table.rows[2]["column_3"], json!("extra"));
        assert_eq!(table.row_lines, [2, 3, 4]);
    }

    #[test]
    fn generates_columns_without_header_and_infers_column_types() {
        let text = "42,true,2024-01-15,hello,\n7,false,2024-02-20,world,\n";
        let table = parse_delimited(text, ',', false).unwrap();
        assert_eq!(
            table.columns,
            ["column_1", "column_2", "column_3", "column_4", "column_5"]
        );
        assert_eq!(
            table.column_types,
            [
                ColumnType::Number,
                ColumnType::Boolean,
                ColumnType::Date,
                ColumnType::Text,
                ColumnType::Empty,
            ]
        );
        assert_eq!(table.rows[0]["column_1"], json!(42));
        assert_eq!(table.rows[0]["column_2"], json!(true));
        assert_eq!(table.rows[0]["column_3"], json!("2024-01-15"));
        assert_eq!(table.rows[0]["column_4"], json!("hello"));
        assert_eq!(table.rows[0]["column_5"], Value::Null);
        assert_eq!(table.row_lines, [1, 2]);
    }

    fn assert_tables_equal(actual: &ParsedTable, expected: &ParsedTable) {
        assert_eq!(actual.columns, expected.columns);
        assert_eq!(actual.column_types, expected.column_types);
        assert_eq!(actual.rows, expected.rows);
        assert_eq!(actual.row_lines, expected.row_lines);
    }

    #[test]
    fn streaming_reader_matches_in_memory_parser_on_edge_cases() {
        let cases = [
            (",", true, ""),
            (",", true, "\u{feff}"),
            (",", true, "\r\n\r\n"),
            (
                ",",
                true,
                "\u{feff}id,name\r\n1,Alice\r\n2\r\n3,Bob,extra\r\n",
            ),
            (
                ",",
                false,
                "42,true,2024-01-15,hello,\n7,false,2024-02-20,world,\n",
            ),
            (
                ",",
                true,
                "name,note\n\"Alice \"\"A\"\"\",\"line one\r\nline two\"\n\nBob,\"\"\"quoted\"\"\"\n",
            ),
            (",", true, "a,b,"),
            (",", true, "a,b,\n"),
            ("\t", true, "a\tb\r\n1\t2\r\n"),
            (";", true, "a;b\r\n1;\"x;y\"\r\n"),
            (",", true, "a,b\r\n1,\"x\ry\"\r\n"),
            (",", true, "a,b\r1,2\r"),
            (",", false, "a,\nb,\n"),
            (",", true, "名前,メモ\n太郎,\"一行目\n二行目\"\n"),
            (",", true, "a,b\n\"unclosed,quote\n"),
            (",", true, "\"\",x\n,y\n"),
            (",", true, "a,b\r\r\n1,2\r\r"),
        ];

        for (delimiter, header, text) in cases {
            let delimiter = delimiter.chars().next().unwrap();
            let expected = parse_delimited(text, delimiter, header).unwrap();
            let actual =
                parse_delimited_reader(BufReader::new(text.as_bytes()), delimiter, header).unwrap();
            assert_tables_equal(&actual, &expected);
        }
    }

    #[test]
    fn streaming_reader_matches_in_memory_parser_on_large_file() {
        let mut text = String::from("id,name,score,active,created,note\r\n");
        for index in 0..2000 {
            text.push_str(&format!(
                "{index},User {index},{}.5,{},\"2024-01-{:02}\",\"row {index}\nsecond line\"\r\n",
                index * 3 % 100,
                index % 2 == 0,
                index % 28 + 1
            ));
        }

        let expected = parse_delimited(&text, ',', true).unwrap();
        let actual = parse_delimited_reader(BufReader::new(text.as_bytes()), ',', true).unwrap();
        assert_eq!(actual.rows.len(), 2000);
        assert_eq!(actual.row_lines.len(), 2000);
        assert_tables_equal(&actual, &expected);
    }

    #[test]
    fn streaming_reader_rejects_invalid_delimiters_and_utf8() {
        let error =
            parse_delimited_reader(BufReader::new("a,b\n".as_bytes()), '"', true).unwrap_err();
        assert!(error.contains("Invalid delimiter"));

        let invalid = [b'a', b',', 0xFF, b'\n'];
        let error = parse_delimited_reader(BufReader::new(&invalid[..]), ',', true).unwrap_err();
        assert!(error.contains("Invalid UTF-8"));
    }
}
