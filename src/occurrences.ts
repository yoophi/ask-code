import { editor, type IPosition } from 'monaco-editor/esm/vs/editor/editor.api.js'

const identifier = /^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u
const excluded = /^(comment|string|keyword|number|regexp)(\.|$)/
const options: editor.IModelDecorationOptions = {
  inlineClassName: 'identifier-match',
  minimap: { color: '#008674', position: editor.MinimapPosition.Inline },
  overviewRuler: { color: '#008674', position: editor.OverviewRulerLane.Full },
}

// Read-only models never change. Reuse the language tokenizer's classification across cursor and pointer moves.
export function highlightOccurrences(view: editor.IStandaloneCodeEditor, model: editor.ITextModel) {
  const marks = view.createDecorationsCollection()
  let tokens: ReturnType<typeof editor.tokenize> | undefined
  let pending: number | undefined
  let active = ''

  function inCode({ lineNumber, column }: IPosition) {
    tokens ??= editor.tokenize(model.getValue(), model.getLanguageId())
    const line = tokens[lineNumber - 1]
    // Token offsets are zero-based. A minified line can have thousands of hits.
    let lo = 0
    let hi = line.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (line[mid].offset < column) lo = mid + 1
      else hi = mid
    }
    return lo === 0 || !excluded.test(line[lo - 1].type)
  }

  function wordAt(pos?: IPosition) {
    const hit = pos && model.getWordAtPosition(pos)
    if (!pos || !hit || !identifier.test(hit.word)) return
    if (inCode({ lineNumber: pos.lineNumber, column: hit.startColumn })) return hit
  }

  // An empty Monaco selection is the caret, including when Vim moves it.
  function cursorWord() {
    const s = view.getSelection()
    if (!s || s.startLineNumber !== s.endLineNumber) return
    const hit = wordAt(s.getStartPosition())
    if (!hit) return
    if (s.isEmpty()) {
      // getWordAtPosition can also return the word just before a space or delimiter.
      if (s.startColumn < hit.endColumn || s.startColumn === model.getLineMaxColumn(s.startLineNumber))
        return hit.word
    } else if (s.startColumn >= hit.startColumn && s.endColumn <= hit.endColumn) return hit.word
  }

  function show(hover?: IPosition) {
    window.clearTimeout(pending)
    pending = window.setTimeout(() => {
      const word = wordAt(hover)?.word ?? cursorWord() ?? ''
      if (active === word) return
      active = word
      if (!word) {
        marks.clear()
        return
      }
      const matches = model.findMatches(
        word,
        false,
        false,
        true,
        view.getOption(editor.EditorOption.wordSeparators),
        false,
        20000,
      )
      marks.set(
        matches
          .filter(({ range }) => inCode(range.getStartPosition()))
          .map(({ range }) => ({ range, options })),
      )
    }, 100)
  }
  const move = view.onMouseMove(({ target, event }) => {
    if (event.buttons !== 0 || target.type === editor.MouseTargetType.SCROLLBAR) return
    show(target.type === editor.MouseTargetType.CONTENT_TEXT ? target.position : undefined)
  })
  // A temporary hover must never replace the selection when focus moves to another panel.
  const restore = () => show()
  const leave = view.onMouseLeave(restore)
  const selection = view.onDidChangeCursorSelection(restore)
  const focus = view.onDidFocusEditorText(restore)
  const blur = view.onDidBlurEditorText(restore)
  const language = model.onDidChangeLanguageConfiguration(() => {
    tokens = undefined
  })
  return () => {
    window.clearTimeout(pending)
    move.dispose()
    leave.dispose()
    selection.dispose()
    focus.dispose()
    blur.dispose()
    language.dispose()
    marks.clear()
  }
}
