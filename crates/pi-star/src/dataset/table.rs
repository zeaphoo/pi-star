//! Streaming table queries for CSV/TSV and JSON Lines datasets.
//!
//! Every path here reads the file through a bounded reader and a fixed scan
//! budget; neither the file nor the whole result set is accumulated in memory.

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::DatasetFormat;
use super::csv::{self, ColumnType, RecordReader};

pub const MAX_ROWS: usize = 500;
pub const DEFAULT_ROWS: usize = 100;
pub const MAX_CELL_BYTES: usize = 64 * 1024;
pub const MAX_RESPONSE_BYTES: usize = 1024 * 1024;
pub const MAX_SCAN_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_SCAN_ROWS: usize = 200_000;
pub const MAX_COLUMNS: usize = 512;
pub const MAX_OFFSET: usize = 200_000;
pub const SCAN_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetColumn {
    pub name: String,
    #[serde(rename = "type")]
    pub column_type: ColumnType,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowError {
    pub line: usize,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct QueryFilter {
    pub column: String,
    pub op: String,
    #[serde(default)]
    pub value: Option<String>,
}

#[derive(Debug, Clone)]
pub struct QueryParams {
    pub limit: usize,
    pub offset: usize,
    pub sort: Option<String>,
    pub desc: bool,
    pub q: Option<String>,
    pub filters: Vec<QueryFilter>,
    pub header: bool,
}

impl Default for QueryParams {
    fn default() -> Self {
        Self {
            limit: DEFAULT_ROWS,
            offset: 0,
            sort: None,
            desc: false,
            q: None,
            filters: Vec::new(),
            header: true,
        }
    }
}

impl QueryParams {
    pub fn normalized(mut self) -> Self {
        self.limit = self.limit.clamp(1, MAX_ROWS);
        self.sort = self.sort.filter(|value| !value.trim().is_empty());
        self.q = self.q.filter(|value| !value.trim().is_empty());
        self
    }
}

/// Materialized rows for one table source (a delimited file, JSONL file or a
/// JSON document node). The registry keeps this bounded cache so windowed reads
/// and repeated filters/sorts do not rescan the file for every request.
#[derive(Debug, Clone, Default)]
pub struct TableDataset {
    pub columns: Vec<String>,
    pub column_types: Vec<Option<ColumnType>>,
    pub rows: Vec<Map<String, Value>>,
    pub row_lines: Vec<usize>,
    pub errors: Vec<RowError>,
    pub truncated: bool,
}

pub(crate) fn infer_column_types(
    columns: &[String],
    rows: &[Map<String, Value>],
) -> Vec<Option<ColumnType>> {
    let mut types = vec![None; columns.len()];
    for row in rows {
        update_json_types(&mut types, columns, row);
    }
    types
}

/// Rough memory footprint used for the registry's bounded cache budget.
pub fn estimate_dataset_bytes(dataset: &TableDataset) -> usize {
    let mut bytes = dataset
        .columns
        .iter()
        .map(|column| column.len() + 16)
        .sum::<usize>();
    for row in &dataset.rows {
        bytes += 32 + row.len() * 16;
        for value in row.values() {
            bytes += match value {
                Value::String(text) => text.len(),
                Value::Array(items) => 16 + items.len() * 24,
                Value::Object(map) => 16 + map.len() * 32,
                _ => 8,
            };
        }
    }
    bytes
        + dataset
            .errors
            .iter()
            .map(|error| error.message.len() + 16)
            .sum::<usize>()
}

/// Query a bounded window of an already-loaded table dataset.
pub fn query_dataset(
    dataset: &TableDataset,
    params: QueryParams,
    started: Instant,
) -> Result<TableResult, String> {
    let params = params.normalized();
    validate_filters(&params)?;
    let columns = if dataset.columns.len() > MAX_COLUMNS {
        dataset.columns[..MAX_COLUMNS].to_vec()
    } else {
        dataset.columns.clone()
    };
    let mut types = dataset.column_types.clone();
    types.resize(columns.len(), None);
    let truncated = dataset.truncated || dataset.columns.len() > MAX_COLUMNS;
    check_filter_columns(&columns, &params)?;
    let total_rows = dataset.rows.len();

    // Unfiltered, unsorted scrolling is the common continuous-grid path: slice
    // the requested window directly without scanning or cloning the dataset.
    if params.q.is_none() && params.filters.is_empty() && params.sort.is_none() {
        let start = params.offset.min(total_rows);
        let end = (start + params.limit).min(total_rows);
        return Ok(build_window_result(
            dataset,
            columns,
            types,
            (start..end).collect(),
            total_rows as u64,
            params.offset,
            truncated,
            started,
        ));
    }

    let mut matched: Vec<usize> = Vec::new();
    for (index, row) in dataset.rows.iter().enumerate() {
        if let Some(search) = params.q.as_deref() {
            if !json_search_matches(row, search) {
                continue;
            }
        }
        if params
            .filters
            .iter()
            .any(|filter| !json_filter_matches(row, filter))
        {
            continue;
        }
        matched.push(index);
    }
    if let Some(sort) = &params.sort {
        let desc = params.desc;
        matched.sort_by(|&left, &right| {
            let ord = compare_text(
                value_text(dataset.rows[left].get(sort))
                    .as_deref()
                    .unwrap_or(""),
                value_text(dataset.rows[right].get(sort))
                    .as_deref()
                    .unwrap_or(""),
            );
            if desc { ord.reverse() } else { ord }
        });
    }
    let total = matched.len();
    let start = params.offset.min(total);
    let end = (start + params.limit).min(total);
    let page = matched[start..end].to_vec();
    Ok(build_window_result(
        dataset,
        columns,
        types,
        page,
        total as u64,
        params.offset,
        truncated,
        started,
    ))
}

fn build_window_result(
    dataset: &TableDataset,
    columns: Vec<String>,
    types: Vec<Option<ColumnType>>,
    selected: Vec<usize>,
    total: u64,
    offset: usize,
    truncated: bool,
    started: Instant,
) -> TableResult {
    let mut rows = Vec::new();
    let mut row_lines_out = Vec::new();
    let mut response_bytes = 0usize;
    let mut response_truncated = false;
    for index in selected {
        let Some(source) = dataset.rows.get(index) else {
            continue;
        };
        let mut row = source.clone();
        for value in row.values_mut() {
            if let Value::String(text) = value {
                if text.len() > MAX_CELL_BYTES {
                    let (cut, _) = truncate_text(text, MAX_CELL_BYTES);
                    *text = cut;
                    response_truncated = true;
                }
            }
        }
        let size = serde_json::to_string(&row)
            .map(|text| text.len())
            .unwrap_or(0);
        if !rows.is_empty() && response_bytes + size > MAX_RESPONSE_BYTES {
            response_truncated = true;
            break;
        }
        if size > MAX_RESPONSE_BYTES {
            response_truncated = true;
            if rows.is_empty() {
                // Keep progress possible for an oversized single row: emit an
                // empty placeholder rather than returning a zero-row window that
                // makes the virtual grid request the same offset forever.
                rows.push(Map::new());
                row_lines_out.push(dataset.row_lines.get(index).copied().unwrap_or(index + 1));
            }
            break;
        }
        response_bytes += size;
        rows.push(row);
        row_lines_out.push(dataset.row_lines.get(index).copied().unwrap_or(index + 1));
    }
    let has_more = offset + rows.len() < total as usize || response_truncated;
    TableResult {
        columns: dataset_columns(&columns, &types),
        rows,
        row_lines: row_lines_out,
        total: Some(total),
        truncated: truncated || response_truncated,
        has_more,
        errors: dataset.errors.clone(),
        ms: started.elapsed().as_millis() as u64,
    }
}

pub(crate) fn truncate_row_map(row: &mut Map<String, Value>, truncated: &mut bool) {
    for value in row.values_mut() {
        if let Value::String(text) = value {
            if text.len() > MAX_CELL_BYTES {
                let (cut, _) = truncate_text(text, MAX_CELL_BYTES);
                *text = cut;
                *truncated = true;
            }
        }
    }
}

/// Load a bounded delimited CSV/TSV file into a reusable dataset.
pub fn load_delimited_dataset(
    path: &Path,
    format: DatasetFormat,
    header: bool,
) -> Result<TableDataset, String> {
    let started = Instant::now();
    let delimiter = if format == DatasetFormat::Tsv {
        '\t'
    } else {
        let mut file = File::open(path).map_err(|error| error.to_string())?;
        let mut sample = Vec::new();
        file.by_ref()
            .take(64 * 1024)
            .read_to_end(&mut sample)
            .map_err(|error| error.to_string())?;
        let sample = String::from_utf8_lossy(&sample);
        csv::detect_delimiter(&sample)
    };
    let file = File::open(path).map_err(|error| error.to_string())?;
    let total_size = file.metadata().map_err(|error| error.to_string())?.len();
    let limited = file.take(MAX_SCAN_BYTES);
    let reader = BufReader::new(limited);
    let mut records = RecordReader::new(reader, delimiter)?;
    let mut columns: Vec<String> = Vec::new();
    let mut types: Vec<Option<ColumnType>> = Vec::new();
    let mut raw_rows: Vec<RawRow> = Vec::new();
    let mut truncated = false;
    let mut scanned_bytes = 0u64;
    let mut scanned_rows = 0usize;
    let mut columns_initialized = false;

    loop {
        if started.elapsed() > SCAN_TIMEOUT
            || scanned_rows >= MAX_SCAN_ROWS
            || scanned_bytes >= MAX_SCAN_BYTES
            || (total_size > MAX_SCAN_BYTES && scanned_bytes >= MAX_SCAN_BYTES)
        {
            truncated = true;
            break;
        }
        let record = match records.next_record()? {
            Some(record) => record,
            None => break,
        };
        let (mut fields, line) = record;
        scanned_bytes +=
            fields.iter().map(|field| field.len() as u64).sum::<u64>() + fields.len() as u64;
        if header && !columns_initialized {
            columns = dedupe_columns(&fields);
            if columns.len() > MAX_COLUMNS {
                columns.truncate(MAX_COLUMNS);
                truncated = true;
            }
            columns_initialized = true;
            continue;
        }
        if !columns_initialized {
            if ensure_generated_columns(&mut columns, fields.len()) {
                truncated = true;
            }
            columns_initialized = true;
        } else if fields.len() > columns.len() {
            if ensure_generated_columns(&mut columns, fields.len()) {
                truncated = true;
            }
        }
        if header && fields.len() > columns.len() {
            truncated = true;
        }
        if fields.len() > MAX_COLUMNS {
            fields.truncate(MAX_COLUMNS);
            truncated = true;
        }
        scanned_rows += 1;
        update_types(&mut types, &fields);
        raw_rows.push(RawRow {
            cells: fields,
            line,
        });
    }
    let mut rows = Vec::with_capacity(raw_rows.len());
    let mut row_lines = Vec::with_capacity(raw_rows.len());
    for raw in raw_rows {
        let mut row = Map::new();
        for (index, name) in columns.iter().enumerate() {
            let text = raw.cells.get(index).map(String::as_str).unwrap_or("");
            let kind = types
                .get(index)
                .and_then(|value| *value)
                .unwrap_or(ColumnType::Empty);
            row.insert(name.clone(), csv::convert_value(text, kind));
        }
        truncate_row_map(&mut row, &mut truncated);
        rows.push(row);
        row_lines.push(raw.line);
    }
    let column_types = (0..columns.len())
        .map(|index| types.get(index).and_then(|kind| *kind))
        .collect();
    Ok(TableDataset {
        columns,
        column_types,
        rows,
        row_lines,
        errors: Vec::new(),
        truncated,
    })
}

/// Load a bounded JSON Lines/NDJSON file into a reusable dataset.
pub fn load_json_lines_dataset(path: &Path) -> Result<TableDataset, String> {
    let started = Instant::now();
    let file = File::open(path).map_err(|error| error.to_string())?;
    let total_size = file.metadata().map_err(|error| error.to_string())?.len();
    let limited = file.take(MAX_SCAN_BYTES);
    let mut reader = BufReader::new(limited);
    let mut columns: Vec<String> = Vec::new();
    let mut columns_set: HashMap<String, usize> = HashMap::new();
    let mut types: Vec<Option<ColumnType>> = Vec::new();
    let mut rows: Vec<Map<String, Value>> = Vec::new();
    let mut row_lines: Vec<usize> = Vec::new();
    let mut errors: Vec<RowError> = Vec::new();
    let mut truncated = false;
    let mut scanned_rows = 0usize;
    let mut scanned_bytes = 0u64;
    let mut line_no = 0usize;
    let mut line = String::new();
    loop {
        if started.elapsed() > SCAN_TIMEOUT
            || scanned_rows >= MAX_SCAN_ROWS
            || scanned_bytes >= MAX_SCAN_BYTES
            || (total_size > MAX_SCAN_BYTES && scanned_bytes >= MAX_SCAN_BYTES)
        {
            truncated = true;
            break;
        }
        line.clear();
        let read = reader
            .read_line(&mut line)
            .map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        line_no += 1;
        scanned_bytes += read as u64;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        scanned_rows += 1;
        let value: Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(error) => {
                if errors.len() < 200 {
                    errors.push(RowError {
                        line: line_no,
                        message: error.to_string(),
                    });
                }
                continue;
            }
        };
        let mut row: Map<String, Value> = match value {
            Value::Object(map) => map,
            other => {
                let mut map = Map::new();
                map.insert("value".to_string(), other);
                map
            }
        };
        for key in row.keys() {
            if !columns_set.contains_key(key) {
                if columns.len() >= MAX_COLUMNS {
                    truncated = true;
                    continue;
                }
                columns.push(key.clone());
                columns_set.insert(key.clone(), columns.len() - 1);
            }
        }
        update_json_types(&mut types, &columns, &row);
        truncate_row_map(&mut row, &mut truncated);
        rows.push(row);
        row_lines.push(line_no);
    }
    let column_types = (0..columns.len())
        .map(|index| types.get(index).and_then(|kind| *kind))
        .collect();
    Ok(TableDataset {
        columns,
        column_types,
        rows,
        row_lines,
        errors,
        truncated,
    })
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TableResult {
    pub columns: Vec<DatasetColumn>,
    pub rows: Vec<Map<String, Value>>,
    pub row_lines: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    pub truncated: bool,
    pub has_more: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<RowError>,
    pub ms: u64,
}

fn validate_filters(params: &QueryParams) -> Result<(), String> {
    for filter in &params.filters {
        if filter.column.trim().is_empty() {
            return Err("Filter column is required".to_string());
        }
        match filter.op.as_str() {
            "eq" | "ne" | "contains" | "gt" | "gte" | "lt" | "lte" | "empty" | "notEmpty" => {}
            other => return Err(format!("Unknown filter operator: {other}")),
        }
    }
    if params.offset > MAX_OFFSET {
        return Err(format!("offset must not exceed {MAX_OFFSET}"));
    }
    Ok(())
}

fn check_filter_columns(columns: &[String], params: &QueryParams) -> Result<(), String> {
    for filter in &params.filters {
        if !columns.iter().any(|name| name == &filter.column) {
            return Err(format!("Unknown column: {}", filter.column));
        }
    }
    if let Some(sort) = &params.sort {
        if !columns.iter().any(|name| name == sort) {
            return Err(format!("Unknown column: {sort}"));
        }
    }
    Ok(())
}

fn truncate_text(value: &str, max: usize) -> (String, bool) {
    if value.len() <= max {
        return (value.to_string(), false);
    }
    let mut end = max;
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    (format!("{}…", &value[..end]), true)
}

fn compare_text(a: &str, b: &str) -> Ordering {
    match (
        a.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        b.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
    ) {
        (Some(left), Some(right)) => left.partial_cmp(&right).unwrap_or(Ordering::Equal),
        _ => a.to_lowercase().cmp(&b.to_lowercase()),
    }
}

fn filter_matches_text(value: Option<&str>, filter: &QueryFilter) -> bool {
    let text = value.unwrap_or("");
    let expected = filter.value.as_deref().unwrap_or("");
    match filter.op.as_str() {
        "eq" => compare_text(text, expected) == Ordering::Equal,
        "ne" => compare_text(text, expected) != Ordering::Equal,
        "contains" => text.to_lowercase().contains(&expected.to_lowercase()),
        "gt" => compare_text(text, expected) == Ordering::Greater,
        "gte" => compare_text(text, expected) != Ordering::Less,
        "lt" => compare_text(text, expected) == Ordering::Less,
        "lte" => compare_text(text, expected) != Ordering::Greater,
        "empty" => value.is_none() || text.trim().is_empty(),
        "notEmpty" => value.is_some() && !text.trim().is_empty(),
        _ => false,
    }
}

fn text_matches(cells: &[String], params: &QueryParams) -> bool {
    if let Some(search) = &params.q {
        let needle = search.to_lowercase();
        if !cells
            .iter()
            .any(|cell| cell.to_lowercase().contains(&needle))
        {
            return false;
        }
    }
    true
}

fn type_merge(current: Option<ColumnType>, next: Option<ColumnType>) -> Option<ColumnType> {
    match (current, next) {
        (None, value) => value,
        (Some(value), None) => Some(value),
        (Some(left), Some(right)) if left == right => Some(left),
        (Some(_), Some(_)) => Some(ColumnType::Text),
    }
}

fn update_types(types: &mut Vec<Option<ColumnType>>, cells: &[String]) {
    if types.len() < cells.len() {
        types.resize(cells.len(), None);
    }
    for (index, cell) in cells.iter().enumerate() {
        types[index] = type_merge(types[index], csv::infer_value_kind(cell));
    }
}

fn dataset_columns(columns: &[String], types: &[Option<ColumnType>]) -> Vec<DatasetColumn> {
    columns
        .iter()
        .enumerate()
        .map(|(index, name)| DatasetColumn {
            name: name.clone(),
            column_type: types
                .get(index)
                .and_then(|value| *value)
                .unwrap_or(ColumnType::Empty),
        })
        .collect()
}

fn dedupe_columns(fields: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(fields.len());
    for (index, field) in fields.iter().enumerate() {
        let base = if field.trim().is_empty() {
            format!("column_{}", index + 1)
        } else {
            field.clone()
        };
        let mut name = base.clone();
        let mut suffix = 2usize;
        while out.iter().any(|existing| existing == &name) {
            name = format!("{base}_{suffix}");
            suffix += 1;
        }
        out.push(name);
    }
    out
}

fn ensure_generated_columns(columns: &mut Vec<String>, width: usize) -> bool {
    let mut truncated = false;
    while columns.len() < width && columns.len() < MAX_COLUMNS {
        columns.push(format!("column_{}", columns.len() + 1));
    }
    if width > MAX_COLUMNS {
        truncated = true;
    }
    truncated
}

fn raw_cell<'a>(cells: &'a [String], index: usize) -> Option<&'a str> {
    cells.get(index).map(String::as_str)
}

