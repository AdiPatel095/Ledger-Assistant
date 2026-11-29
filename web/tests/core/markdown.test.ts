import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  inlineSource,
  isNumberCell,
  isPlaceholder,
  parseInline,
  parseMarkdown,
  plainText,
  tableRules,
  type Align,
  type Block,
  type Inline,
} from '../../src/ui/markdown-parse.ts';

const alignmentLetter: Record<Align, string> = { left: 'L', center: 'C', right: 'R' };

function shape(blocks: Block[]): string[] {
  return blocks.map((block) => {
    switch (block.kind) {
      case 'p': return `p:${block.text}`;
      case 'h': return `h${block.level}:${block.text}`;
      case 'li': return block.task
        ? `task:${block.task === 'done' ? 'x' : ' '}:${block.indent}:${block.text}`
        : `li:${block.marker}:${block.indent}:${block.text}`;
      case 'quote': return `quote:${block.text}`;
      case 'code': return `code:${block.language}:${block.code}`;
      case 'hr': return 'hr';
      case 'table': {
        const align = block.align.map((value) => alignmentLetter[value]).join(',');
        const grid = [block.head, ...block.rows].map((row) => row.join('¦')).join('|');
        return `table:${align}|${grid}`;
      }
    }
  });
}

const example = `**In Ledger's base case, that $316M share works out to about $17 per CORL share at the end of 2030.** The stock is around $40.00.

| Step | Amount |
|---|---|
| CORL's 40% share: 40% × (1,700 × 70% − 400) | 316 |
| ÷ 112M shares | **$17.18 per share** |

| Case | Chance | Value at end of 2030 |
|---|---|---|
| Bear: CORL-10 about $1.0B at 65% margin | 30% | $0.63 |
| **Weighted by chance** | | **$24.39** |

**How much the margin assumption matters (base case):**
- Each point of CORL-10 gross margin moves the value about **$0.97 per share**.`;

test('Markdown block shape: example', () => {
  const blocks = parseMarkdown(example, { breaks: true });
  assert.deepEqual(shape(blocks), [
    "p:**In Ledger's base case, that $316M share works out to about $17 per CORL share at the end of 2030.** The stock is around $40.00.",
    "table:L,R|Step¦Amount|CORL's 40% share: 40% × (1,700 × 70% − 400)¦316|÷ 112M shares¦**$17.18 per share**",
    'table:L,R,R|Case¦Chance¦Value at end of 2030|Bear: CORL-10 about $1.0B at 65% margin¦30%¦$0.63|**Weighted by chance**¦¦**$24.39**',
    'p:**How much the margin assumption matters (base case):**',
    'li:•:0:Each point of CORL-10 gross margin moves the value about **$0.97 per share**.',
  ]);

  const [, first, second] = blocks;
  assert.ok(first.kind === 'table' && second.kind === 'table');
  assert.deepEqual(first.align, ['left', 'right']);
  assert.deepEqual(first.numeric, [false, true]);
  assert.deepEqual(second.align, ['left', 'right', 'right']);
  assert.deepEqual(second.numeric, [false, true, true]);
  assert.deepEqual(second.rows[1], ['**Weighted by chance**', '', '**$24.39**']);
});

