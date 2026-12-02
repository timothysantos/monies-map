export function parseCsv(input: string): Record<string, string>[] {
  const lines = parseCsvLines(input);

  if (lines.length < 2) {
    return [];
  }

  const headers = splitCsvLine(lines[0]);

  return lines.slice(1).map((line) => {
    const values = alignCsvValues(headers, splitCsvLine(line));
    return headers.reduce<Record<string, string>>((record, header, index) => {
      record[header] = values[index] ?? "";
      return record;
    }, {});
  });
}

export function inspectCsv(input: string) {
  const lines = parseCsvLines(input);

  if (!lines.length) {
    return { headers: [], rows: [] as Record<string, string>[] };
  }

  const headers = splitCsvLine(lines[0]);
  if (lines.length < 2) {
    return { headers, rows: [] as Record<string, string>[] };
  }

  const contentHeaders = headerlessColumnNames(lines);
  if (contentHeaders) {
    return {
      headers: contentHeaders,
      rows: lines.map((line) => {
        const values = alignCsvValues(contentHeaders, splitCsvLine(line));
        return Object.fromEntries(contentHeaders.map((header, index) => [header, values[index] ?? ""]));
      })
    };
  }

  return {
    headers,
    rows: parseCsv(input)
  };
}

// Some bank exports have no heading row (HSBC's card "TransactionHistory"
// CSV starts straight with "30/11/2026,<merchant ...>,-6.14"). When the
// first line is a date, one text cell and a plain amount, laid out like the
// line below it, it is a transaction, not headings: the columns are named
// by what they hold, using the Data mapping step's own field names so its
// first guess maps them. Only that three-column shape is read this way; any
// other first line stays the headings as before.
const HEADERLESS_NAMES = { date: "Date", text: "Description", amount: "Amount" } as const;

function headerlessColumnNames(lines: string[]): string[] | undefined {
  const first = splitCsvLine(lines[0]).map(cellKind);
  const second = splitCsvLine(lines[1]).map(cellKind);
  const isTransactionShape = first.length === 3
    && first.join() === second.join()
    && (["date", "text", "amount"] as const).every((kind) => first.filter((cell) => cell === kind).length === 1);
  return isTransactionShape ? first.map((kind) => HEADERLESS_NAMES[kind as keyof typeof HEADERLESS_NAMES]) : undefined;
}

function cellKind(value: string) {
  const cell = value.trim().replace(/^'+/, "");
  if (/^(?:\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{4}-\d{2}-\d{2})$/.test(cell)) return "date";
  if (/^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(cell)) return "amount";
  return cell ? "text" : "empty";
}

export function parseCsvMatrix(input: string): string[][] {
  return parseCsvLines(input).map((line) => splitCsvLine(line));
}

function parseCsvLines(input: string): string[] {
  const lines: string[] = [];
  let current = "";
  let inQuotes = false;

  for (const rawLine of input.split(/\r?\n/)) {
    current = current ? `${current}\n${rawLine}` : rawLine;
    inQuotes = updateCsvQuoteState(rawLine, inQuotes);
    if (!inQuotes) {
      const line = current.trim();
      if (line) {
        lines.push(line);
      }
      current = "";
    }
  }

  const finalLine = current.trim();
  if (finalLine) {
    lines.push(finalLine);
  }
  return lines;
}

function splitCsvLine(line: string): string[] {
  const output: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];

    if (character === '"') {
      const nextCharacter = line[index + 1];
      if (inQuotes && nextCharacter === '"') {
        current += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (character === "," && !inQuotes) {
      output.push(current);
      current = "";
      continue;
    }

    current += character;
  }

  output.push(current);
  return output;
}

function alignCsvValues(headers: string[], values: string[]): string[] {
  if (values.length <= headers.length) {
    return values;
  }

  const normalizedHeaders = headers.map((header) => header.trim().toLowerCase());
  const descriptionIndex = normalizedHeaders.findIndex((header) => (
    header === "description"
    || header === "details"
    || header === "narrative"
    || header === "merchant"
    || header === "memo"
  ));

  if (descriptionIndex === -1) {
    return values.slice(0, headers.length);
  }

  const repaired = [...values];
  while (repaired.length > headers.length && descriptionIndex + 1 < repaired.length) {
    repaired[descriptionIndex] = `${repaired[descriptionIndex]},${repaired[descriptionIndex + 1]}`;
    repaired.splice(descriptionIndex + 1, 1);
  }

  return repaired.slice(0, headers.length);
}

function updateCsvQuoteState(line: string, initialState: boolean) {
  let inQuotes = initialState;
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] !== '"') {
      continue;
    }
    if (inQuotes && line[index + 1] === '"') {
      index += 1;
      continue;
    }
    inQuotes = !inQuotes;
  }
  return inQuotes;
}
