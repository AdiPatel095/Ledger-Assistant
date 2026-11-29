import type { ReactNode } from '@ledger/view';
import { cx, Icon } from './kit.tsx';
import { parseInline, parseMarkdown, tableRules, type Inline, type TableBlock } from './markdown-parse.ts';

export { parseMarkdown } from './markdown-parse.ts';

function renderInline(tokens: Inline[]): ReactNode[] {
  return tokens.map((token, i) => {
    switch (token.t) {
      case 'text': return token.text;
      case 'code': return <code key={i}>{token.text}</code>;
      case 'br': return <br key={i} />;
      case 'link': return <a key={i} href={token.href} target="_blank" rel="noreferrer noopener">{renderInline(token.children)}</a>;
      case 'em': return <em key={i}>{renderInline(token.children)}</em>;
      case 'strong': return <strong key={i}>{renderInline(token.children)}</strong>;
      case 'strongEm': return <strong key={i}><em>{renderInline(token.children)}</em></strong>;
      case 'del': return <s key={i}>{renderInline(token.children)}</s>;
    }
  });
}

function MarkdownTable({ table }: { table: TableBlock }) {
  const { minCh, nowrap, anywhere } = tableRules(table);
  const styles = table.align.map((textAlign, c) => ({
    textAlign,
    minWidth: minCh[c] > 0 ? `min(${minCh[c]}ch, ${c === 0 ? 7 : 6}rem)` : undefined,
  }));

  return (
    <div className="md__tablewrap">
      <table className="md__table num">
        <thead>
          <tr>
            {table.head.map((cell, c) => (
              <th key={c} scope="col" style={styles[c]}>{renderInline(parseInline(cell))}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (
                <td key={c} style={styles[c]} className={cx(nowrap[r][c] && 'md__nowrap', anywhere[r][c] && 'md__anywhere') || undefined}>
                  {renderInline(parseInline(cell))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** LEA's replies and report text, rendered as React elements. */
export function Markdown({ text, breaks = false }: { text: string; breaks?: boolean }) {
  return (
    <div className={cx('md', breaks && 'md--breaks')}>
      {parseMarkdown(text, { breaks }).map((b, i) => {
        switch (b.kind) {
          case 'p': return <p key={i}>{renderInline(parseInline(b.text))}</p>;
          case 'h': return <p key={i} className={b.level <= 2 ? 'md__h md__h--big title' : 'md__h title'}>{renderInline(parseInline(b.text))}</p>;
          case 'li': return (
            <div key={i} className="md__li" style={{ paddingLeft: `${b.indent * 0.75}rem` }}>
              {b.task ? (
                <span className={`md__marker md__task md__task--${b.task}`} role="img" aria-label={b.task === 'done' ? 'Done' : 'Not done'}>
                  <Icon name={b.task === 'done' ? 'check_box' : 'check_box_outline_blank'} />
                </span>
              ) : (
                <span className="md__marker">{b.marker}</span>
              )}
              <span>{renderInline(parseInline(b.text))}</span>
            </div>
          );
          case 'quote': return <blockquote key={i} className="md__quote">{renderInline(parseInline(b.text))}</blockquote>;
          case 'code': return (
            <pre key={i} className="md__code"><code>{b.code}</code></pre>
          );
          case 'hr': return <hr key={i} className="md__hr" />;
          case 'table': return <MarkdownTable key={i} table={b} />;
        }
      })}
    </div>
  );
}