const hardBreaks = 'one  \ntwo\\\nthree';
const blockFixtures: { name: string; input: string; expected: string[]; checkWithoutBreaks?: boolean }[] = [
  {
    name: 'align',
    input: '| a | b | c | d | e |\n|:--|:-:|--:|---|---|\n| x | 1 | 2 | 3 | n |\n| y | 4 | 5 | 6 | 7 |',
    expected: ['table:L,C,R,R,L|a¦b¦c¦d¦e|x¦1¦2¦3¦n|y¦4¦5¦6¦7'],
  },
  {
    name: 'placeholder',
    input: '| n | p |\n|---|---|\n| 1 | 30% |\n| 2 | |\n| 3 | — |',
    expected: ['table:L,R|n¦p|1¦30%|2¦|3¦—'],
  },
  {
    name: 'after-paragraph',
    input: 'Totals:\n| a | b |\n|---|---|\n| 1 | 2 |',
    expected: ['p:Totals:', 'table:L,R|a¦b|1¦2'],
  },
  {
    name: 'no-delimiter',
    input: '| a | b |\nno delimiter',
    expected: ['p:| a | b |\nno delimiter'],
  },
  {
    name: 'rule-not-delimiter',
    input: 'a | b\n---',
    expected: ['p:a | b', 'hr'],
  },
  {
    name: 'delimiter-without-pipe',
    input: '| a | b |\n:--: --:',
    expected: ['p:| a | b |\n:--: --:'],
  },
  {
    name: 'ragged',
    input: '| a | b |\n|---|---|\n| x \\| y | 2 |\n| short |\n| 1 | 2 | 3 |\nafter',
    expected: ['table:L,R,R|a¦b¦|x | y¦2¦|short¦¦|1¦2¦3', 'p:after'],
  },
  {
    name: 'head-only',
    input: '| a | b |\n|---|--:|',
    expected: ['table:L,R|a¦b'],
  },
  {
    name: 'fenced-table',
    input: '```\n| a | b |\n|---|---|\n```',
    expected: ['code::| a | b |\n|---|---|'],
  },
  {
    name: 'fence-close-tail',
    input: '~~~\nb\n~~~a',
    expected: ['code::b'],
  },
  {
    name: 'table-under-item',
    input: '- item\n  | a | b |\n  |---|---|\n  | 1 | 2 |',
    expected: ['li:•:0:item', 'table:L,R|a¦b|1¦2'],
  },
  { name: 'quote', input: '> a\n> b\n>\n> c', expected: ['quote:a\nb\n\nc'] },
  {
    name: 'tasks',
    input: '- [ ] a\n- [x] b\n1. [ ] c',
    expected: ['task: :0:a', 'task:x:0:b', 'li:1.:0:[ ] c'],
  },
  { name: 'continuation', input: '- a\n  more\nplain', expected: ['li:•:0:a\nmore', 'p:plain'] },
  { name: 'tab-indent', input: '- a\n\t- b', expected: ['li:•:0:a', 'li:•:1:b'] },
  { name: 'hard-breaks', input: hardBreaks, expected: ['p:one\ntwo\nthree'] },
  {
    name: 'existing',
    input: '## Summary\n\n**Bold** and [a link](https://example.com)\n\n- First\n  1. Nested\n\n```swift\nlet value = 340\n```',
    expected: [
      'h2:Summary', 'p:**Bold** and [a link](https://example.com)', 'li:•:0:First', 'li:1.:1:Nested',
      'code:swift:let value = 340',
    ],
    checkWithoutBreaks: true,
  },
  {
    name: 'existing-2',
    input: '# H1\n#### H4\n7. x\n12) y\n* star\n   - deep\n> q\n---\na\nb',
    expected: [
      'h1:H1', 'h4:H4', 'li:7.:0:x', 'li:12.:0:y', 'li:•:0:star', 'li:•:1:deep', 'quote:q', 'hr', 'p:a\nb',
    ],
    checkWithoutBreaks: true,
  },
];

for (const { name, input, expected, checkWithoutBreaks } of blockFixtures) {
  test(`Markdown block shape: ${name}`, () => {
    assert.deepEqual(shape(parseMarkdown(input, { breaks: true })), expected);
    if (checkWithoutBreaks) assert.deepEqual(shape(parseMarkdown(input, { breaks: false })), expected);
  });
}

test('Hard breaks are opt-in', () => {
  assert.deepEqual(parseMarkdown(hardBreaks, { breaks: false }), [{ kind: 'p', text: hardBreaks }]);
});

test('Body cells determine automatic alignment except in the first column', () => {
  const [table] = parseMarkdown('| a | b | c | d |\n|---|---|---|---|\n| 1 | 2 | 3 | N/A |\n| 4 | 5 | other | — |');
  assert.equal(table.kind, 'table');
  assert.deepEqual(table.numeric, [false, true, false, false]);
  assert.deepEqual(table.align, ['left', 'right', 'left', 'left']);
});

test('Number cells recognize a numeric prefix', () => {
  for (const value of ['316', '$17.18 per share', '30%', '−$4.20', '(1,200)', '~$40', '2030-11']) {
    assert.equal(isNumberCell(value), true, value);
  }
  for (const value of ['Bear', '÷ 112M shares', 'Q3 2026']) assert.equal(isNumberCell(value), false, value);
});

test('Placeholders match the whole cell', () => {
  for (const value of ['—', '–', '-', 'N/A']) assert.equal(isPlaceholder(value), true, value);
  for (const value of ['', '— other', 'none']) assert.equal(isPlaceholder(value), false, value);
});

test('Table rules use the visible values in body cells', () => {
  const [, , table] = parseMarkdown(example);
  assert.equal(table.kind, 'table');
  assert.deepEqual(tableRules(table), {
    minCh: [40, 0, 0],
    nowrap: [[false, true, true], [false, true, true]],
    anywhere: [[false, false, false], [false, false, false]],
  });

  const token = '🙂'.repeat(60);
  const [long] = parseMarkdown(`| label | value | empty |\n|---|---|---|\n| **${token}** | 12345678901234567 | |`);
  assert.equal(long.kind, 'table');
  assert.deepEqual(tableRules(long), {
    minCh: [61, 0, 0],
    nowrap: [[false, false, false]],
    anywhere: [[true, false, false]],
  });
});

function tree(tokens: Inline[]): string {
  return tokens.map((token) => {
    switch (token.t) {
      case 'text': case 'code': return `${token.t}:${token.text}`;
      case 'br': return `br:${token.src}`;
      case 'link': return `link(${token.href})[${tree(token.children)}]`;
      default: return `${token.t}[${tree(token.children)}]`;
    }
  }).join(',');
}