fn filter_matches_raw(cells: &[String], index: usize, filter: &QueryFilter) -> bool {
    filter_matches_text(raw_cell(cells, index), filter)
}

fn search_matches_raw(cells: &[String], search: &str) -> bool {
    let needle = search.to_lowercase();
    cells
        .iter()
        .any(|cell| cell.to_lowercase().contains(&needle))
}

#[derive(Debug, Clone)]
struct SortKey {
    text: String,
}

impl SortKey {
    fn from_text(value: Option<&str>) -> Self {
        Self {
            text: value.unwrap_or("").to_string(),
        }
    }
}

fn cmp_sort_key(a: &SortKey, b: &SortKey) -> Ordering {
    compare_text(&a.text, &b.text)
}

#[derive(Debug, Clone)]
struct RawRow {
    cells: Vec<String>,
    line: usize,
}

#[derive(Debug)]
struct Candidate {
    key: SortKey,
    seq: usize,
    row: RawRow,
    desc: bool,
}

impl PartialEq for Candidate {
    fn eq(&self, other: &Self) -> bool {
        self.seq == other.seq && self.cmp(other) == Ordering::Equal
    }
}
impl Eq for Candidate {}
impl PartialOrd for Candidate {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Candidate {
    fn cmp(&self, other: &Self) -> Ordering {
        let base = cmp_sort_key(&self.key, &other.key).then_with(|| self.seq.cmp(&other.seq));
        if self.desc { base.reverse() } else { base }
    }
}

fn build_raw_rows(
    selected: &[RawRow],
    columns: &[String],
    types: &[Option<ColumnType>],
    started: Instant,
) -> (Vec<Map<String, Value>>, Vec<usize>, bool) {
    let mut rows = Vec::new();
    let mut row_lines = Vec::new();
    let mut response_bytes = 0usize;
    let mut truncated = false;
    for row in selected {
        let mut map = Map::new();
        let mut row_cut = false;
        for (index, name) in columns.iter().enumerate() {
            let raw = raw_cell(&row.cells, index).unwrap_or("");
            let (text, cut) = truncate_text(raw, MAX_CELL_BYTES);
            if cut {
                row_cut = true;
            }
            let kind = types
                .get(index)
                .and_then(|value| *value)
                .unwrap_or(ColumnType::Empty);
            map.insert(name.clone(), csv::convert_value(&text, kind));
        }
        let size = serde_json::to_string(&map)
            .map(|text| text.len())
            .unwrap_or(0);
        if !rows.is_empty() && response_bytes + size > MAX_RESPONSE_BYTES {
            truncated = true;
            break;
        }
        if size > MAX_RESPONSE_BYTES {
            truncated = true;
            break;
        }
        if row_cut {
            truncated = true;
        }
        response_bytes += size;
        rows.push(map);
        row_lines.push(row.line);
    }
    let _ = started;
    (rows, row_lines, truncated)
}

fn query_delimited(
    path: &Path,
    format: DatasetFormat,
    params: QueryParams,
) -> Result<TableResult, String> {
    validate_filters(&params)?;
    let started = Instant::now();
    let delimiter = if format == DatasetFormat::Tsv {
        '\t'
    } else {
        let mut file = File::open(path).map_err(|error| error.to_string())?;
        let mut sample = Vec::new();
        file.by_ref()
            .take(64 * 1024)
            .read_to_end(&mut sample)
            .map_err(|error| error.to_string())?;
        let sample = String::from_utf8_lossy(&sample);
        csv::detect_delimiter(&sample)
    };
    let file = File::open(path).map_err(|error| error.to_string())?;
    let total_size = file.metadata().map_err(|error| error.to_string())?.len();
    let limited = file.take(MAX_SCAN_BYTES);
    let reader = BufReader::new(limited);
    let mut records = RecordReader::new(reader, delimiter)?;

    let mut columns: Vec<String> = Vec::new();
    let mut types: Vec<Option<ColumnType>> = Vec::new();
    let mut index_map: HashMap<String, usize> = HashMap::new();
    let mut columns_initialized = false;
    let mut truncated = false;
    let mut hit_budget = false;
    let mut scanned_bytes = 0u64;
    let mut scanned_rows = 0usize;
    let mut matched_count = 0u64;
    let need = params.offset.saturating_add(params.limit).saturating_add(1);
    let mut unsorted: Vec<RawRow> = Vec::new();
    let mut heap: BinaryHeap<Candidate> = BinaryHeap::new();
    let mut seq = 0usize;
    let mut reached_eof = false;
    let mut sort_index: Option<usize> = None;
    let mut filter_indices: Vec<(usize, QueryFilter)> = Vec::new();

    loop {
        if started.elapsed() > SCAN_TIMEOUT
            || scanned_rows >= MAX_SCAN_ROWS
            || scanned_bytes >= MAX_SCAN_BYTES
            || (total_size > MAX_SCAN_BYTES && scanned_bytes >= MAX_SCAN_BYTES)
        {
            hit_budget = true;
            break;
        }
        let record = match records.next_record()? {
            Some(record) => record,
            None => {
                reached_eof = true;
                break;
            }
        };
        let (mut fields, line) = record;
        scanned_bytes +=
            fields.iter().map(|field| field.len() as u64).sum::<u64>() + fields.len() as u64;
        if params.header && !columns_initialized {
            columns = dedupe_columns(&fields);
            if columns.len() > MAX_COLUMNS {
                columns.truncate(MAX_COLUMNS);
                truncated = true;
            }
            for (index, name) in columns.iter().enumerate() {
                index_map.insert(name.clone(), index);
            }
            if let Some(sort) = &params.sort {
                sort_index = index_map.get(sort).copied();
                if sort_index.is_none() {
                    return Err(format!("Unknown column: {sort}"));
                }
            }
            for filter in &params.filters {
                let Some(index) = index_map.get(&filter.column).copied() else {
                    return Err(format!("Unknown column: {}", filter.column));
                };
                filter_indices.push((index, filter.clone()));
            }
            columns_initialized = true;
            continue;
        }
        if !params.header && !columns_initialized {
            if ensure_generated_columns(&mut columns, fields.len()) {
                truncated = true;
            }
            for (index, name) in columns.iter().enumerate() {
                index_map.insert(name.clone(), index);
            }
            if let Some(sort) = &params.sort {
                sort_index = index_map.get(sort).copied();
                if sort_index.is_none() {
                    return Err(format!("Unknown column: {sort}"));
                }
            }
            for filter in &params.filters {
                let Some(index) = index_map.get(&filter.column).copied() else {
                    return Err(format!("Unknown column: {}", filter.column));
                };
                filter_indices.push((index, filter.clone()));
            }
            columns_initialized = true;
        } else if fields.len() > columns.len() {
            let before = columns.len();
            if ensure_generated_columns(&mut columns, fields.len()) {
                truncated = true;
            }
            for index in before..columns.len() {
                index_map.insert(columns[index].clone(), index);
            }
            if !params.header {
                if let Some(sort) = &params.sort {
                    if sort_index.is_none() {
                        sort_index = index_map.get(sort).copied();
                    }
                }
            }
        }
        if params.header && fields.len() > columns.len() {
            truncated = true;
        }
        if fields.len() > MAX_COLUMNS {
            fields.truncate(MAX_COLUMNS);
            truncated = true;
        }
        scanned_rows += 1;

        if let Some(search) = &params.q {
            if !search_matches_raw(&fields, search) {
                continue;
            }
        }
        if filter_indices
            .iter()
            .any(|(index, filter)| !filter_matches_raw(&fields, *index, filter))
        {
            continue;
        }
        matched_count += 1;
        update_types(&mut types, &fields);
        let row = RawRow {
            cells: fields,
            line,
        };
        if sort_index.is_some() {
            let key = SortKey::from_text(raw_cell(&row.cells, sort_index.unwrap()));
            heap.push(Candidate {
                key,
                seq,
                row,
                desc: params.desc,
            });
            if heap.len() > need {
                heap.pop();
            }
        } else if seq >= params.offset && unsorted.len() < params.limit + 1 {
            unsorted.push(row);
            if unsorted.len() > params.limit {
                break;
            }
        }
        seq += 1;
    }

    let _ = reached_eof;
    if hit_budget {
        truncated = true;
    }
    let mut total = None;
    let (selected, has_more): (Vec<RawRow>, bool) = if let Some(sort_idx) = sort_index {
        if !hit_budget {
            total = Some(matched_count);
        }
        let sorted = heap.into_sorted_vec();
        let total_available = sorted.len();
        let page: Vec<RawRow> = sorted
            .into_iter()
            .skip(params.offset)
            .take(params.limit)
            .map(|candidate| candidate.row)
            .collect();
        let has_more = matched_count > (params.offset + page.len()) as u64
            || total_available > params.offset + page.len();
        let _ = sort_idx;
        (page, has_more)
    } else {
        let has_more = unsorted.len() > params.limit;
        let page = unsorted.into_iter().take(params.limit).collect::<Vec<_>>();
        if reached_eof && !hit_budget {
            total = Some(matched_count);
        }
        (page, has_more)
    };

    let (rows, row_lines, response_truncated) =
        build_raw_rows(&selected, &columns, &types, started);
    if response_truncated {
        truncated = true;
    }
    let has_more = has_more || response_truncated;
    Ok(TableResult {
        columns: dataset_columns(&columns, &types),
        rows,
        row_lines,
        total,
        truncated,
        has_more,
        errors: Vec::new(),
        ms: started.elapsed().as_millis() as u64,
    })
}

fn value_text(value: Option<&Value>) -> Option<String> {
    match value {
        None => None,
        Some(Value::Null) => Some(String::new()),
        Some(Value::String(text)) => Some(text.clone()),
        Some(Value::Number(number)) => Some(number.to_string()),
        Some(Value::Bool(flag)) => Some(flag.to_string()),
        Some(other) => serde_json::to_string(other).ok(),
    }
}

fn json_filter_matches(row: &Map<String, Value>, filter: &QueryFilter) -> bool {
    let value = row.get(&filter.column);
    let text = value_text(value);
    filter_matches_text(text.as_deref(), filter)
}

fn json_search_matches(row: &Map<String, Value>, search: &str) -> bool {
    let needle = search.to_lowercase();
    row.values().any(|value| {
        value_text(Some(value))
            .map(|text| text.to_lowercase().contains(&needle))
            .unwrap_or(false)
    })
}

fn json_type(value: Option<&Value>) -> Option<ColumnType> {
    match value {
        None | Some(Value::Null) => None,
        Some(Value::Bool(_)) => Some(ColumnType::Boolean),
        Some(Value::Number(_)) => Some(ColumnType::Number),
        Some(Value::String(text)) => {
            if text.is_empty() {
                None
            } else {
                Some(csv::infer_value_kind(text).unwrap_or(ColumnType::Text))
            }
        }
        Some(_) => Some(ColumnType::Text),
    }
}

fn update_json_types(
    types: &mut Vec<Option<ColumnType>>,
    columns: &[String],
    row: &Map<String, Value>,
) {
    if types.len() < columns.len() {
        types.resize(columns.len(), None);
    }
    for (index, column) in columns.iter().enumerate() {
        types[index] = type_merge(types[index], json_type(row.get(column)));
    }
}

#[derive(Debug)]
struct JsonCandidate {
    key: SortKey,
    seq: usize,
    row: Map<String, Value>,
    line: usize,
    desc: bool,
}

impl PartialEq for JsonCandidate {
    fn eq(&self, other: &Self) -> bool {
        self.seq == other.seq && self.cmp(other) == Ordering::Equal
    }
}
impl Eq for JsonCandidate {}
impl PartialOrd for JsonCandidate {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for JsonCandidate {
    fn cmp(&self, other: &Self) -> Ordering {
        let base = cmp_sort_key(&self.key, &other.key).then_with(|| self.seq.cmp(&other.seq));
        if self.desc { base.reverse() } else { base }
    }
}

fn query_json_lines(
    path: &Path,
    params: QueryParams,
    started: Instant,
) -> Result<TableResult, String> {
    validate_filters(&params)?;
    let file = File::open(path).map_err(|error| error.to_string())?;
    let total_size = file.metadata().map_err(|error| error.to_string())?.len();
    let limited = file.take(MAX_SCAN_BYTES);
    let mut reader = BufReader::new(limited);
    let mut columns: Vec<String> = Vec::new();
    let mut columns_set: HashMap<String, usize> = HashMap::new();
    let mut types: Vec<Option<ColumnType>> = Vec::new();
    let mut truncated = false;
    let mut hit_budget = false;
    let mut errors = Vec::new();
    let mut scanned_rows = 0usize;
    let mut scanned_bytes = 0u64;
    let mut matched_count = 0u64;
    let need = params.offset.saturating_add(params.limit).saturating_add(1);
    let mut unsorted: Vec<(Map<String, Value>, usize)> = Vec::new();
    let mut heap: BinaryHeap<JsonCandidate> = BinaryHeap::new();
    let mut seq = 0usize;
    let mut line_no = 0usize;
    let mut reached_eof = false;
    let sort_column = params.sort.clone();
    let mut line = String::new();

    loop {
        if started.elapsed() > SCAN_TIMEOUT
            || scanned_rows >= MAX_SCAN_ROWS
            || scanned_bytes >= MAX_SCAN_BYTES
            || (total_size > MAX_SCAN_BYTES && scanned_bytes >= MAX_SCAN_BYTES)
        {
            hit_budget = true;
            break;
        }
        line.clear();
        let read = reader
            .read_line(&mut line)
            .map_err(|error| error.to_string())?;
        if read == 0 {
            reached_eof = true;
            break;
        }
        line_no += 1;
        scanned_bytes += read as u64;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        scanned_rows += 1;
        let value: Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(error) => {
                if errors.len() < 200 {
                    errors.push(RowError {
                        line: line_no,
                        message: error.to_string(),
                    });
                }
                continue;
            }
        };
        let row: Map<String, Value> = match value {
            Value::Object(map) => map,
            other => {
                let mut map = Map::new();
                map.insert("value".to_string(), other);
                map
            }
        };
        for key in row.keys() {
            if !columns_set.contains_key(key) {
                if columns.len() >= MAX_COLUMNS {
                    truncated = true;
                    continue;
                }
                columns.push(key.clone());
                columns_set.insert(key.clone(), columns.len() - 1);
            }
        }
        if let Some(search) = &params.q {
            if !json_search_matches(&row, search) {
                continue;
            }
        }
        if params
            .filters
            .iter()
            .any(|filter| !json_filter_matches(&row, filter))
        {
            continue;
        }
        matched_count += 1;
        update_json_types(&mut types, &columns, &row);
        if let Some(sort) = &sort_column {
            let key = SortKey::from_text(value_text(row.get(sort)).as_deref());
            heap.push(JsonCandidate {
                key,
                seq,
                row,
                line: line_no,
                desc: params.desc,
            });
            if heap.len() > need {
                heap.pop();
            }
        } else if seq >= params.offset && unsorted.len() < params.limit + 1 {
            unsorted.push((row, line_no));
        }
        seq += 1;
    }

