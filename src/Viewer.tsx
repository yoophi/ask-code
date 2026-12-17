import { useEffect, useRef, useState } from 'react'
import { editor, Range, languages, Uri } from 'monaco-editor/esm/vs/editor/editor.api.js'
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController.js'
import 'monaco-editor/esm/vs/editor/contrib/folding/browser/folding.js'
import 'monaco-editor/esm/vs/basic-languages/rust/rust.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/go/go.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/ruby/ruby.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/java/java.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/kotlin/kotlin.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/csharp/csharp.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/swift/swift.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/scala/scala.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/dart/dart.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/php/php.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/lua/lua.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/clojure/clojure.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/sql/sql.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/shell/shell.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/powershell/powershell.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/html/html.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/css/css.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/scss/scss.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/xml/xml.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/ini/ini.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/dockerfile/dockerfile.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/graphql/graphql.contribution.js'
import Worker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import type { ViewerSettings } from './Settings'
import { bindVim } from './vim'
import { highlightOccurrences } from './occurrences'
import type { Selection } from './model'
import { InlineComment, type CommentAnchor, type CommentProps } from './InlineComment'

Object.assign(self, { MonacoEnvironment: { getWorker: () => new Worker() } })
languages.register({ id: 'patch' })
languages.setMonarchTokensProvider('patch', {
  tokenizer: {
    root: [
      [/^@@.*/, 'hunk'],
      [/^\+.*/, 'plus'],
      [/^-.*/, 'minus'],
      [/^diff .*/, 'keyword'],
    ],
  },
})
editor.defineTheme('paper', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'plus', foreground: '147455' },
    { token: 'minus', foreground: 'BC4249' },
    { token: 'hunk', foreground: '4C59AD' },
    { token: 'comment', foreground: '748780' },
    { token: 'keyword', foreground: '8151AA' },
    { token: 'string', foreground: '116D5B' },
    { token: 'identifier', foreground: '263C47' },
    { token: 'type', foreground: '126886' },
    { token: 'number', foreground: 'A44B19' },
    { token: 'delimiter', foreground: '5B6970' },
  ],
  colors: {
    'editor.background': '#fffefa',
    'editorCursor.foreground': '#086456',
    'minimap.background': '#f7f9f5',
    'editor.lineHighlightBackground': '#f3f6f4',
    'editor.selectionBackground': '#acdfd4',
    'editor.inactiveSelectionBackground': '#d4ede7',
    'editorLineNumber.foreground': '#a0aaa8',
  },
})
function excerpt(model: editor.ITextModel, s: Range): Selection {
  return {
    start: s.startLineNumber,
    end:
      s.endColumn === 1 && s.endLineNumber > s.startLineNumber ? s.endLineNumber - 1 : s.endLineNumber,
    text: model.getValueInRange(s),
  }
}

// Monaco detects registered languages by file name or shebang unless explicitly overridden.
function languageFor(path: string, patch?: string) {
  if (patch) return 'patch'
  if (/\.(json|jsonc|jsonl)$/i.test(path)) return 'javascript'
  if (/\.toml$/i.test(path)) return 'ini'
  if (/\.(pyi|pyx)$/i.test(path)) return 'python'
}

