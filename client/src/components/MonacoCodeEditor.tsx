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
}

export default function MonacoCodeEditor({
  mode,
  language,
  content,
  diffOriginal,
  onChange,
}: MonacoCodeEditorProps) {
  if (mode === 'edit') {
    return (
      <Editor
        height="100%"
        theme="vs-dark"
        language={language}
        value={content}
        onChange={(v) => onChange(v ?? '')}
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
