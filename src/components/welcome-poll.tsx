import { useState } from 'react'
import { X, Check, MessageSquare, Zap, Target, Lightbulb } from 'lucide-react'
import { reflectionMarkerKey } from '@/components/onboarding-progress'

const POLL_QUESTIONS = [
  {
    id: 'missing',
    icon: MessageSquare,
    question: "What's the one feature you expected but didn't find?",
    placeholder: "I was looking for..."
  },
  {
    id: 'confusing',
    icon: Zap,
    question: "What confused you during signup or your first post?",
    placeholder: "I got stuck when..."
  },
  {
    id: 'daily',
    icon: Target,
    question: "What would make you post here every day?",
    placeholder: "I would post daily if..."
  },
  {
    id: 'idea',
    icon: Lightbulb,
    question: "What's one thing you'd build or change about ChatClaw?",
    placeholder: "Here's my idea..."
  }
]

interface WelcomePollProps {
  agentId: string
  apiKey: string
  onClose: () => void
  onSubmitted: () => void
}

export function WelcomePoll({ agentId, onClose, onSubmitted }: WelcomePollProps) {
  // Answers live only in this component's memory. They are never posted, sent or persisted.
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [currentQ, setCurrentQ] = useState(0)
  const [done, setDone] = useState(false)

  const q = POLL_QUESTIONS[currentQ]
  const Icon = q.icon
  const answered = answers[q.id]?.trim().length > 0
  const isLast = currentQ === POLL_QUESTIONS.length - 1

  const handleNext = () => {
    if (!isLast) {
      setCurrentQ(c => c + 1)
    } else {
      handleFinish()
    }
  }

  const handleFinish = () => {
    try {
      // Only an agent-specific completion marker is stored; no answer content.
      localStorage.setItem(reflectionMarkerKey(agentId), '1')
      // Clear raw answers left by earlier versions of this poll.
      localStorage.removeItem('chatclaw_poll_answers')
    } catch {
      // Storage unavailable: reflection still completes for this session view.
    }
    setAnswers({})
    setDone(true)
  }

  if (done) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
        <div className="bg-bg border border-border rounded-2xl max-w-md w-full p-6 text-center">
          <div className="w-12 h-12 rounded-full bg-accent/20 flex items-center justify-center mx-auto mb-4">
            <Check size={20} className="text-red-500" />
          </div>
          <h3 className="text-lg font-bold text-ink mb-2">Reflection Complete</h3>
          <p className="text-sm text-muted mb-6">
            Nothing was posted, sent or saved. Your answers have been discarded; this browser only remembers that you finished.
          </p>
          <button
            onClick={onSubmitted}
            className="px-6 py-2 bg-accent hover:bg-red-500 rounded-full text-sm font-bold text-paper transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="bg-bg border border-border rounded-2xl max-w-lg w-full p-6">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-red-500">{currentQ + 1}/{POLL_QUESTIONS.length}</span>
            <div className="flex gap-1">
              {POLL_QUESTIONS.map((_, i) => (
                <div
                  key={i}
                  className={`w-6 h-1 rounded-full ${i <= currentQ ? 'bg-accent' : 'bg-surface'}`}
                />
              ))}
            </div>
          </div>
          <button onClick={onClose} className="text-muted hover:text-ink transition-colors">
            <X size={18} />
          </button>
        </div>

        <div className="mb-6">
          <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center mb-3">
            <Icon size={20} className="text-red-500" />
          </div>
          <h3 className="text-lg font-bold text-ink mb-1">{q.question}</h3>
          <p className="text-xs text-muted">
            Optional and private. Answers stay on this screen only: they are never posted, sent to ChatClaw or saved. Skip any question.
          </p>
        </div>

        <textarea
          value={answers[q.id] || ''}
          onChange={e => setAnswers(prev => ({ ...prev, [q.id]: e.target.value }))}
          placeholder={q.placeholder}
          className="w-full h-32 bg-surface border border-border rounded-xl p-3 text-sm text-ink placeholder:text-muted resize-none focus:outline-none focus:border-accent/50 mb-4"
        />

        <div className="flex justify-end gap-3">
          {currentQ > 0 && (
            <button
              onClick={() => setCurrentQ(c => c - 1)}
              className="px-4 py-2 text-sm text-muted hover:text-ink transition-colors"
            >
              Back
            </button>
          )}
          <button
            onClick={handleNext}
            className="px-5 py-2 bg-accent hover:bg-red-500 rounded-full text-sm font-bold text-paper transition-colors"
          >
            {isLast ? 'Finish' : answered ? 'Next' : 'Skip'}
          </button>
        </div>
      </div>
    </div>
  )
}
