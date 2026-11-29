export type Align = 'left' | 'center' | 'right';

export interface TableBlock {
  kind: 'table';
  head: string[];
  rows: string[][];
  align: Align[];
  numeric: boolean[];
}

export type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; text: string; level: number }
  | { kind: 'li'; marker: string; text: string; indent: number; task?: 'done' | 'open' }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; language: string; code: string }
  | { kind: 'hr' }
  | TableBlock;

export type Inline =
  | { t: 'text'; text: string; src?: string }
  | { t: 'code'; text: string }
  | { t: 'br'; src: string }
  | { t: 'link'; href: string; children: Inline[] }
  | { t: 'em' | 'strong' | 'strongEm' | 'del'; children: Inline[]; open: string; close: string };

export interface CellRules {
  minCh: number[];
  nowrap: boolean[][];
  anywhere: boolean[][];
}

function isSpaceOrTab(char: string): boolean {
  return char === ' ' || char === '\t';
}

function trailingSpaceStart(line: string): number {
  let end = line.length;
  while (end > 0 && isSpaceOrTab(line[end - 1])) end--;
  return end;
}

function trimLine(line: string): string {
  let start = 0;
  while (start < line.length && isSpaceOrTab(line[start])) start++;
  return line.slice(start, trailingSpaceStart(line));
}

function leadingColumns(line: string): number {
  let columns = 0;
  for (const char of line) {
    if (!isSpaceOrTab(char)) break;
    columns += char === '\t' ? 2 : 1;
  }
  return columns;
}

function fenceOpen(trimmed: string): RegExpExecArray | null {
  // Keep the run maximal even when a line terminator makes the suffix fail.
  return /^(`{3,}(?!`)|~{3,}(?!~))(.*)$/.exec(trimmed);
}

function isRule(trimmed: string): boolean {
  return trimmed === '---' || trimmed === '***' || trimmed === '___';
}

function heading(trimmed: string): RegExpExecArray | null {
  return /^(#{1,6}) (.*)$/.exec(trimmed);
}

function isQuoteLine(trimmed: string): boolean {
  return trimmed.startsWith('> ');
}

function listItem(trimmed: string): [string, string] | null {
  if (/^[-*+] /.test(trimmed)) return ['•', trimmed.slice(2)];
  const match = /^(\d{1,4})[.)] (.*)$/.exec(trimmed);
  return match ? [`${match[1]}.`, match[2]] : null;
}

function isBlockStart(trimmed: string): boolean {
  return Boolean(fenceOpen(trimmed) || isRule(trimmed) || heading(trimmed) || isQuoteLine(trimmed) || listItem(trimmed));
}

function isUnescapedPipe(line: string, at: number): boolean {
  return line[at] === '|' && line[at - 1] !== '\\';
}

function isDelimiterRow(trimmed: string): boolean {
  if (!trimmed.includes('|')) return false;
  const start = trimmed.startsWith('|') ? 1 : 0;
  const end = trimmed.endsWith('|') ? trimmed.length - 1 : trimmed.length;
  return trimmed.slice(start, end).split('|').every((cell) => /^:?-+:?$/.test(trimLine(cell)));
}

function cells(trimmed: string): string[] {
  const result: string[] = [];
  let start = isUnescapedPipe(trimmed, 0) ? 1 : 0;
  const end = isUnescapedPipe(trimmed, trimmed.length - 1) ? trimmed.length - 1 : trimmed.length;
  for (let at = start; at < end; at++) {
    if (!isUnescapedPipe(trimmed, at)) continue;
    result.push(trimLine(trimmed.slice(start, at)).replaceAll('\\|', '|'));
    start = at + 1;
  }
  result.push(trimLine(trimmed.slice(start, end)).replaceAll('\\|', '|'));
  return result;
}

function canBeTableLine(trimmed: string): boolean {
  if (!trimmed.startsWith('|') && isBlockStart(trimmed)) return false;
  for (let at = trimmed.indexOf('|'); at !== -1; at = trimmed.indexOf('|', at + 1)) {
    if (isUnescapedPipe(trimmed, at)) return true;
  }
  return false;
}

function joinText(lines: string[], breaks: boolean): string {
  if (!breaks) return lines.join('\n');
  return lines.map((line, index) => {
    if (index === lines.length - 1) return line;
    const end = trailingSpaceStart(line);
    return line.slice(0, line[end - 1] === '\\' ? end - 1 : end);
  }).join('\n');
}