export default function Viewer({
  settings,
  doc,
  onSelect,
  ...comment
}: CommentProps & { settings: ViewerSettings; onSelect: (s: Selection | null) => void }) {
  const [anchor, compose] = useState<CommentAnchor | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const instance = useRef<editor.IStandaloneCodeEditor | null>(null)
  useEffect(() => {
    const model = editor.createModel(
      doc.content,
      languageFor(doc.path, doc.hash),
      Uri.from({ scheme: 'inmemory', path: '/' + doc.path }),
    )
    const view = editor.create(ref.current!, {
      model,
      readOnly: true,
      domReadOnly: true,
      theme: 'paper',
      fontSize: 13,
      lineHeight: 23,
      fontFamily: '"SF Mono", Menlo, monospace',
      automaticLayout: true,
      minimap: { enabled: settings.minimap, size: 'fit', maxColumn: 66, renderCharacters: false },
      scrollBeyondLastLine: false,
      renderWhitespace: 'none',
      lineNumbersMinChars: 4,
      padding: { top: 14, bottom: 20 },
      renderLineHighlight: 'none',
      // A pending word-highlighter task rejects on disposal during quick source/preview switches.
      occurrencesHighlight: 'off',
      wordWrap: 'on',
      contextmenu: false,
      scrollbar: { verticalScrollbarSize: 9 },
      overviewRulerLanes: 1,
      selectionHighlight: false,
      stickyScroll: { enabled: false },
      unicodeHighlight: { ambiguousCharacters: false, nonBasicASCII: false },
    })
    instance.current = view
    const clearHighlights = highlightOccurrences(view, model)
    const listen = view.onDidChangeCursorSelection(({ selection: s }) => {
      compose(null)
      onSelect(s.isEmpty() ? null : excerpt(model, s))
    })
    // Only a pointer gesture opens the composer. Revealing a link also changes the selection.
    let gesture: { line?: number; x: number; y: number } | undefined
    const down = view.onMouseDown(({ event, target }) => {
      gesture = undefined
      if (!event.leftButton || target.type === editor.MouseTargetType.CONTENT_WIDGET) return
      compose(null)
      const line =
        target.type === editor.MouseTargetType.GUTTER_LINE_NUMBERS
          ? target.position?.lineNumber
          : undefined
      if (
        line ||
        target.type === editor.MouseTargetType.CONTENT_TEXT ||
        target.type === editor.MouseTargetType.CONTENT_EMPTY
      ) {
        gesture = { line, x: event.posx, y: event.posy }
      }
    })
    const up = view.onMouseUp(({ event, target }) => {
      if (!gesture) return
      const { line, x, y } = gesture
      gesture = undefined
      if (line && target.position?.lineNumber === line) {
        // Monaco normally includes the following newline on a gutter click.
        const range = new Range(line, 1, line, model.getLineMaxColumn(line))
        view.setSelection(range)
        const selection = excerpt(model, range)
        onSelect(selection)
        compose({ view, position: range.getStartPosition(), selection })
        return
      }
      const s = view.getSelection()
      if (!s || s.isEmpty() || (event.posx === x && event.posy === y)) return
      compose({ view, position: s.getPosition(), selection: excerpt(model, s) })
    })
    if (doc.start) {
      const end = Math.min(doc.end ?? doc.start, model.getLineCount())
      view.setSelection(new Range(doc.start, 1, end, model.getLineMaxColumn(end)))
      view.revealRangeInCenter(new Range(doc.start, 1, end, model.getLineMaxColumn(end)))
    }
    return () => {
      instance.current = null
      clearHighlights()
      up.dispose()
      down.dispose()
      listen.dispose()
      view.dispose()
      model.dispose()
    }
  }, [doc, onSelect])
  useEffect(() => {
    const view = instance.current!
    view.updateOptions({ minimap: { enabled: settings.minimap } })
  }, [doc, settings.minimap])
  useEffect(() => {
    const view = instance.current!
    view.updateOptions({
      cursorStyle: settings.vim ? 'block' : 'line',
      renderLineHighlight: settings.vim ? 'all' : 'none',
      renderLineHighlightOnlyWhenFocus: true,
    })
    if (!settings.vim) return
    if (!document.querySelector('dialog[open]')) view.focus()
    return bindVim(view, view.getOption(editor.EditorOption.lineHeight))
  }, [doc, settings.vim])
  return (
    <>
      <div ref={ref} className="viewer" />
      {anchor && <InlineComment {...comment} doc={doc} anchor={anchor} dismiss={() => compose(null)} />}
    </>
  )
}