    if hit_budget {
        truncated = true;
    }
    for filter in &params.filters {
        if !columns.iter().any(|name| name == &filter.column) {
            return Err(format!("Unknown column: {}", filter.column));
        }
    }
    if let Some(sort) = &params.sort {
        if !columns.iter().any(|name| name == sort) {
            return Err(format!("Unknown column: {sort}"));
        }
    }

    let mut total = None;
    let (selected, has_more): (Vec<(Map<String, Value>, usize)>, bool) = if sort_column.is_some() {
        if !hit_budget {
            total = Some(matched_count);
        }
        let sorted = heap.into_sorted_vec();
        let total_available = sorted.len();
        let page: Vec<(Map<String, Value>, usize)> = sorted
            .into_iter()
            .skip(params.offset)
            .take(params.limit)
            .map(|candidate| (candidate.row, candidate.line))
            .collect();
        let has_more = matched_count > (params.offset + page.len()) as u64
            || total_available > params.offset + page.len();
        (page, has_more)
    } else {
        let has_more = unsorted.len() > params.limit;
        let page = unsorted.into_iter().take(params.limit).collect();
        if reached_eof && !hit_budget {
            total = Some(matched_count);
        }
        (page, has_more)
    };

    let mut rows = Vec::new();
    let mut row_lines = Vec::new();
    let mut response_bytes = 0usize;
    let mut response_truncated = false;
    for (mut row, line_number) in selected {
        for value in row.values_mut() {
            if let Value::String(text) = value {
                if text.len() > MAX_CELL_BYTES {
                    let (cut, _) = truncate_text(text, MAX_CELL_BYTES);
                    *text = cut;
                    response_truncated = true;
                }
            }
        }
        let size = serde_json::to_string(&row)
            .map(|text| text.len())
            .unwrap_or(0);
        if !rows.is_empty() && response_bytes + size > MAX_RESPONSE_BYTES {
            response_truncated = true;
            break;
        }
        if size > MAX_RESPONSE_BYTES {
            response_truncated = true;
            break;
        }
        response_bytes += size;
        rows.push(row);
        row_lines.push(line_number);
    }
    if response_truncated {
        truncated = true;
    }
    Ok(TableResult {
        columns: dataset_columns(&columns, &types),
        rows,
        row_lines,
        total,
        truncated,
        has_more: has_more || response_truncated,
        errors,
        ms: started.elapsed().as_millis() as u64,
    })
}

/// Query a table view of an already-materialized JSON value row set (used by
/// the JSON document object-array table view).
pub fn query_value_rows(
    columns_in: Vec<String>,
    rows_in: Vec<Map<String, Value>>,
    row_lines: Vec<usize>,
    params: QueryParams,
    started: Instant,
) -> Result<TableResult, String> {
    let params = params.normalized();
    validate_filters(&params)?;
    let mut columns = columns_in;
    if columns.len() > MAX_COLUMNS {
        columns.truncate(MAX_COLUMNS);
    }
    check_filter_columns(&columns, &params)?;
    let mut types: Vec<Option<ColumnType>> = vec![None; columns.len()];
    let mut matched_count = 0u64;
    let need = params.offset.saturating_add(params.limit).saturating_add(1);
    let mut unsorted: Vec<(Map<String, Value>, usize)> = Vec::new();
    let mut heap: BinaryHeap<JsonCandidate> = BinaryHeap::new();
    let mut truncated = false;
    let mut seq = 0usize;
    for (row, line) in rows_in
        .into_iter()
        .zip(row_lines.into_iter().chain(std::iter::repeat(0)))
    {
        if let Some(search) = &params.q {
            if !json_search_matches(&row, search) {
                continue;
            }
        }
        if params
            .filters
            .iter()
            .any(|filter| !json_filter_matches(&row, filter))
        {
            continue;
        }
        matched_count += 1;
        update_json_types(&mut types, &columns, &row);
        if let Some(sort) = &params.sort {
            let key = SortKey::from_text(value_text(row.get(sort)).as_deref());
            heap.push(JsonCandidate {
                key,
                seq,
                row,
                line,
                desc: params.desc,
            });
            if heap.len() > need {
                heap.pop();
            }
        } else if seq >= params.offset && unsorted.len() < params.limit + 1 {
            unsorted.push((row, line));
        }
        seq += 1;
    }
    let total = Some(matched_count);
    let (selected, has_more): (Vec<(Map<String, Value>, usize)>, bool) = if params.sort.is_some() {
        let sorted = heap.into_sorted_vec();
        let total_available = sorted.len();
        let page = sorted
            .into_iter()
            .skip(params.offset)
            .take(params.limit)
            .map(|candidate| (candidate.row, candidate.line))
            .collect::<Vec<_>>();
        let has_more = matched_count > (params.offset + page.len()) as u64
            || total_available > params.offset + page.len();
        (page, has_more)
    } else {
        let has_more = unsorted.len() > params.limit;
        (unsorted.into_iter().take(params.limit).collect(), has_more)
    };
    let mut rows = Vec::new();
    let mut row_lines_out = Vec::new();
    let mut response_bytes = 0usize;
    for (mut row, line) in selected {
        for value in row.values_mut() {
            if let Value::String(text) = value {
                if text.len() > MAX_CELL_BYTES {
                    let (cut, _) = truncate_text(text, MAX_CELL_BYTES);
                    *text = cut;
                    truncated = true;
                }
            }
        }
        let size = serde_json::to_string(&row)
            .map(|text| text.len())
            .unwrap_or(0);
        if !rows.is_empty() && response_bytes + size > MAX_RESPONSE_BYTES {
            truncated = true;
            break;
        }
        if size > MAX_RESPONSE_BYTES {
            truncated = true;
            break;
        }
        response_bytes += size;
        rows.push(row);
        row_lines_out.push(line);
    }
    Ok(TableResult {
        columns: dataset_columns(&columns, &types),
        rows,
        row_lines: row_lines_out,
        total,
        truncated,
        has_more: has_more || truncated,
        errors: Vec::new(),
        ms: started.elapsed().as_millis() as u64,
    })
}

pub fn query_table(
    path: &Path,
    format: DatasetFormat,
    params: QueryParams,
) -> Result<TableResult, String> {
    let params = params.normalized();
    let started = Instant::now();
    match format {
        DatasetFormat::Csv | DatasetFormat::Tsv => query_delimited(path, format, params),
        DatasetFormat::Jsonl | DatasetFormat::Ndjson => query_json_lines(path, params, started),
        _ => Err("This format is not a table".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    fn write_temp(name: &str, body: &str) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(name);
        fs::write(&path, body).unwrap();
        (dir, path)
    }

    #[test]
    fn cached_dataset_windows_filter_and_sort_without_rescanning() {
        let (_dir, path) = write_temp(
            "cached.csv",
            "id,name,score\n1,Ada,90\n2,Bob,80\n3,Cy,95\n4,Dee,70\n",
        );
        let dataset = load_delimited_dataset(&path, DatasetFormat::Csv, true).unwrap();
        let first = query_dataset(
            &dataset,
            QueryParams {
                limit: 2,
                offset: 0,
                sort: Some("score".to_string()),
                desc: true,
                ..QueryParams::default()
            },
            Instant::now(),
        )
        .unwrap();
        assert_eq!(first.total, Some(4));
        assert_eq!(first.rows.len(), 2);
        assert_eq!(first.rows[0]["name"], json!("Cy"));
        assert_eq!(first.rows[1]["name"], json!("Ada"));
        assert!(first.has_more);
        let second = query_dataset(
            &dataset,
            QueryParams {
                limit: 2,
                offset: 2,
                sort: Some("score".to_string()),
                desc: true,
                ..QueryParams::default()
            },
            Instant::now(),
        )
        .unwrap();
        assert_eq!(second.rows.len(), 2);
        assert_eq!(second.rows[0]["name"], json!("Bob"));
        assert!(!second.has_more);
        let filtered = query_dataset(
            &dataset,
            QueryParams {
                limit: 10,
                offset: 0,
                q: Some("a".to_string()),
                filters: vec![QueryFilter {
                    column: "score".to_string(),
                    op: "gte".to_string(),
                    value: Some("80".to_string()),
                }],
                ..QueryParams::default()
            },
            Instant::now(),
        )
        .unwrap();
        assert_eq!(filtered.total, Some(1));
        assert_eq!(filtered.rows[0]["name"], json!("Ada"));
        let window = query_dataset(
            &dataset,
            QueryParams {
                limit: 2,
                offset: 1,
                ..QueryParams::default()
            },
            Instant::now(),
        )
        .unwrap();
        assert_eq!(window.rows.len(), 2);
        assert_eq!(window.rows[0]["name"], json!("Bob"));
        assert_eq!(window.rows[1]["name"], json!("Cy"));
        assert_eq!(window.total, Some(4));
        assert!(window.has_more);
    }

    #[test]
    fn csv_query_paginates_sorts_searches_and_filters() {
        let (_dir, path) = write_temp(
            "data.csv",
            "id,name,score,active\n1,Ada,90,true\n2,Bob,80,false\n3,Cy,95,true\n4,Dee,70,false\n",
        );
        let first = query_table(
            &path,
            DatasetFormat::Csv,
            QueryParams {
                limit: 2,
                offset: 0,
                sort: Some("score".to_string()),
                desc: true,
                ..QueryParams::default()
            },
        )
        .unwrap();
        assert_eq!(first.rows.len(), 2);
        assert_eq!(first.rows[0]["name"], json!("Cy"));
        assert_eq!(first.rows[1]["name"], json!("Ada"));
        assert!(first.has_more);
        assert_eq!(first.total, Some(4));

        let second = query_table(
            &path,
            DatasetFormat::Csv,
            QueryParams {
                limit: 2,
                offset: 2,
                sort: Some("score".to_string()),
                desc: true,
                ..QueryParams::default()
            },
        )
        .unwrap();
        assert_eq!(second.rows[0]["name"], json!("Bob"));
        assert_eq!(second.rows[1]["name"], json!("Dee"));

        let filtered = query_table(
            &path,
            DatasetFormat::Csv,
            QueryParams {
                q: Some("bo".to_string()),
                filters: vec![QueryFilter {
                    column: "active".to_string(),
                    op: "eq".to_string(),
                    value: Some("false".to_string()),
                }],
                ..QueryParams::default()
            },
        )
        .unwrap();
        assert_eq!(filtered.rows.len(), 1);
        assert_eq!(filtered.rows[0]["name"], json!("Bob"));
    }

    #[test]
    fn csv_query_supports_tsv_no_header_and_invalid_inputs() {
        let (_dir, path) = write_temp("data.tsv", "1\tAlice\n2\tBob\n");
        let result = query_table(
            &path,
            DatasetFormat::Tsv,
            QueryParams {
                header: false,
                filters: vec![QueryFilter {
                    column: "column_2".to_string(),
                    op: "contains".to_string(),
                    value: Some("ali".to_string()),
                }],
                ..QueryParams::default()
            },
        )
        .unwrap();
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0]["column_1"], json!(1));
        assert_eq!(result.rows[0]["column_2"], json!("Alice"));

        let error = query_table(
            &path,
            DatasetFormat::Tsv,
            QueryParams {
                filters: vec![QueryFilter {
                    column: "missing".to_string(),
                    op: "eq".to_string(),
                    value: Some("1".to_string()),
                }],
                ..QueryParams::default()
            },
        )
        .unwrap_err();
        assert!(error.contains("Unknown column"));
    }

