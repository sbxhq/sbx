import { startCompletion } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { yaml } from "@codemirror/lang-yaml";
import {
  HighlightStyle,
  indentUnit,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { type Diagnostic, lintGutter, setDiagnostics } from "@codemirror/lint";
import { languageServerExtensions, LSPClient } from "@codemirror/lsp-client";
import { Annotation, EditorState, type Extension } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useRef } from "react";

import { cn } from "cn";

const LANGUAGES = {
  yaml: () => yaml(),
  dockerfile: () => StreamLanguage.define(dockerFile),
};

/** CodeMirror in the theme's colors, so it follows light and dark mode. */
const themed = EditorView.theme({
  "&": {
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
    minHeight: "12rem",
    maxHeight: "70vh",
  },
  ".cm-scroller": { overflow: "auto" },
  "&.cm-focused": { outline: "none" },
  ".cm-content": { fontFamily: "var(--font-mono)", caretColor: "var(--foreground)" },
  ".cm-gutters": {
    backgroundColor: "var(--muted)",
    color: "var(--muted-foreground)",
    borderRight: "1px solid var(--border)",
  },
  ".cm-activeLine": { backgroundColor: "color-mix(in oklch, var(--muted) 70%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--foreground)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in oklch, var(--primary) 30%, transparent)",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--popover)",
    color: "var(--popover-foreground)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
  },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-mono)" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--accent-foreground)",
  },
  ".cm-completionInfo": { padding: "0.25rem 0.5rem" },
  // The tooltip's pre-line would turn the newlines between rendered markdown blocks into blank lines.
  ".cm-lsp-documentation": { whiteSpace: "normal" },
  ".cm-completionInfo p, .cm-completionInfo pre": { margin: "0.25rem 0" },
  ".cm-completionInfo hr": {
    margin: "0.5rem 0",
    border: "none",
    borderTop: "1px solid var(--border)",
  },
  // Diagnostics in the theme's colors and in shapes that differ without color: a dot for
  // information, a triangle for a warning, a diamond for an error. Information isn't underlined;
  // its note shows on hover.
  ".cm-lint-marker": { content: "normal", width: "0.6em", height: "0.6em", margin: "0.2em" },
  ".cm-lint-marker-info": { borderRadius: "9999px", backgroundColor: "var(--success)" },
  ".cm-lint-marker-warning": {
    backgroundColor: "var(--warning)",
    clipPath: "polygon(50% 0, 100% 100%, 0 100%)",
  },
  ".cm-lint-marker-error": {
    backgroundColor: "var(--destructive)",
    clipPath: "polygon(50% 0, 100% 50%, 50% 100%, 0 50%)",
  },
  ".cm-lintRange-info": { backgroundImage: "none" },
  ".cm-lintRange-warning": {
    backgroundImage: "none",
    textDecoration: "underline wavy var(--warning)",
  },
  ".cm-lintRange-error": {
    backgroundImage: "none",
    textDecoration: "underline wavy var(--destructive)",
  },
  ".cm-diagnostic-info": { borderLeftColor: "var(--success)" },
  ".cm-diagnostic-warning": { borderLeftColor: "var(--warning)" },
  ".cm-diagnostic-error": { borderLeftColor: "var(--destructive)" },
});

/** Syntax colors from the theme's tokens, readable in light and dark mode. */
const highlighted = HighlightStyle.define([
  {
    tag: [tags.propertyName, tags.keyword, tags.definitionKeyword],
    color: "var(--code-key)",
  },
  { tag: [tags.number, tags.bool, tags.atom, tags.null], color: "var(--chart-4)" },
  { tag: [tags.string, tags.content], color: "var(--foreground)" },
  { tag: [tags.comment, tags.meta], color: "var(--muted-foreground)", fontStyle: "italic" },
  { tag: [tags.punctuation, tags.operator, tags.separator], color: "var(--muted-foreground)" },
]);

/**
 * A language server in a Web Worker, spoken to in LSP. It then gives completion, hover and the
 * editor's diagnostics, in place of `issues`.
 */
export interface CodeEditorLanguageServer {
  readonly start: () => Worker;
  /** The file's URI, as the server sees it. */
  readonly fileUri: string;
}

const sendSettings = (client: LSPClient, settings: unknown) =>
  client.initializing.then(() =>
    client.notification("workspace/didChangeConfiguration", { settings }),
  );

/** LSP messages as the client sends and reads them (JSON text), as structured worker messages. */
const workerTransport = (worker: Worker) => {
  const handlers = new Set<(message: string) => void>();
  worker.addEventListener("message", (event: MessageEvent<unknown>) => {
    const message = JSON.stringify(event.data);
    for (const handler of handlers) handler(message);
  });
  return {
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- a Worker's postMessage has no target origin
    send: (message: string) => worker.postMessage(JSON.parse(message)),
    subscribe: (handler: (message: string) => void) => handlers.add(handler),
    unsubscribe: (handler: (message: string) => void) => handlers.delete(handler),
  };
};

