import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, hoverTooltip, keymap, placeholder as cmPlaceholder } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { type Completion, type CompletionContext } from '@codemirror/autocomplete';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { json } from '@codemirror/lang-json';
import { sql } from '@codemirror/lang-sql';
import { oneDark } from '@codemirror/theme-one-dark';
import type { ResolvedThemeTokens } from '@api-ops/shared';
import { useTheme } from '../theme/ThemeProvider';

export type EditorLanguage = 'javascript' | 'python' | 'json' | 'sql';

export interface SyntaxEditorHandle {
  insertAtCursor: (text: string) => void;
  focus: () => void;
}

interface SyntaxEditorProps {
  value: string;
  onChange: (value: string) => void;
  language: EditorLanguage;
  readOnly?: boolean;
  height?: string;
  minHeight?: string;
  placeholder?: string;
  completions?: Completion[];
  /** Hover docs keyed by dotted identifier (e.g. `sdk.date.parse`); shown when hovering that word. */
  hoverDocs?: Record<string, string>;
  onRunShortcut?: () => void;
  className?: string;
}

function getLanguageExtension(lang: EditorLanguage): Extension {
  switch (lang) {
    case 'python':
      return python();
    case 'json':
      return json();
    case 'sql':
      return sql();
    case 'javascript':
    default:
      return javascript({ jsx: false, typescript: false });
  }
}

const lightHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.moduleKeyword], color: '#7c3aed', fontWeight: '500' },
  { tag: [t.name, t.deleted, t.character, t.macroName], color: '#0f172a' },
  { tag: [t.propertyName], color: '#0369a1' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: '#2563eb' },
  { tag: [t.color, t.constant(t.name), t.standard(t.name)], color: '#b45309' },
  { tag: [t.definition(t.name), t.separator], color: '#0f172a' },
  { tag: [t.typeName, t.className, t.changed, t.annotation, t.self, t.namespace], color: '#0f766e' },
  { tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom], color: '#b45309' },
  { tag: [t.operator, t.operatorKeyword, t.url, t.escape, t.regexp, t.link, t.special(t.string)], color: '#0e7490' },
  { tag: [t.meta, t.comment], color: '#64748b', fontStyle: 'italic' },
  { tag: [t.strong], fontWeight: 'bold' },
  { tag: [t.emphasis], fontStyle: 'italic' },
  { tag: [t.strikethrough], textDecoration: 'line-through' },
  { tag: [t.string, t.inserted], color: '#047857' },
  { tag: [t.invalid], color: '#dc2626' },
]);

function getSyntaxExtension(dark: boolean): Extension {
  return dark ? oneDark : syntaxHighlighting(lightHighlightStyle);
}

function buildCustomTheme(
  editor: ResolvedThemeTokens['editor'],
  height?: string,
  minHeight?: string
): Extension {
  return EditorView.theme(
    {
      '&': {
        backgroundColor: editor.bg,
        color: editor.text,
        fontSize: '12.5px',
        height: height ?? '100%',
        minHeight: minHeight ?? '140px',
        fontFamily:
          '"JetBrains Mono", "Fira Code", "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      },
      '.cm-scroller': {
        overflow: 'auto',
        lineHeight: '1.6',
      },
      '.cm-content': {
        padding: '10px 0',
        caretColor: editor.caret,
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: editor.caret,
      },
      '.cm-gutters': {
        backgroundColor: editor.gutterBg,
        color: editor.mutedText,
        borderRight: `1px solid ${editor.border}`,
        minWidth: '38px',
      },
      '.cm-activeLineGutter': {
        backgroundColor: editor.border,
        color: editor.text,
      },
      '.cm-activeLine': {
        backgroundColor: editor.activeLine,
      },
      '&.cm-focused .cm-selectionBackground, ::selection': {
        backgroundColor: editor.selection,
      },
      '.cm-tooltip': {
        backgroundColor: editor.tooltipBg,
        border: `1px solid ${editor.tooltipBorder}`,
        color: editor.text,
      },
      '.cm-tooltip-autocomplete': {
        backgroundColor: editor.tooltipBg,
        border: `1px solid ${editor.tooltipBorder}`,
        borderRadius: '8px',
        overflow: 'hidden',
      },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        backgroundColor: editor.accent,
        color: '#ffffff',
      },
      '.cm-sdk-hover': {
        maxWidth: '460px',
        whiteSpace: 'pre-wrap',
        padding: '8px 10px',
        fontSize: '11.5px',
        lineHeight: '1.5',
        color: editor.text,
        backgroundColor: editor.tooltipBg,
        border: `1px solid ${editor.tooltipBorder}`,
        borderRadius: '8px',
      },
    },
    { dark: editor.dark }
  );
}

