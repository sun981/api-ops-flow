import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, hoverTooltip, keymap, placeholder as cmPlaceholder } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { type Completion, type CompletionContext } from '@codemirror/autocomplete';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { json } from '@codemirror/lang-json';
import { sql } from '@codemirror/lang-sql';
import { oneDark } from '@codemirror/theme-one-dark';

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

function buildCustomTheme(height?: string, minHeight?: string): Extension {
  return EditorView.theme(
    {
      '&': {
        backgroundColor: '#090f1d',
        color: '#e2e8f0',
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
        caretColor: '#818cf8',
      },
      '.cm-gutters': {
        backgroundColor: '#0f172a',
        color: '#64748b',
        borderRight: '1px solid #1e293b',
        minWidth: '38px',
      },
      '.cm-activeLineGutter': {
        backgroundColor: '#1e293b',
        color: '#cbd5e1',
      },
      '.cm-activeLine': {
        backgroundColor: 'rgba(99, 102, 241, 0.08)',
      },
      '&.cm-focused .cm-selectionBackground, ::selection': {
        backgroundColor: 'rgba(99, 102, 241, 0.32)',
      },
      '.cm-tooltip-autocomplete': {
        backgroundColor: '#0f172a',
        border: '1px solid #334155',
        borderRadius: '8px',
        overflow: 'hidden',
      },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        backgroundColor: '#4f46e5',
        color: '#ffffff',
      },
      '.cm-sdk-hover': {
        maxWidth: '460px',
        whiteSpace: 'pre-wrap',
        padding: '8px 10px',
        fontSize: '11.5px',
        lineHeight: '1.5',
        color: '#e2e8f0',
        backgroundColor: '#0f172a',
        border: '1px solid #334155',
        borderRadius: '8px',
      },
    },
    { dark: true }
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
        oneDark,
        runKeymap,
        keymap.of([indentWithTab]),
        langCompartment.current.of(getLanguageExtension(language)),
        readOnlyCompartment.current.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        themeCompartment.current.of(buildCustomTheme(height, minHeight)),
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

  // Reconfigure sizing dynamically
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.current.reconfigure(buildCustomTheme(height, minHeight)),
    });
  }, [height, minHeight]);

  return (
    <div
      ref={hostRef}
      className={`overflow-hidden rounded-xl border border-slate-700/80 bg-[#090f1d] focus-within:border-indigo-500/80 ${className}`}
    />
  );
});