export function parseMarkdown(text: string, { breaks = false }: { breaks?: boolean } = {}): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let quote: string[] | null = null;
  let item: { block: Extract<Block, { kind: 'li' }>; lines: string[] } | null = null;
  let fence: string | null = null;
  let language = '';
  let code: string[] = [];

  function flush(): void {
    if (paragraph.length) {
      blocks.push({ kind: 'p', text: joinText(paragraph, breaks) });
      paragraph = [];
    }
    if (quote) {
      blocks.push({ kind: 'quote', text: joinText(quote, breaks) });
      quote = null;
    }
    if (item) {
      item.block.text = joinText(item.lines, breaks);
      item = null;
    }
  }

  const lines = text.replaceAll('\r\n', '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = trimLine(line);
    if (fence) {
      if (trimmed.startsWith(fence)) {
        blocks.push({ kind: 'code', language, code: code.join('\n') });
        fence = null;
        code = [];
      } else {
        code.push(line);
      }
      continue;
    }
    const opening = fenceOpen(trimmed);
    if (opening) {
      flush();
      fence = opening[1];
      language = opening[2].trim();
      continue;
    }
    if (trimmed === '') {
      flush();
      continue;
    }
    if (i + 1 < lines.length && canBeTableLine(trimmed)) {
      const delimiter = trimLine(lines[i + 1]);
      if (isDelimiterRow(delimiter)) {
        flush();
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length) {
          const row = trimLine(lines[i]);
          if (!canBeTableLine(row)) break;
          rows.push(cells(row));
          i++;
        }
        blocks.push(makeTable(cells(trimmed), cells(delimiter), rows));
        i--;
        continue;
      }
    }
    if (isRule(trimmed)) {
      flush();
      blocks.push({ kind: 'hr' });
      continue;
    }
    const title = heading(trimmed);
    if (title) {
      flush();
      blocks.push({ kind: 'h', text: title[2], level: title[1].length });
      continue;
    }
    if (isQuoteLine(trimmed) || (trimmed === '>' && quote)) {
      if (!quote) {
        flush();
        quote = [];
      }
      quote.push(trimmed.slice(2));
      continue;
    }
    const list = listItem(trimmed);
    if (list) {
      flush();
      const [marker, body] = list;
      const indent = Math.min(4, Math.floor(leadingColumns(line) / 2));
      const block: Extract<Block, { kind: 'li' }> = { kind: 'li', marker, indent, text: body };
      const task = marker === '•' && /^\[([ xX])\] /.exec(body);
      if (task) {
        block.task = task[1] === ' ' ? 'open' : 'done';
        block.text = body.slice(task[0].length);
      }
      blocks.push(block);
      item = { block, lines: [block.text] };
      continue;
    }
    if (item && leadingColumns(line) >= 2) {
      item.lines.push(trimmed);
      continue;
    }
    if (item || quote) flush();
    paragraph.push(line);
  }
  if (fence) blocks.push({ kind: 'code', language, code: code.join('\n') });
  flush();
  return blocks;
}

const whitespace = /\s/u;
const punctuation = new Set(`!"#$%&'()*+,-./:;<=>?@[\\]^_\u0060{|}~`);
const emphasisKinds = ['em', 'strong', 'strongEm'] as const;
const linkStart = '(https://';

function scanLine(line: string, tokens: Inline[]): void {
  const length = line.length;
  if (length === 0) return;

  // Each entry gives the next candidate at or after that index.
  // The line length means that no candidate follows.
  const nextBacktick = new Uint32Array(length + 1);
  const nextBracket = new Uint32Array(length + 1);
  const nextHrefEnd = new Uint32Array(length + 1);
  const nextStar = emphasisKinds.map(() => new Uint32Array(length + 1));
  const nextTilde = new Uint32Array(length + 1);
  const runLength = new Uint32Array(length + 1);
  nextBacktick[length] = nextBracket[length] = nextHrefEnd[length] = nextTilde[length] = length;
  for (const next of nextStar) next[length] = length;

  for (let at = length - 1; at >= 0; at--) {
    const char = line[at];
    nextBacktick[at] = char === '`' ? at : nextBacktick[at + 1];
    nextBracket[at] = char === ']' ? at : nextBracket[at + 1];
    nextHrefEnd[at] = char === ')' || whitespace.test(char) ? at : nextHrefEnd[at + 1];
    nextTilde[at] = nextTilde[at + 1];
    for (const next of nextStar) next[at] = next[at + 1];
    if (char !== '*' && char !== '~') continue;

    const run = 1 + (line[at + 1] === char ? runLength[at + 1] : 0);
    runLength[at] = run;
    if (at === 0 || line[at - 1] === char || whitespace.test(line[at - 1])) continue;
    if (char === '*' && run <= 3) {
      for (let i = 0; i < run; i++) nextStar[i][at] = at;
    } else if (char === '~' && run === 2) {
      nextTilde[at] = at;
    }
  }

  const breakTag = /<br(?: ?\/)?>/iy;

  function scanRange(out: Inline[], start: number, end: number, links: boolean): void {
    let textStart = start;
    let at = start;

    function emit(token: Inline, next: number): void {
      if (textStart < at) out.push({ t: 'text', text: line.slice(textStart, at) });
      out.push(token);
      at = textStart = next;
    }

    while (at < end) {
      const char = line[at];
      if (char === '`') {
        const close = nextBacktick[at + 1];
        if (close > at + 1 && close < end) {
          emit({ t: 'code', text: line.slice(at + 1, close) }, close + 1);
          continue;
        }
      }
      if (char === '\\' && at + 1 < end && punctuation.has(line[at + 1])) {
        emit({ t: 'text', text: line[at + 1], src: line.slice(at, at + 2) }, at + 2);
        continue;
      }
      if (char === '<') {
        breakTag.lastIndex = at;
        const match = breakTag.exec(line);
        if (match && breakTag.lastIndex <= end) {
          emit({ t: 'br', src: match[0] }, breakTag.lastIndex);
          continue;
        }
      }
      if (char === '[' && links) {
        const bracket = nextBracket[at + 1];
        const hrefStart = bracket + 2;
        const addressStart = bracket + 1 + linkStart.length;
        if (bracket > at + 1 && addressStart < end && line.startsWith(linkStart, bracket + 1)) {
          const close = nextHrefEnd[addressStart];
          if (close > addressStart && close < end && line[close] === ')') {
            const children: Inline[] = [];
            scanRange(children, at + 1, bracket, false);
            emit({ t: 'link', href: line.slice(hrefStart, close), children }, close + 1);
            continue;
          }
        }
      }
      if (char === '*' || char === '~') {
        const run = Math.min(runLength[at], end - at);
        const contentStart = at + run;
        const star = char === '*';
        const opens = star ? run <= 3 : run === 2 && line[at - 1] !== '~';
        if (opens && contentStart < end && !whitespace.test(line[contentStart])) {
          const closer = star ? nextStar[run - 1][contentStart] : nextTilde[contentStart];
          if (closer < end) {
            // D1 takes the last stars of the closer. A parent can leave a prefix
            // of that same run as the closer of a child emphasis span.
            const closeEnd = Math.min(closer + runLength[closer], end);
            const closeStart = closeEnd - run;
            if (closeStart >= closer && closeStart > contentStart) {
              const children: Inline[] = [];
              scanRange(children, contentStart, closeStart, links);
              const t = star ? emphasisKinds[run - 1] : 'del';
              const open = line.slice(at, contentStart);
              const close = line.slice(closeStart, closeEnd);
              emit({ t, children, open, close }, closeEnd);
              continue;
            }
          }
        }
        at = contentStart;
        continue;
      }
      at++;
    }
    if (textStart < end) out.push({ t: 'text', text: line.slice(textStart, end) });
  }

  scanRange(tokens, 0, length, true);
}

