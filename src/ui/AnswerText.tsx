import { Fragment, type ReactNode } from 'react'

/** **bold** inside a line. Everything else is plain text: no HTML from the model is ever rendered. */
function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*)/g).map((piece, i) => (piece.startsWith('**') && piece.endsWith('**') && piece.length > 4 ? <strong key={i}>{piece.slice(2, -2)}</strong> : <Fragment key={i}>{piece}</Fragment>))
}

/** A small, safe subset of Markdown: paragraphs, bullet and numbered lists, bold, and ### headings as bold lines. */
export function AnswerText({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  let list: { ordered: boolean; items: string[] } | null = null
  let para: string[] = []
  const flushPara = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{inline(para.join(' '))}</p>)
    para = []
  }
  const flushList = () => {
    if (list) {
      const items = list.items.map((it, i) => <li key={i}>{inline(it)}</li>)
      blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>)
    }
    list = null
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const bullet = /^[-*•]\s+(.*)$/.exec(line)
    const numbered = /^\d+[.)]\s+(.*)$/.exec(line)
    if (bullet || numbered) {
      flushPara()
      const ordered = !!numbered
      if (!list || list.ordered !== ordered) {
        flushList()
        list = { ordered, items: [] }
      }
      list.items.push((bullet ?? numbered)![1])
    } else if (!line) {
      flushPara()
      flushList()
    } else {
      flushList()
      const heading = /^#{1,6}\s+(.*)$/.exec(line)
      if (heading) {
        flushPara()
        blocks.push(<p key={blocks.length}><strong>{heading[1].replace(/\*\*/g, '')}</strong></p>)
      } else {
        para.push(line)
      }
    }
  }
  flushPara()
  flushList()
  return <div className="answer-text">{blocks}</div>
}
