import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, BookOpen, MessageSquarePlus, X } from 'lucide-react'
import { editor, type IPosition } from 'monaco-editor/esm/vs/editor/editor.api.js'
import { context, type Document, type Selection } from './model'
import { submitOnEnter } from './submitOnEnter'

export type CommentAnchor = {
  view: editor.IStandaloneCodeEditor
  position: IPosition
  selection: Selection
}
export type CommentProps = {
  doc: Document
  wiki: (selection: Selection) => boolean
  locked: boolean
  send: (question: string, selection: Selection) => boolean
}

export function InlineComment({
  anchor,
  doc,
  locked,
  wiki,
  send,
  dismiss,
}: CommentProps & {
  anchor: CommentAnchor
  dismiss: () => void
}) {
  const { view, position, selection } = anchor
  const [host] = useState(() => document.createElement('div'))
  const input = useRef<HTMLTextAreaElement>(null)
  const [draft, write] = useState('')
  const attachment = context(doc, selection)!
  useLayoutEffect(() => {
    let initial = true
    const widget: editor.IContentWidget = {
      getId: () => 'ask-code.comment',
      getDomNode: () => host,
      getPosition: () => ({
        position,
        preference: [
          editor.ContentWidgetPositionPreference.BELOW,
          editor.ContentWidgetPositionPreference.ABOVE,
        ],
      }),
      afterRender: (placement) => {
        if (initial && placement !== null) {
          initial = false
          input.current?.focus({ preventScroll: true })
        }
      },
    }
    view.addContentWidget(widget)
    return () => view.removeContentWidget(widget)
  }, [view, host, position])

  function close() {
    dismiss()
    view.focus()
  }
  function submit() {
    if (send(draft, selection)) close()
  }
  return createPortal(
    <section
      className="inline-comment"
      aria-label="코드에 질문하기"
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          close()
        }
      }}
    >
      <div className="comment-header">
        <MessageSquarePlus size={15} />
        <span className="clip" title={attachment.label}>
          {attachment.label}
        </span>
        {attachment.truncated && <small>앞 16,000자</small>}
        <button className="icon push" title="댓글 닫기 (Esc)" onClick={close}>
          <X />
        </button>
      </div>
      <textarea
        ref={input}
        rows={2}
        aria-label="코드 댓글"
        placeholder="이 코드에 대해 질문하세요…"
        value={draft}
        onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => submitOnEnter(e, submit)}
      />
      <div className="foot">
        {!doc.hash && !draft && selection.text.trim() ? (
          <button
            className="wiki-action"
            disabled={locked}
            onClick={() => {
              if (wiki(selection)) close()
            }}
          >
            <BookOpen />
            위키 만들기
          </button>
        ) : (
          <span>{locked ? '대화 준비 중 · 채팅 패널을 확인하세요' : 'Shift + Enter 줄바꿈'}</span>
        )}
        <button className="send" title="댓글 보내기" disabled={locked || !draft.trim()} onClick={submit}>
          <ArrowUp />
          보내기
        </button>
      </div>
    </section>,
    host,
  )
}
