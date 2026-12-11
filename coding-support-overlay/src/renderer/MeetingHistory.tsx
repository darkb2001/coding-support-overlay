import { memo, useCallback, useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'

interface MeetingSummary {
  id: string
  title: string
  createdAt: number
  utterances: number
  answers?: number
  hasMarkdown: boolean
}

interface Utterance {
  speaker: string
  text: string
  ts: number
}

interface MeetingAnswer {
  question?: string
  reply: string
  model?: string
  kind: string
  ts: number
}

// Memoized: the parent re-renders on every live audio-level tick while recording.
export default memo(MeetingHistory)

function MeetingHistory({ onClose, currentMeetingId }: { onClose: () => void; currentMeetingId?: string }) {
  const [items, setItems] = useState<MeetingSummary[]>([])
  const [open, setOpen] = useState<{ id: string; utterances: Utterance[]; answers: MeetingAnswer[] } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const list = await window.api.meeting.history()
      setItems(Array.isArray(list) ? list : [])
    } catch {
      setError('Không tải được lịch sử cuộc họp.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const openMeeting = useCallback(async (id: string) => {
    setError(null)
    try {
      const data = await window.api.meeting.read(id)
      if (data) setOpen({ id, utterances: data.utterances, answers: data.answers ?? [] })
      else setError('Không đọc được cuộc họp đã chọn.')
    } catch {
      setError('Không đọc được cuộc họp đã chọn.')
    }
  }, [])

  const remove = useCallback(async (id: string) => {
    setError(null)
    try {
      const ok = await window.api.meeting.remove(id)
      if (!ok) {
        setError('Không xoá được cuộc họp. Cuộc họp đang chạy hoặc file đang bị khoá.')
        return
      }
      setOpen((cur) => (cur?.id === id ? null : cur))
      void refresh()
    } catch {
      setError('Không xoá được cuộc họp.')
    }
  }, [refresh])

  const clearAll = useCallback(async () => {
    if (!confirm('Xoá toàn bộ lịch sử cuộc họp và câu trả lời AI đã lưu?')) return
    setError(null)
    try {
      const ok = await window.api.meeting.clearAll()
      if (!ok) {
        setError('Không xoá được lịch sử. Dừng cuộc họp đang chạy rồi thử lại.')
        return
      }
      setOpen(null)
      void refresh()
    } catch {
      setError('Không xoá được lịch sử cuộc họp.')
    }
  }, [refresh])

  return (
    <div className="meeting-history">
      <div className="meeting-history-head">
        <span className="meeting-history-title">
          {open ? 'Chi tiết cuộc họp' : 'Lịch sử cuộc họp'}
        </span>
        <div className="meeting-history-actions">
          {open && (
            <button type="button" className="meeting-history-btn" onClick={() => setOpen(null)}>
              ← Danh sách
            </button>
          )}
          {!open && items.length > 0 && !currentMeetingId && (
            <button type="button" className="meeting-history-btn is-danger" onClick={() => void clearAll()}>
              Xoá tất cả
            </button>
          )}
          <button type="button" className="meeting-history-btn" onClick={onClose}>
            Đóng
          </button>
        </div>
      </div>

      <div className="meeting-history-note">
        Câu trả lời AI được lưu cục bộ trong file cuộc họp. Dùng “Xoá tất cả” để xoá.
      </div>
      {error && <div className="meeting-history-note" role="alert" style={{ color: '#fca5a5' }}>{error}</div>}

      <div className="meeting-history-body">
        {open ? (
          <>
            <button type="button" className="meeting-history-btn meeting-history-export" onClick={() => window.api.meeting.openExport(open.id)}>
              Mở file .md
            </button>
            {open.utterances.length === 0 && <Empty text="Cuộc họp chưa có nội dung." />}
            {open.utterances.map((u, i) => {
              const mine = u.speaker === 'Me'
              return (
                <div key={`${u.ts}-${i}`} className={`meeting-history-bubble-row${mine ? ' is-mine' : ''}`}>
                  <div className={`meeting-history-bubble${mine ? ' is-mine' : ''}`}>
                    <div className="meeting-history-bubble-meta">
                      {mine ? 'Tôi' : 'Đối phương'} · {new Date(u.ts).toLocaleTimeString()}
                    </div>
                    {u.text}
                  </div>
                </div>
              )
            })}
            <details className="meeting-history-details" open={open.answers.length > 0}>
              <summary>
                Câu trả lời AI đã lưu ({open.answers.length})
              </summary>
              {open.answers.length === 0 && <Empty text="Chưa có câu trả lời AI nào được lưu." />}
              {open.answers.map((answer, index) => (
                <div key={`${answer.ts}-${index}`} className="meeting-history-answer">
                  <div className="meeting-history-answer-meta">
                    {answer.kind === 'coding' ? 'Coding / ảnh' : 'Answer'} · {answer.model ?? 'model?'} · {new Date(answer.ts).toLocaleTimeString()}
                  </div>
                  {answer.question && <p className="meeting-history-question">Q: {answer.question}</p>}
                  <div className="md-content meeting-history-md">
                    <ReactMarkdown components={{ a: ({ children }) => <span>{children}</span>, img: ({ alt }) => <span>{alt}</span> }}>
                      {answer.reply}
                    </ReactMarkdown>
                  </div>
                </div>
              ))}
            </details>
          </>
        ) : loading ? (
          <Empty text="Đang tải..." />
        ) : items.length === 0 ? (
          <Empty text="Chưa có cuộc họp nào được lưu." />
        ) : (
          items.map((m) => {
            const isCurrent = m.id === currentMeetingId
            return (
              <div key={m.id} className="meeting-history-item">
                <button type="button" className="meeting-history-open" onClick={() => void openMeeting(m.id)}>
                  <span className="meeting-history-item-title">{m.title}</span>
                  <span className="meeting-history-item-meta">
                    {m.utterances} lượt · {m.answers ?? 0} câu trả lời {m.hasMarkdown ? '· có bản .md' : ''}
                  </span>
                </button>
                <button
                  type="button"
                  className="meeting-history-btn is-icon is-danger"
                  onClick={() => void remove(m.id)}
                  disabled={isCurrent}
                  title={isCurrent ? 'Cuộc họp đang chạy không thể xoá' : 'Xóa cuộc họp'}
                  aria-label={isCurrent ? 'Cuộc họp đang chạy không thể xoá' : 'Xóa cuộc họp'}
                >
                  ×
                </button>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <div className="meeting-history-empty">{text}</div>
}
