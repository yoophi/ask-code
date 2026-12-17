import type { KeyboardEvent } from 'react'

// Enter confirms a Korean IME composition before it can submit a question.
export function submitOnEnter(event: KeyboardEvent<HTMLTextAreaElement>, submit: () => void) {
  if (
    event.key === 'Enter' &&
    !event.shiftKey &&
    !event.nativeEvent.isComposing &&
    event.nativeEvent.keyCode !== 229
  ) {
    event.preventDefault()
    submit()
  }
}