export interface CodeEditorIssue {
  readonly line: number;
  readonly message: string;
}

/** Marks a change that brings in a new `value`: only what the person types is an `onChange`. */
const valueSync = Annotation.define<boolean>();

function CodeEditor({
  value,
  onChange,
  language,
  issues,
  revealedLine,
  languageServer,
  languageServerSettings,
  className,
  ...props
}: {
  value: string;
  onChange: (value: string) => void;
  language: keyof typeof LANGUAGES;
  issues: ReadonlyArray<CodeEditorIssue>;
  languageServer?: CodeEditorLanguageServer | undefined;
  /** Sent to the language server whenever it changes (JSON), as its configuration. */
  languageServerSettings?: unknown;
  /** Moves the cursor to this line and focuses the editor; a new object each time, so the same line can be revealed again. */
  revealedLine?: { readonly line: number } | undefined;
  className?: string;
  "aria-label": string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latestOnChange = useRef(onChange);
  const client = useRef<LSPClient | null>(null);
  const settingsJson = JSON.stringify(languageServerSettings ?? null);
  const latestSettingsJson = useRef(settingsJson);

  useEffect(() => {
    latestOnChange.current = onChange;
  });

  useEffect(() => {
    if (container.current === null) return;
    let languageServerExtension: Extension = [];
    let worker: Worker | undefined;
    let lspClient: LSPClient | undefined;
    if (languageServer !== undefined) {
      worker = languageServer.start();
      lspClient = new LSPClient({ extensions: languageServerExtensions() }).connect(
        workerTransport(worker),
      );
      languageServerExtension = lspClient.plugin(languageServer.fileUri, language);
      void sendSettings(lspClient, JSON.parse(latestSettingsJson.current));
      client.current = lspClient;
    }
    const editorView = new EditorView({
      parent: container.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          history(),
          // Ctrl-Space opens completion already, but macOS keeps it for switching input sources, so
          // Mod-i opens it too, as in VS Code (in place of selecting the enclosing syntax node).
          keymap.of([
            { key: "Mod-i", run: startCompletion },
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          indentUnit.of("  "),
          LANGUAGES[language](),
          syntaxHighlighting(highlighted),
          lintGutter(),
          languageServerExtension,
          themed,
          EditorView.contentAttributes.of({ "aria-label": props["aria-label"] }),
          EditorView.updateListener.of((update) => {
            const fromValue = update.transactions.some((transaction) =>
              transaction.annotation(valueSync),
            );
            if (update.docChanged && !fromValue) {
              latestOnChange.current(update.state.doc.toString());
            }
          }),
        ],
      }),
    });
    view.current = editorView;
    return () => {
      editorView.destroy();
      // Stopped only once it has answered the client's first requests, so none is left to time
      // out (React's StrictMode mounts an editor twice).
      const closeLanguageServer = () => {
        lspClient?.disconnect();
        worker?.terminate();
      };
      void lspClient?.initializing.then(closeLanguageServer, closeLanguageServer);
      view.current = null;
      client.current = null;
    };
    // The editor is made once per language and language server (pass a constant one); `value`
    // reaches it through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recreating it would lose the cursor and history
  }, [language, languageServer]);

  useEffect(() => {
    if (latestSettingsJson.current === settingsJson) return;
    latestSettingsJson.current = settingsJson;
    if (client.current !== null) void sendSettings(client.current, JSON.parse(settingsJson));
  }, [settingsJson]);

  useEffect(() => {
    const editorView = view.current;
    if (editorView === null) return;
    const current = editorView.state.doc.toString();
    if (current === value) return;
    editorView.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      annotations: valueSync.of(true),
    });
  }, [value]);

  useEffect(() => {
    const editorView = view.current;
    // The language server's diagnostics are the editor's then; these would replace them.
    if (editorView === null || languageServer !== undefined) return;
    const { doc } = editorView.state;
    const diagnostics: Array<Diagnostic> = issues.map((issue) => {
      const line = doc.line(Math.min(Math.max(issue.line, 1), doc.lines));
      return { from: line.from, to: line.to, severity: "error", message: issue.message };
    });
    editorView.dispatch(setDiagnostics(editorView.state, diagnostics));
  }, [issues, languageServer]);

  useEffect(() => {
    const editorView = view.current;
    if (editorView === null || revealedLine === undefined) return;
    const { doc } = editorView.state;
    const line = doc.line(Math.min(Math.max(revealedLine.line, 1), doc.lines));
    editorView.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
    editorView.focus();
  }, [revealedLine]);

  return (
    <div
      ref={container}
      data-slot="code-editor"
      className={cn("overflow-hidden rounded-md border text-sm", className)}
    />
  );
}

export { CodeEditor };