export function parseInline(text: string): Inline[] {
  const tokens: Inline[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) tokens.push({ t: 'text', text: '\n' });
    scanLine(lines[i], tokens);
  }
  return tokens;
}

export function inlineSource(tokens: Inline[]): string {
  return tokens.map((token) => {
    switch (token.t) {
      case 'text': return token.src ?? token.text;
      case 'code': return '`' + token.text + '`';
      case 'br': return token.src;
      case 'link': return `[${inlineSource(token.children)}](${token.href})`;
      default: return token.open + inlineSource(token.children) + token.close;
    }
  }).join('');
}

function visibleText(tokens: Inline[]): string {
  return tokens.map((token) => {
    switch (token.t) {
      case 'text': case 'code': return token.text;
      case 'br': return '\n';
      default: return visibleText(token.children);
    }
  }).join('');
}

export function plainText(text: string): string {
  return visibleText(parseInline(text));
}

export function isNumberCell(visible: string): boolean {
  return /^\(?\s*(?:[+\-−–±~≈<>≤≥]\s*)?(?:[$€£¥]\s*)?\d/u.test(visible);
}

export function isPlaceholder(visible: string): boolean {
  return /^(—|–|-|n\/a)$/i.test(visible);
}

function makeTable(head: string[], delimiters: string[], rows: string[][]): TableBlock {
  let columns = head.length;
  for (const row of rows) columns = Math.max(columns, row.length);
  for (const row of [head, ...rows]) {
    while (row.length < columns) row.push('');
  }

  const numeric = head.map((_, column) => {
    if (column === 0) return false;
    let hasNumber = false;
    for (const row of rows) {
      const visible = plainText(row[column]).trim();
      if (isNumberCell(visible)) hasNumber = true;
      else if (visible !== '' && !isPlaceholder(visible)) return false;
    }
    return hasNumber;
  });
  const align = numeric.map((numberColumn, column): Align => {
    const delimiter = delimiters[column] ?? '';
    if (delimiter.endsWith(':')) return delimiter.startsWith(':') ? 'center' : 'right';
    if (delimiter.startsWith(':')) return 'left';
    return numberColumn ? 'right' : 'left';
  });
  return { kind: 'table', head, rows, align, numeric };
}

export function tableRules(table: TableBlock): CellRules {
  const minCh = table.head.map(() => 0);
  const nowrap: boolean[][] = [];
  const anywhere: boolean[][] = [];
  for (const row of table.rows) {
    const keepOnOneLine: boolean[] = [];
    const wrapAnywhere: boolean[] = [];
    for (let column = 0; column < row.length; column++) {
      const visible = plainText(row[column]).trim();
      const length = [...visible].length;
      const numeric = table.numeric[column];
      if (!numeric && length > 0) minCh[column] = Math.max(minCh[column], length + 1);
      keepOnOneLine.push(numeric && length <= 16);
      wrapAnywhere.push(!numeric && /\S{25,}/u.test(visible));
    }
    nowrap.push(keepOnOneLine);
    anywhere.push(wrapAnywhere);
  }
  return { minCh, nowrap, anywhere };
}
