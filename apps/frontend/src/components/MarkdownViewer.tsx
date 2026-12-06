import React, { useState } from 'react';
import { Check, CheckSquare, Copy, Square } from 'lucide-react';

function renderInline(text: string, compact = false): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Matches `code`, **bold**, ~~strike~~, *italic*, [label](url)
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className={`rounded bg-slate-800/90 font-mono text-sky-300 border border-slate-700/70 ${
            compact ? 'px-1 py-0 text-[10px]' : 'px-1.5 py-0.5 text-[11.5px]'
          }`}
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-slate-100">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('~~')) {
      nodes.push(
        <del key={key++} className="line-through text-slate-500">
          {token.slice(2, -2)}
        </del>
      );
    } else if (token.startsWith('*')) {
      nodes.push(
        <em key={key++} className="italic text-slate-200">
          {token.slice(1, -1)}
        </em>
      );
    } else if (match[2] && match[3]) {
      nodes.push(
        <a
          key={key++}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="text-indigo-400 underline decoration-indigo-500/40 hover:text-indigo-300"
        >
          {match[2]}
        </a>
      );
    }
    lastIdx = regex.lastIndex;
  }
  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

function CodeBlock({
  lang,
  code,
  compact = false,
}: {
  lang: string;
  code: string;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div
      className={`${compact ? 'my-1.5' : 'my-2.5'} overflow-hidden rounded-lg border border-slate-800 bg-[var(--surface-code)]`}
    >
      {!compact && (
        <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/70 px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-slate-400">
          <span>{lang || 'text'}</span>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(code);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}
      <pre
        className={`overflow-x-auto font-mono leading-relaxed text-slate-200 ${
          compact ? 'p-2 text-[10px]' : 'p-3 text-xs'
        }`}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownViewer({
  content,
  className = '',
  emptyText = 'ยังไม่มีบันทึกเพิ่มเติม',
  compact = false,
}: {
  content: string;
  className?: string;
  emptyText?: string;
  compact?: boolean;
}) {
  const trimmed = (content ?? '').trim();
  if (!trimmed) {
    return (
      <p className={`${compact ? 'text-[10.5px]' : 'text-xs'} italic text-slate-500 ${className}`}>
        {emptyText}
      </p>
    );
  }

  const textSize = compact ? 'text-[11px] leading-snug' : 'text-xs leading-relaxed';
  const lines = trimmed.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let k = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(<CodeBlock key={k++} lang={lang} code={codeLines.join('\n')} compact={compact} />);
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      blocks.push(<hr key={k++} className={compact ? 'my-1.5 border-slate-800' : 'my-3 border-slate-800'} />);
      i++;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const cls = compact
        ? level <= 2
          ? 'mt-1.5 mb-0.5 text-[11.5px] font-bold text-slate-100'
          : 'mt-1 mb-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-indigo-300'
        : level === 1
          ? 'mt-3 mb-2 text-base font-bold text-slate-100 border-b border-slate-800 pb-1'
          : level === 2
            ? 'mt-3 mb-1.5 text-sm font-semibold text-slate-100'
            : 'mt-2.5 mb-1 text-xs font-semibold uppercase tracking-wide text-indigo-300';
      blocks.push(
        <div key={k++} className={cls}>
          {renderInline(text, compact)}
        </div>
      );
      i++;
      continue;
    }

    // Blockquote
    if (line.trim().startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote
          key={k++}
          className={`${compact ? 'my-1 px-2 py-1' : 'my-2 px-3 py-2'} rounded-r-lg border-l-2 border-indigo-400/70 bg-indigo-500/10 ${textSize} text-slate-200 space-y-0.5`}
        >
          {quoteLines.map((ql, idx) => (
            <p key={idx}>{renderInline(ql, compact)}</p>
          ))}
        </blockquote>
      );
      continue;
    }

    // Markdown table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]+\s*$/.test(lines[i + 1])
    ) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseCells(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        bodyRows.push(parseCells(lines[i]));
        i++;
      }
      blocks.push(
        <div key={k++} className={`${compact ? 'my-1.5' : 'my-2.5'} overflow-x-auto rounded-lg border border-slate-800`}>
          <table className={`w-full text-left ${compact ? 'text-[10.5px]' : 'text-xs'}`}>
            <thead className="bg-slate-900/80 text-slate-300">
              <tr>
                {headers.map((h, idx) => (
                  <th
                    key={idx}
                    className={`border-b border-slate-800 font-semibold ${compact ? 'px-2 py-1' : 'px-3 py-1.5'}`}
                  >
                    {renderInline(h, compact)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-slate-300">
              {bodyRows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-slate-900/40">
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className={compact ? 'px-2 py-1' : 'px-3 py-1.5'}>
                      {renderInline(cell, compact)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Task Checklist (- [ ] / - [x])
    if (/^\s*[-*+]\s+\[([ xX])\]\s+/.test(line)) {
      const checks: Array<{ done: boolean; text: string }> = [];
      while (i < lines.length && /^\s*[-*+]\s+\[([ xX])\]\s+/.test(lines[i])) {
        const m = lines[i].match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/)!;
        checks.push({ done: m[1].toLowerCase() === 'x', text: m[2] });
        i++;
      }
      blocks.push(
        <ul key={k++} className={`${compact ? 'my-1 space-y-0.5' : 'my-1.5 space-y-1'} ${textSize} text-slate-300`}>
          {checks.map((item, idx) => (
            <li key={idx} className="flex items-start gap-1.5">
              {item.done ? (
                <CheckSquare className="mt-0.5 h-3 w-3 shrink-0 text-emerald-400" />
              ) : (
                <Square className="mt-0.5 h-3 w-3 shrink-0 text-slate-500" />
              )}
              <span className={item.done ? 'line-through text-slate-500' : ''}>
                {renderInline(item.text, compact)}
              </span>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (
        i < lines.length &&
        /^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*[-*+]\s+\[([ xX])\]\s+/.test(lines[i])
      ) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul
          key={k++}
          className={`${compact ? 'my-0.5 space-y-0.5 pl-4' : 'my-1.5 space-y-1 pl-5'} list-disc ${textSize} text-slate-300`}
        >
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, compact)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol
          key={k++}
          className={`${compact ? 'my-0.5 space-y-0.5 pl-4' : 'my-1.5 space-y-1 pl-5'} list-decimal ${textSize} text-slate-300`}
        >
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, compact)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('>') &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={k++} className={`${compact ? 'my-0.5' : 'my-1.5'} ${textSize} text-slate-200 whitespace-pre-wrap`}>
        {renderInline(paraLines.join('\n'), compact)}
      </p>
    );
  }

  return <div className={compact ? 'space-y-0.5' : 'space-y-1'}>{blocks}</div>;
}
