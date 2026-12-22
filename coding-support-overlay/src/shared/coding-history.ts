// Shared bounded history for coding follow-ups. Kept small so every request
// stays fast and predictable; Meeting uses its own server-side context.
export interface CodingTurn {
  role: 'user' | 'assistant'
  content: string
}

const MAX_TURNS = 12
const MAX_TURN_CHARS = 8000
const MAX_TOTAL_CHARS = 24000

export interface HistoryMessage {
  role: 'user' | 'assistant'
  content: string
  isError?: boolean
}

export function buildCodingHistory(messages: HistoryMessage[]): CodingTurn[] {
  const valid: CodingTurn[] = []
  for (const message of (Array.isArray(messages) ? messages : []).slice(-MAX_TURNS * 2)) {
    if (!message || typeof message !== 'object') continue
    if (message.isError) continue
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const content = String(message.content ?? '').trim()
    if (!content || content.startsWith('**Error:**')) continue
    valid.push({ role: message.role, content: content.slice(0, MAX_TURN_CHARS) })
  }
  const turns = mergeAdjacent(valid)
  trimLeadingAssistant(turns)
  let total = turns.reduce((n, turn) => n + turn.content.length, 0)
  while (turns.length > 1 && total > MAX_TOTAL_CHARS) total -= turns.shift()!.content.length
  // Dropping the oldest turns must not leave the history starting with an answer.
  trimLeadingAssistant(turns)
  const bounded = turns.slice(-MAX_TURNS)
  trimLeadingAssistant(bounded)
  return bounded
}

// Gemini-compatible providers reject consecutive same-role turns. A cancelled
// or failed assistant answer is filtered out, so merge neighbours defensively.
export function mergeAdjacent(turns: CodingTurn[]): CodingTurn[] {
  const merged: CodingTurn[] = []
  for (const turn of turns) {
    const last = merged[merged.length - 1]
    if (last && last.role === turn.role) {
      last.content = `${last.content}\n\n${turn.content}`
    } else {
      merged.push({ role: turn.role, content: turn.content })
    }
  }
  return merged
}

function trimLeadingAssistant(turns: CodingTurn[]): void {
  while (turns.length > 0 && turns[0].role === 'assistant') turns.shift()
}
