import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import gfm from 'remark-gfm'
import { invoke } from '@tauri-apps/api/core'
import { Expand, Plus, Minus, Scan, Workflow, Network, Download } from 'lucide-react'
import {
  documentLink,
  reference,
  boardDocument,
  mindDocument,
  type Guide,
  type Reference,
} from './model'

let engine: Promise<typeof import('mermaid').default> | undefined
function mermaid() {
  return (engine ??= import('mermaid').then(({ default: m }) => {
    m.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: 'base',
      htmlLabels: false,
      fontFamily: 'Apple SD Gothic Neo, sans-serif',
      themeVariables: {
        primaryColor: '#e2f3ed',
        primaryBorderColor: '#61a295',
        primaryTextColor: '#163e3a',
        lineColor: '#62817d',
        secondaryColor: '#f9e8ca',
        tertiaryColor: '#e8eafa',
      },
      flowchart: { htmlLabels: false, curve: 'basis', padding: 16 },
      maxTextSize: 24000,
      maxEdges: 240,
    })
    return m
  }))
}
let id = 0
// Keep generated SVG out of the application DOM. No links, scripts or handlers on the image.
async function render(source: string) {
  if (source.length > 24000 || /^\s*(?:---|%%\{|click\b)/im.test(source))
    throw Error('unsupported diagram')
  const m = await mermaid()
  // Mermaid measures a temporary SVG in the document before returning the final string.
  const staging = document.createElement('div')
  staging.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none;overflow:hidden'
  document.body.append(staging)
  let svg: string
  try {
    svg = (await m.render('chart' + ++id, source, staging)).svg
  } finally {
    staging.remove()
  }
  const xml = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const elem = xml.documentElement
  if (elem.tagName !== 'svg') throw Error('invalid SVG')
  const [, , w, h] = (elem.getAttribute('viewBox') ?? '').split(/\s+/).map(Number)
  if (w && h) {
    elem.setAttribute('width', String(w))
    elem.setAttribute('height', String(h))
    elem.removeAttribute('style')
  }
  const url =
    'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(elem))
  // Only the app-generated map uses these coordinates. Render each hit area with React.
  const nodes = Array.from(xml.querySelectorAll('g.node')).flatMap((el) => {
    const index = /flowchart-s(\d+)-/.exec(el.id)
    const xy = /translate\(\s*([\d.-]+)[, ]+([\d.-]+)/.exec(el.getAttribute('transform') ?? '')
    if (!index || !xy) return []
    return [{ i: Number(index[1]), x: Number(xy[1]), y: Number(xy[2]) }]
  })
  return { url, nodes, viewBox: elem.getAttribute('viewBox') ?? '', w, h }
}
export function Diagram({
  source,
  expand,
  large = false,
  select,
  pending = false,
}: {
  pending?: boolean
  select?: (i: number) => void
  source: string
  expand?: (src: string) => void
  large?: boolean
}) {
  const [chart, set] = useState<Awaited<ReturnType<typeof render>> | 'error'>()
  const [zoom, scale] = useState(1)
  useEffect(() => {
    if (pending) return
    let live = true
    set(undefined)
    scale(1)
    render(source)
      .then((value) => {
        if (live) set(value)
      })
      .catch(() => {
        if (live) set('error')
      })
    return () => {
      live = false
    }
  }, [source, pending])
  if (pending || !chart)
    return (
      <div className="diagram-pending" role="status">
        <Network />
        그림을 그리는 중…
      </div>
    )
  if (chart === 'error')
    return (
      <details className="fallback" open>
        <summary>다이어그램 원문</summary>
        <pre>{source}</pre>
      </details>
    )
  const { url, nodes, w, h, viewBox } = chart
  if (!large)
    return (
      <button className="preview" title="다이어그램 크게 보기" onClick={() => expand?.(source)}>
        <img src={url} alt="Mermaid 다이어그램" />
        <Expand size={14} />
      </button>
    )
  return (
    <div className="diagram">
      <div className="zoom">
        <button title="축소" onClick={() => scale(Math.max(0.4, zoom - 0.2))}>
          <Minus />
        </button>
        <button title="화면에 맞추기" onClick={() => scale(1)}>
          <Scan />
          {Math.round(zoom * 100)}%
        </button>
        <button title="확대" onClick={() => scale(Math.min(6, zoom + 0.25))}>
          <Plus />
        </button>
      </div>
      <div className="paper">
        <div style={{ width: zoom * 100 + '%', height: zoom * 100 + '%' }}>
          {select ? (
            <svg className="node-map" viewBox={viewBox} aria-label="설명 단계">
              <image
                href={url}
                width={w}
                height={h}
                x={Number(viewBox.split(' ')[0])}
                y={Number(viewBox.split(' ')[1])}
              />
              {nodes.map(({ i, x, y }) => (
                <rect
                  key={i}
                  x={x - 74}
                  y={y - 24}
                  width="148"
                  height="48"
                  rx="24"
                  aria-label={i + 1 + '단계 열기'}
                  role="button"
                  tabIndex={0}
                  onClick={() => select(i)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') select(i)
                  }}
                />
              ))}
            </svg>
          ) : (
            <img src={url} alt="Mermaid 다이어그램" />
          )}
        </div>
      </div>
    </div>
  )
}
export type Actions = { jump: (ref: Reference) => void; expand: (src: string) => void }
type MarkdownProps = Actions & { text: string; streaming?: boolean; file?: string }
const MarkdownContext = createContext<MarkdownProps | null>(null)

// Markdown accepts EOF as a closing fence, even in the middle of a streamed response.
// Check the original span of this block, not the end of the whole message.
function closedFence(block: string) {
  const open = /^[ \t]*(`{3,}|~{3,})/.exec(block)?.[1]
  const close = /(?:\r\n?|\n)[\t >]*(`{3,}|~{3,})[ \t]*$/.exec(block)?.[1]
  return !!open && !!close && close.startsWith(open)
}

// Keep the component types stable so later tokens do not remount completed diagrams.
const components: Components = {
  img: () => null,
  a: function SourceLink({ href, children }) {
    const { jump, file } = useContext(MarkdownContext)!
    const ref = href && (file ? documentLink(file, href) : reference(href))
    return ref ? (
      <button className="ref" onClick={() => jump(ref)}>
        {children}
      </button>
    ) : (
      <span>{children}</span>
    )
  },
  pre: function CodeBlock({ children, node }) {
    const { text, expand, streaming } = useContext(MarkdownContext)!
    const code = node?.children[0]
    if (
      code?.type !== 'element' ||
      code.properties.className?.toString().toLowerCase() !== 'language-mermaid'
    )
      return <pre>{children}</pre>
    const body = code.children[0]
    const pos = node?.position
    const pending = streaming && !closedFence(text.slice(pos?.start.offset, pos?.end.offset))
    return (
      <Diagram
        pending={pending}
        source={body?.type === 'text' ? body.value.trim() : ''}
        expand={expand}
      />
    )
  },
}
export function RichText(props: MarkdownProps) {
  // Keep the Markdown tree stable while other answers stream or an input changes.
  const content = useMemo(
    () => (
      <Markdown remarkPlugins={[gfm]} skipHtml components={components}>
        {props.text}
      </Markdown>
    ),
    [props.text],
  )
  return (
    <div className="markdown">
      <MarkdownContext.Provider value={props}>{content}</MarkdownContext.Provider>
    </div>
  )
}
function label(text: string) {
  return (
    text
      .replace(/[^\p{L}\p{N} ._/-]/gu, ' ')
      .trim()
      .slice(0, 30) || '주제'
  )
}
export function GuideMap({
  guide,
  select,
  index,
}: {
  guide: Guide
  select: (i: number) => void
  index: number
}) {
  const [canvas, change] = useState(false)
  const [status, note] = useState('')
  const lines = guide.steps.map(
    (s, i) =>
      (canvas && i ? 's' + (i - 1) : 'root') +
      (canvas ? ' --> ' : ' --- ') +
      's' +
      i +
      '(["' +
      (i + 1) +
      '. ' +
      label(s.title) +
      '"])',
  )
  const src = [
    'flowchart ' + (canvas ? 'TB' : 'LR'),
    'root(("' + label(guide.title) + '"))',
    ...lines,
    'style root fill:#164d47,color:#fff,stroke:#164d47',
    'style s' + index + ' fill:#ffebbc,stroke:#d39b39,stroke-width:2px',
  ].join('\n')
  async function save() {
    try {
      const ok = await invoke<boolean>('export_map', {
        canvas,
        data: JSON.stringify(canvas ? boardDocument(guide) : mindDocument(guide), null, 2),
      })
      note(ok ? '저장했습니다.' : '')
    } catch (e) {
      note(String(e))
    }
  }
  return (
    <div className="map">
      <div className="modes">
        <button
          aria-pressed={!canvas}
          onClick={() => {
            change(false)
            note('')
          }}
        >
          <Network />
          마인드맵
        </button>
        <button
          aria-pressed={canvas}
          onClick={() => {
            change(true)
            note('')
          }}
        >
          <Workflow />
          노드 캔버스
        </button>
        <button className="push" onClick={save}>
          <Download />
          {canvas ? 'fluffy-canvas' : 'fluffy-mind'}
        </button>
      </div>
      {status && <small className="hint">{status}</small>}
      <Diagram source={src} large select={select} />
      <div className="topics">
        {guide.steps.map((s, i) => (
          <button key={i} aria-pressed={index === i} onClick={() => select(i)}>
            <b>{i + 1}</b>
            {s.title}
          </button>
        ))}
      </div>
    </div>
  )
}
