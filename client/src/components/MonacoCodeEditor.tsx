import * as monaco from 'monaco-editor';
import Editor, { DiffEditor, loader } from '@monaco-editor/react';
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import cssWorker from 'monaco-editor/language/css/css.worker.js?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(_: unknown, label: string) {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};
loader.config({ monaco });

interface MonacoCodeEditorProps {
  mode: 'edit' | 'diff';
  language: string;
  content: string;
  diffOriginal: string;
  onChange: (value: string) => void;
  onSelectionChange?: (sel: { startLine: number; endLine: number; text: string } | null) => void;
}

export default function MonacoCodeEditor({
  mode,
  language,
  content,
  diffOriginal,
  onChange,
  onSelectionChange,
}: MonacoCodeEditorProps) {
  if (mode === 'edit') {
    return (
      <Editor
        height="100%"
        theme="vs-dark"
        language={language}
        value={content}
        onChange={(v) => onChange(v ?? '')}
        onMount={(editor) => {
          editor.onDidChangeCursorSelection(() => {
            if (!onSelectionChange) return;
            const sel = editor.getSelection();
            const model = editor.getModel();
            if (!sel || !model || sel.isEmpty()) {
              onSelectionChange(null);
              return;
            }
            const selectedText = model.getValueInRange(sel);
            if (!selectedText.trim()) {
              onSelectionChange(null);
              return;
            }
            onSelectionChange({
              startLine: sel.startLineNumber,
              endLine: sel.endLineNumber,
              text: selectedText.slice(0, 4000),
            });
          });
        }}
        options={{
          minimap: { enabled: false },
          fontSize: 13,
          scrollBeyondLastLine: false,
          automaticLayout: true,
        }}
      />
    );
  }

  return (
    <DiffEditor
      height="100%"
      theme="vs-dark"
      language={language}
      // The React wrapper normally disposes both models before detaching the diff widget.
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      onMount={(editor) => {
        const models = editor.getModel();
        editor.onDidDispose(() => {
          queueMicrotask(() => {
            models?.original.dispose();
            models?.modified.dispose();
          });
        });
      }}
      original={diffOriginal}
      modified={content}
      options={{
        readOnly: true,
        renderSideBySide: true,
        minimap: { enabled: false },
        fontSize: 13,
        automaticLayout: true,
      }}
    />
  );
}