    #[test]
    fn csv_query_reads_large_file_pages_and_bounds_response() {
        let mut body = String::from("id,value\n");
        for index in 0..1200 {
            body.push_str(&format!("{index},{}\n", "x".repeat(1200)));
        }
        let (_dir, path) = write_temp("large.csv", &body);
        let first = query_table(
            &path,
            DatasetFormat::Csv,
            QueryParams {
                limit: 500,
                offset: 0,
                ..QueryParams::default()
            },
        )
        .unwrap();
        assert!(!first.rows.is_empty());
        assert!(first.rows.len() <= 500);
        assert!(serde_json::to_string(&first).unwrap().len() <= 2 * MAX_RESPONSE_BYTES);
        assert!(first.has_more || first.truncated);

        let later = query_table(
            &path,
            DatasetFormat::Csv,
            QueryParams {
                limit: 100,
                offset: 1000,
                ..QueryParams::default()
            },
        )
        .unwrap();
        assert_eq!(later.rows.len(), 100);
        assert_eq!(later.rows[0]["id"], json!(1000));
    }

    #[test]
    fn jsonl_query_unions_fields_and_marks_bad_lines() {
        let (_dir, path) = write_temp(
            "events.jsonl",
            "{\"id\":1,\"name\":\"a\"}\nnot json\n{\"id\":2,\"extra\":true}\n{\"id\":3,\"name\":null}\n",
        );
        let result = query_table(
            &path,
            DatasetFormat::Jsonl,
            QueryParams {
                sort: Some("id".to_string()),
                ..QueryParams::default()
            },
        )
        .unwrap();
        assert_eq!(result.columns.len(), 3);
        assert_eq!(result.rows.len(), 3);
        assert_eq!(result.errors.len(), 1);
        assert_eq!(result.errors[0].line, 2);
        assert_eq!(result.rows[0]["id"], json!(1));
        assert!(!result.rows[0].contains_key("extra"));
        assert_eq!(result.rows[1]["extra"], json!(true));
        assert!(!result.rows[1].contains_key("name"));
        assert_eq!(result.rows[2]["name"], Value::Null);
    }