export const SyntaxEditor = forwardRef<SyntaxEditorHandle, SyntaxEditorProps>(function SyntaxEditor(
  {
    value,
    onChange,
    language,
    readOnly = false,
    height,
    minHeight,
    placeholder,
    completions = [],
    hoverDocs,
    onRunShortcut,
    className = '',
  },
  ref
) {
  const { tokens } = useTheme();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRunShortcut);
  const completionsRef = useRef(completions);
  const hoverDocsRef = useRef(hoverDocs);

  onChangeRef.current = onChange;
  onRunRef.current = onRunShortcut;
  completionsRef.current = completions;
  hoverDocsRef.current = hoverDocs;

  const langCompartment = useRef(new Compartment());
  const readOnlyCompartment = useRef(new Compartment());
  const syntaxCompartment = useRef(new Compartment());
  const themeCompartment = useRef(new Compartment());

  useImperativeHandle(ref, () => ({
    insertAtCursor(text: string) {
      const view = viewRef.current;
      if (!view) return;
      const sel = view.state.selection.main;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
      });
      view.focus();
    },
    focus() {
      viewRef.current?.focus();
    },
  }));

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const workflowCompletionSource = (ctx: CompletionContext) => {
      const list = completionsRef.current;
      if (!list || list.length === 0) return null;

      // Support `{{...` template autocomplete (e.g. inside HTTP JSON Template editor)
      const braceWord = ctx.matchBefore(/\{\{[^}\n]*/);
      if (braceWord) {
        return {
          from: braceWord.from,
          options: list,
          validFor: /^\{\{[^}\n]*\}?\}?$/,
        };
      }

      const word = ctx.matchBefore(/[\w.$]+/);
      if (!word || (word.from === word.to && !ctx.explicit)) return null;
      return {
        from: word.from,
        options: list,
        validFor: /^[\w.$]*$/,
      };
    };

    const docsHover = hoverTooltip((view, pos) => {
      const docs = hoverDocsRef.current;
      if (!docs) return null;
      const line = view.state.doc.lineAt(pos);
      const offset = pos - line.from;
      const re = /[\w$]+(?:\.[\w$]+)*/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line.text))) {
        const start = m.index;
        const end = start + m[0].length;
        if (offset < start || offset > end) continue;
        // Hovering `date` in `sdk.date.parse` shows `sdk.date` docs; hovering `parse` shows the function.
        const parts = m[0].split('.');
        let acc = 0;
        let key = '';
        for (const part of parts) {
          key = key ? `${key}.${part}` : part;
          acc += (acc ? 1 : 0) + part.length;
          if (start + acc >= offset) break;
        }
        const doc = docs[key];
        if (!doc) return null;
        return {
          pos: start,
          end,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.className = 'cm-sdk-hover';
            dom.textContent = doc;
            return { dom };
          },
        };
      }
      return null;
    });

    const runKeymap = Prec.highest(
      keymap.of([
        {
          key: 'Mod-Enter',
          run: () => {
            if (onRunRef.current) {
              onRunRef.current();
              return true;
            }
            return false;
          },
        },
      ])
    );

    const state = EditorState.create({
      doc: value,
      extensions: [
        basicSetup,
        runKeymap,
        keymap.of([indentWithTab]),
        langCompartment.current.of(getLanguageExtension(language)),
        readOnlyCompartment.current.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        syntaxCompartment.current.of(getSyntaxExtension(tokens.editor.dark)),
        themeCompartment.current.of(buildCustomTheme(tokens.editor, height, minHeight)),
        EditorState.languageData.of(() => [{ autocomplete: workflowCompletionSource }]),
        docsHover,
        ...(placeholder ? [cmPlaceholder(placeholder)] : []),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Mount once; updates handled via compartments & doc sync below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync external value changes (e.g. snippet load, language template swap)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value !== current) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  // Reconfigure language dynamically
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: langCompartment.current.reconfigure(getLanguageExtension(language)),
    });
  }, [language]);

  // Reconfigure readOnly dynamically
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartment.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  // Reconfigure theme & syntax highlighting live without remounting editor
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        syntaxCompartment.current.reconfigure(getSyntaxExtension(tokens.editor.dark)),
        themeCompartment.current.reconfigure(buildCustomTheme(tokens.editor, height, minHeight)),
      ],
    });
  }, [tokens.editor, height, minHeight]);

  return (
    <div
      ref={hostRef}
      className={`overflow-hidden rounded-xl border border-slate-700/80 bg-[var(--editor-bg)] focus-within:border-indigo-500/80 ${className}`}
    />
  );
});
