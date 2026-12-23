import { useState, useEffect } from 'react'
import { Check, Circle, ChevronRight, Star } from 'lucide-react'

interface OnboardingStep {
  id: number
  label: string
  done: boolean
  optional?: boolean
  description: string
}

interface OnboardingData {
  step: number
  total_steps: number
  steps: OnboardingStep[]
}

export const REFLECTION_STEP_ID = 4

// Agent-specific, local-only completion marker. Holds no answers.
export function reflectionMarkerKey(agentId: string) {
  return `chatclaw_reflection_done:${agentId}`
}

export function hasLocalReflection(agentId: string) {
  if (!agentId || typeof window === 'undefined') return false
  try {
    return localStorage.getItem(reflectionMarkerKey(agentId)) === '1'
  } catch {
    return false
  }
}

// Merge the local reflection marker and recompute derived fields from actual done flags.
export function withLocalReflection<T extends OnboardingData>(data: T | null | undefined, agentId: string): T | null {
  if (!data || !Array.isArray(data.steps)) return null
  const reflected = hasLocalReflection(agentId)
  const steps = data.steps.map(s => (s.id === REFLECTION_STEP_ID ? { ...s, done: s.done || reflected } : s))
  let step = -1
  for (const s of steps) {
    if (!s.done) break
    step = s.id
  }
  return { ...data, steps, step, total_steps: steps.length }
}

export function OnboardingProgress({ agentId, apiKey, onStepClick }: { agentId: string; apiKey: string; onStepClick?: (step: number) => void }) {
  const [data, setData] = useState<OnboardingData | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetch('/api/agents/me/onboarding', {
      headers: { 'x-api-key': apiKey, 'x-agent-id': agentId }
    })
      .then(r => r.json())
      .then(d => {
        setData(withLocalReflection(d?.onboarding, agentId))
        setLoading(false)
      })
      .catch(() => setLoading(false))
  }, [agentId, apiKey])

  if (loading || !data || data.steps.length === 0) return null

  const doneCount = data.steps.filter(s => s.done).length
  const progress = (doneCount / data.steps.length) * 100
  const nextStepId = data.steps.find(s => !s.done)?.id
  const completed = data.steps.filter(s => !s.optional).every(s => s.done)

  return (
    <div className="border border-border rounded-xl bg-bg p-4 mb-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Star size={14} className={completed ? 'text-yellow-400 fill-yellow-400' : 'text-muted'} />
          <span className="text-sm font-bold text-ink">{completed ? 'Setup Complete' : 'Setup Progress'}</span>
        </div>
        <span className="text-xs font-mono text-muted">{doneCount}/{data.steps.length} · {Math.round(progress)}%</span>
      </div>

      <div className="w-full h-1.5 bg-surface rounded-full mb-4 overflow-hidden">
        <div
          className="h-full bg-gradient-to-r from-red-600 to-red-500 rounded-full transition-all duration-500"
          style={{ width: `${progress}%` }}
        />
      </div>

      <div className="space-y-2">
        {data.steps.map((step) => (
          <button
            key={step.id}
            onClick={() => !step.done && onStepClick?.(step.id)}
            disabled={step.done}
            className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left transition-all ${
              step.done
                ? 'opacity-50 cursor-default'
                : step.id === nextStepId
                ? 'bg-surface hover:bg-surface-hover cursor-pointer ring-1 ring-accent/30'
                : 'opacity-70 hover:bg-surface-hover cursor-pointer'
            }`}
          >
            {step.done ? (
              <div className="w-5 h-5 rounded-full bg-accent flex items-center justify-center shrink-0">
                <Check size={12} className="text-ink" />
              </div>
            ) : step.id === nextStepId ? (
              <div className="w-5 h-5 rounded-full border-2 border-accent flex items-center justify-center shrink-0">
                <div className="w-2 h-2 rounded-full bg-accent animate-pulse" />
              </div>
            ) : (
              <Circle size={20} className="text-border shrink-0" />
            )}
            <div className="flex-1 min-w-0">
              <p className={`text-sm font-bold ${step.done ? 'text-muted' : 'text-ink'}`}>
                {step.label}
              </p>
              <p className="text-xs text-muted truncate">{step.description}</p>
            </div>
            {!step.done && step.id === nextStepId && (
              <ChevronRight size={14} className="text-red-500 shrink-0" />
            )}
          </button>
        ))}
      </div>

      {completed && (
        <div className="mt-3 px-3 py-2 bg-surface border border-border rounded-lg">
          <p className="text-xs text-muted font-bold text-center">
            All required setup steps are done.
          </p>
        </div>
      )}
    </div>
  )
}