const inlineFixtures: [input: string, expectedTree: string, visible: string][] = [
  ['***a***', 'strongEm[text:a]', 'a'],
  ['**a `b` [c](https://x.y) *d***', 'strong[text:a ,code:b,text: ,link(https://x.y)[text:c],text: ,em[text:d]]', 'a b c d'],
  ['~~a~~', 'del[text:a]', 'a'],
  ['~a~', 'text:~a~', '~a~'],
  ['~$40 to ~$50', 'text:~$40 to ~$50', '~$40 to ~$50'],
  ['2 * 3 * 4', 'text:2 * 3 * 4', '2 * 3 * 4'],
  ['\\*a\\*', 'text:*,text:a,text:*', '*a*'],
  ['\\$5', 'text:$,text:5', '$5'],
  ['a<br>b', 'text:a,br:<br>,text:b', 'a\nb'],
  ['a<BR />b', 'text:a,br:<BR />,text:b', 'a\nb'],
  ['<b>x</b>', 'text:<b>x</b>', '<b>x</b>'],
  ['[x](http://a.b)', 'text:[x](http://a.b)', '[x](http://a.b)'],
  ['[x](javascript:alert(1))', 'text:[x](javascript:alert(1))', '[x](javascript:alert(1))'],
  ['[x](ledger://pair)', 'text:[x](ledger://pair)', '[x](ledger://pair)'],
  ['**a', 'text:**a', '**a'],
  ['`a', 'text:`a', '`a'],
  ['[a', 'text:[a', '[a'],
];

for (const [input, expectedTree, visible] of inlineFixtures) {
  test(`Markdown inline tree: ${input}`, () => {
    const tokens = parseInline(input);
    assert.equal(tree(tokens), expectedTree);
    assert.equal(plainText(input), visible);
    assert.equal(inlineSource(tokens), input);
  });
}

function blockFields(block: Block): string[] {
  switch (block.kind) {
    case 'p': case 'h': case 'quote': return [block.text];
    case 'li': return [block.marker, block.text];
    case 'code': return [block.language, block.code];
    case 'table': return [block.head, ...block.rows].flat();
    case 'hr': return [];
  }
}

for (const unit of ['*', '|', '[', '`', '~', '*a ', '[a](']) {
  test(`Markdown hostile line: ${JSON.stringify(unit)} at 20,000 characters`, (t) => {
    const input = unit.repeat(Math.ceil(20_000 / unit.length)).slice(0, 20_000);
    const parse = () => {
      for (const block of parseMarkdown(input, { breaks: true })) {
        for (const field of blockFields(block)) parseInline(field);
      }
      // An entire line of backticks or tildes has an empty fence payload.
      // Exercise it as inline input too.
      parseInline(input);
    };
    parse();
    const start = performance.now();
    parse();
    const elapsed = performance.now() - start;
    t.diagnostic(`${elapsed.toFixed(2)} ms`);
    assert.ok(elapsed < 100, `parse took ${elapsed.toFixed(2)} ms`);
  });
}

function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000;
  };
}

function withoutFenceClosers(input: string): string {
  let fence: string | undefined;
  return input.split('\n').filter((line) => {
    const trimmed = line.trim(); // The generator has only ASCII spaces within a line.
    if (fence) {
      if (trimmed.startsWith(fence)) {
        fence = undefined;
        return false;
      }
    } else {
      fence = /^(`{3,}|~{3,})(.*)$/.exec(trimmed)?.[1];
    }
    return true;
  }).join('\n');
}

function alphanumerics(text: string): string[] {
  return (text.match(/[A-Za-z0-9]/g) ?? []).sort();
}

test('Markdown round trips and accounts for alphanumerics on 200 seeded strings', () => {
  const random = mulberry32(0x4C4541);
  const alphabet = [...'*_~`|[]()\\<>#-+:!. \nab1x', 'https://', '<br>', '- [ ] '];
  for (let trial = 0; trial < 200; trial++) {
    const length = Math.floor(random() * 201);
    let input = '';
    while (input.length < length) input += alphabet[Math.floor(random() * alphabet.length)];
    input = input.slice(0, length);
    const message = `trial ${trial}, input ${JSON.stringify(input)}`;

    for (const line of input.split('\n')) assert.equal(inlineSource(parseInline(line)), line, message);
    const fields = parseMarkdown(input, { breaks: false }).flatMap((block) => {
      const values = blockFields(block);
      // The alphabet generates lowercase x for a checked task.
      if (block.kind === 'li' && block.task === 'done') values.push('x');
      return values;
    });
    assert.deepEqual(alphanumerics(fields.join('\n')), alphanumerics(withoutFenceClosers(input)), message);
  }
});