    #[test]
    fn empty_and_invalid_utf8_files() {
        let (_dir, path) = write_temp("empty.csv", "");
        let result = query_table(&path, DatasetFormat::Csv, QueryParams::default()).unwrap();
        assert!(result.columns.is_empty());
        assert!(result.rows.is_empty());

        let dir = tempfile::tempdir().unwrap();
        let bad = dir.path().join("bad.csv");
        fs::write(&bad, [b'a', b',', 0xFF, b'\n']).unwrap();
        let error = query_table(&bad, DatasetFormat::Csv, QueryParams::default()).unwrap_err();
        assert!(error.contains("Invalid UTF-8"));
    }

    #[test]
    fn value_rows_filter_and_paginate() {
        let columns = vec!["id".to_string(), "name".to_string()];
        let rows = vec![
            {
                let mut map = Map::new();
                map.insert("id".to_string(), json!(1));
                map.insert("name".to_string(), json!("Ada"));
                map
            },
            {
                let mut map = Map::new();
                map.insert("id".to_string(), json!(2));
                map.insert("name".to_string(), json!("Bob"));
                map
            },
        ];
        let result = query_value_rows(
            columns,
            rows,
            vec![1, 2],
            QueryParams {
                q: Some("bob".to_string()),
                ..QueryParams::default()
            },
            Instant::now(),
        )
        .unwrap();
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0]["name"], json!("Bob"));
    }
}
