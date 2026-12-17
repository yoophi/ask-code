import { useEffect, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Settings, X } from 'lucide-react'

const key = 'ask-code.viewer-settings'
export type ViewerSettings = { vim: boolean; minimap: boolean }
export function readSettings(): ViewerSettings {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? '{}')
    return { vim: data.vim === true, minimap: data.minimap !== false }
  } catch {
    return { vim: false, minimap: true }
  }
}

const shortcuts = [
  ['h j k l', '왼쪽 · 아래 · 위 · 오른쪽'],
  ['v → ↓ ↑ ←', '문자 선택 · 방향키나 h j k l로 확장'],
  ['vw Esc', '단어 선택 · 선택 종료'],
  ['w b', '다음 단어 · 이전 단어'],
  ['0 ^ $', '줄 시작 · 첫 글자 · 줄 끝'],
  ['gg G', '파일 처음 · 끝'],
  ['5j 42G', '5줄 아래 · 42번째 줄'],
  ['Ctrl+D Ctrl+U', '반 화면 아래 · 위'],
  ['/ n N', '찾기 · 다음 결과 · 이전 결과'],
]

export function SettingsButton({
  settings,
  change,
}: {
  settings: ViewerSettings
  change: (next: ViewerSettings) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [volatile, warn] = useState(false)
  function open() {
    if (!dialog.current?.open) dialog.current?.showModal()
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === ',') {
        e.preventDefault()
        e.stopPropagation()
        open()
      }
    }
    window.addEventListener('keydown', shortcut, true)
    const off = isTauri() ? listen('open-settings', open) : undefined
    return () => {
      window.removeEventListener('keydown', shortcut, true)
      void off?.then((dispose) => dispose())
    }
  }, [])
  function toggle(name: keyof ViewerSettings) {
    const next = { ...settings, [name]: !settings[name] }
    change(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
      warn(false)
    } catch {
      warn(true)
    }
  }
  return (
    <>
      <button
        className="icon"
        aria-label="설정"
        title="설정 (⌘,)"
        aria-haspopup="dialog"
        aria-keyshortcuts="Meta+,"
        onClick={open}
      >
        <Settings />
      </button>
      <dialog ref={dialog} className="settings" aria-labelledby="settings-title">
        <form method="dialog">
          <div className="settings-title">
            <h2 id="settings-title">설정</h2>
            <button className="icon push" aria-label="설정 닫기">
              <X />
            </button>
          </div>
          <h3>파일 뷰어</h3>
          <label>
            <span>
              <b>Vim 키 이동</b>
              <small>기존 방향키와 함께 사용할 수 있습니다.</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="Vim 키 이동"
              checked={settings.vim}
              onChange={() => toggle('vim')}
            />
          </label>
          <dl>
            {shortcuts.map(([keys, description]) => (
              <div key={keys}>
                <dt>
                  {keys.split(' ').map((k) => (
                    <kbd key={k}>{k}</kbd>
                  ))}
                </dt>
                <dd>{description}</dd>
              </div>
            ))}
          </dl>
          <label>
            <span>
              <b>미니맵 표시</b>
              <small>커서, 선택 또는 마우스로 가리킨 변수의 위치를 표시합니다.</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="미니맵 표시"
              checked={settings.minimap}
              onChange={() => toggle('minimap')}
            />
          </label>
          <div className="settings-end">
            <small>
              {volatile
                ? '설정을 저장하지 못해 이번 실행에만 적용됩니다.'
                : '변경 사항은 이 기기에 자동으로 저장됩니다.'}
            </small>
            <button className="primary">완료</button>
          </div>
        </form>
      </dialog>
    </>
  )
}
