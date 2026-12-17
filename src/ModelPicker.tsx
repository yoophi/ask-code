import { useRef } from 'react'
import { ChevronDown } from 'lucide-react'
import type { useChat } from './useChat'

const custom = '__custom__'

export function ModelPicker({
  chat,
  disabled,
  status,
}: {
  chat: ReturnType<typeof useChat>
  disabled: boolean
  status: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const { modelId, models, chooseModel } = chat
  const listed = models.some((model) => model.id === modelId)
  return (
    <>
      <label
        className="status model-picker"
        data-on={chat.connected}
        title={`Codex · ACP · ${status} · ${modelId || '기본 모델'}`}
      >
        <select
          aria-label="ACP 모델"
          disabled={disabled}
          value={modelId}
          onChange={(e) => {
            if (e.target.value !== custom) return chooseModel(e.target.value)
            field.current!.value = modelId
            dialog.current!.showModal()
            field.current!.select()
          }}
        >
          <option value="">Codex 기본값</option>
          {models.map(({ id, label }) => (
            <option key={id} value={id}>
              {label || id}
            </option>
          ))}
          {modelId && !listed && <option value={modelId}>{modelId}</option>}
          <option value={custom}>모델 ID 직접 입력…</option>
        </select>
        <ChevronDown aria-hidden size={14} />
      </label>
      <dialog ref={dialog} className="model-dialog" aria-label="ACP 모델 직접 입력">
        <form
          method="dialog"
          onSubmit={(e) => {
            e.preventDefault()
            const id = field.current!.value.trim()
            if (disabled || !id || id === custom) return
            chooseModel(id === 'providerDefault' ? '' : id)
            dialog.current!.close()
          }}
        >
          <label>
            Codex 모델 ID
            <input ref={field} required maxLength={200} pattern=".*\S.*" autoComplete="off" />
          </label>
          <p>ACP에서 지원하는 모델 ID를 입력하세요. 적용 여부는 다음 질문을 보낼 때 확인합니다.</p>
          <div className="settings-end">
            <button type="button" onClick={() => dialog.current!.close()}>
              취소
            </button>
            <button className="primary" disabled={disabled}>
              선택
            </button>
          </div>
        </form>
      </dialog>
    </>
  )
}
