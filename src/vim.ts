import type { editor, Position } from 'monaco-editor/esm/vs/editor/editor.api.js'

type Move = (key: string, count: number | undefined) => boolean

// Handle the movement subset only. Do not intercept text entry in any editor widgets.
function bindKeys(element: HTMLElement, focused: () => boolean, move: Move) {
  let count: number | undefined
  let prefix = ''
  function reset() {
    count = undefined
    prefix = ''
  }
  function keydown(event: KeyboardEvent) {
    if (
      !focused() ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.metaKey ||
      event.altKey
    )
      return reset()
    if (event.key === 'Shift' || event.key === 'Control') return
    const key = event.ctrlKey ? 'Ctrl+' + event.key : event.key
    if (!prefix && /^[0-9]$/.test(key) && (key !== '0' || count)) {
      count = Math.min(1000000, (count ?? 0) * 10 + Number(key))
    } else if (key === 'g' && !prefix) {
      prefix = key
    } else {
      const handled = move(prefix + key, count)
      reset()
      if (!handled) return
    }
    event.preventDefault()
    event.stopPropagation()
  }
  element.addEventListener('keydown', keydown, true)
  element.addEventListener('focusout', reset)
  element.addEventListener('pointerdown', reset, true)
  return () => {
    element.removeEventListener('keydown', keydown, true)
    element.removeEventListener('focusout', reset)
    element.removeEventListener('pointerdown', reset, true)
  }
}

export function bindVim(view: editor.IStandaloneCodeEditor, lineHeight: number) {
  const model = view.getModel()!
  const direction: Record<string, string> = { h: 'left', j: 'down', k: 'up', l: 'right' }
  const arrows: Record<string, string> = {
    ArrowLeft: 'h',
    ArrowRight: 'l',
    ArrowUp: 'k',
    ArrowDown: 'j',
  }
  let visual: { anchor: Position; head: Position } | undefined

  // Monaco ranges end just past the last selected character. Vim includes both endpoints.
  function after(p: Position) {
    const code = model.getLineContent(p.lineNumber).codePointAt(p.column - 1)
    return code === undefined ? p : p.delta(0, code > 0xffff ? 2 : 1)
  }
  function select(anchor: Position, head: Position) {
    const backwards = head.isBefore(anchor)
    const start = backwards ? after(anchor) : anchor
    const end = backwards ? head : after(head)
    view.setSelection({
      selectionStartLineNumber: start.lineNumber,
      selectionStartColumn: start.column,
      positionLineNumber: end.lineNumber,
      positionColumn: end.column,
    })
    visual = { anchor, head }
  }
  const change = view.onDidChangeCursorSelection(() => {
    visual = undefined
  })
  const move: Move = (key, count) => {
    const { lineNumber, column } = view.getPosition()!
    const jump = (line: number, col?: number) => {
      const target = Math.max(1, Math.min(line, model.getLineCount()))
      view.setPosition({
        lineNumber: target,
        column: col ?? (model.getLineFirstNonWhitespaceColumn(target) || 1),
      })
      view.revealPositionInCenterIfOutsideViewport(view.getPosition()!)
    }
    if (key in direction) {
      const last = model.getLineMaxColumn(lineNumber)
      const limit =
        key === 'h' ? column - 1 : key === 'l' ? Math.max(0, last - 1 - column) : model.getLineCount()
      const value = Math.min(count ?? 1, limit)
      if (value) view.trigger('vim', 'cursorMove', { to: direction[key], value })
    } else if (key === 'gg' || key === 'G') {
      jump(count ?? (key === 'gg' ? 1 : model.getLineCount()))
    } else if (key === '0' || key === '^' || key === '$') {
      jump(
        lineNumber,
        key === '0' ? 1 : key === '$' ? Math.max(1, model.getLineMaxColumn(lineNumber) - 1) : undefined,
      )
    } else if (key === 'w' || key === 'b') {
      view.trigger('vim', key === 'w' ? 'cursorWordStartRight' : 'cursorWordStartLeft', {})
    } else if (key === 'Ctrl+d' || key === 'Ctrl+u') {
      const half = Math.max(1, Math.floor(view.getLayoutInfo().height / lineHeight / 2))
      const down = key === 'Ctrl+d'
      const lines = count ?? half
      const top = view.getScrollTop()
      view.trigger('vim', 'cursorMove', {
        to: down ? 'down' : 'up',
        by: 'wrappedLine',
        value: lines,
      })
      view.setScrollTop(top + (down ? lines : -lines) * lineHeight)
      view.revealPosition(view.getPosition()!)
    } else if (key === '/' || key === 'n' || key === 'N') {
      view.trigger(
        'vim',
        key === '/'
          ? 'actions.find'
          : key === 'n'
            ? 'editor.action.nextMatchFindAction'
            : 'editor.action.previousMatchFindAction',
        {},
      )
    } else return false
    return true
  }
  const unbind = bindKeys(
    view.getDomNode()!,
    () => view.hasTextFocus() && !!document.activeElement?.matches('.inputarea, .native-edit-context'),
    (key, count) => {
      if (key === 'v' || (visual && key === 'Escape')) {
        if (visual) {
          view.setPosition(visual.head)
          visual = undefined
        } else {
          const cursor = view.getPosition()!
          select(cursor, cursor)
        }
        return true
      }
      if (!visual) return move(key, count)
      key = arrows[key] ?? key
      if (!(key in direction) && !['w', 'b', 'gg', 'G', '0', '^', '$', 'Ctrl+d', 'Ctrl+u'].includes(key))
        return move(key, count)
      const { anchor, head } = visual
      // Run the same motions from the inclusive endpoint, even when crossing the anchor.
      view.setPosition(head)
      if (key === 'w') {
        // A second w starts past the previous word's final character.
        if (anchor.isBefore(head)) view.setPosition(after(head))
        view.trigger('vim', 'cursorWordEndRight', {})
        const end = view.getPosition()!
        select(anchor, end.column > 1 ? end.delta(0, -1) : end)
      } else {
        move(key, count)
        select(anchor, view.getPosition()!)
      }
      return true
    },
  )
  return () => {
    unbind()
    change.dispose()
  }
}

export function bindPreviewKeys(element: HTMLElement) {
  if (!document.querySelector('dialog[open]')) element.focus({ preventScroll: true })
  return bindKeys(
    element,
    () => document.activeElement === element,
    (key, count) => {
      if (key === 'gg' || key === 'G') element.scrollTop = key === 'gg' ? 0 : element.scrollHeight
      else if (key === 'j' || key === 'k') element.scrollBy(0, (count ?? 1) * (key === 'j' ? 28 : -28))
      else if (key === 'Ctrl+d' || key === 'Ctrl+u')
        element.scrollBy(0, element.clientHeight * (key === 'Ctrl+d' ? 0.5 : -0.5))
      else return false
      return true
    },
  )
}
