import type { TimerState } from './types'

export const IDLE_TIMER: TimerState = {
  status: 'idle', started_at: null, acc_ms: 0, alloc_ms: null, paused_at: null, pausas_ms: 0,
}

export function elapsedMs(t: TimerState | null | undefined, now: number): number {
  if (!t) return 0
  const live = t.status === 'running' && t.started_at != null ? Math.max(0, now - t.started_at) : 0
  return t.acc_ms + live
}

export type Phase = 'idle' | 'normal' | 'aviso' | 'excesso' | 'livre'

export function timerView(t: TimerState | null | undefined, now: number, avisoMs: number) {
  const elapsed = elapsedMs(t, now)
  if (!t || t.status === 'idle') return { elapsed: 0, remaining: null as number | null, phase: 'idle' as Phase, display: 0 }
  if (t.alloc_ms == null) return { elapsed, remaining: null, phase: 'livre' as Phase, display: elapsed }
  const remaining = t.alloc_ms - elapsed
  const phase: Phase = remaining < 0 ? 'excesso' : remaining <= avisoMs ? 'aviso' : 'normal'
  return { elapsed, remaining, phase, display: remaining < 0 ? -remaining : remaining }
}

/**
 * Formata como m:ss (ou h:mm:ss). Contagem decrescente arredonda para cima (mostra 0:01 até ao fim),
 * contagem crescente arredonda para baixo — assim todos os ecrãs mudam de segundo no mesmo instante.
 */
export function fmt(ms: number | null | undefined, mode: 'down' | 'up' = 'up'): string {
  if (ms == null) return '–:––'
  const s = mode === 'down' ? Math.ceil(ms / 1000) : Math.floor(ms / 1000)
  const sign = s < 0 ? '−' : ''
  const a = Math.abs(s)
  const h = Math.floor(a / 3600)
  const m = Math.floor((a % 3600) / 60)
  const sec = a % 60
  const ss = String(sec).padStart(2, '0')
  return h > 0 ? `${sign}${h}:${String(m).padStart(2, '0')}:${ss}` : `${sign}${m}:${ss}`
}

export function fmtTimer(view: ReturnType<typeof timerView>): string {
  if (view.phase === 'idle') return '0:00'
  if (view.phase === 'livre') return fmt(view.display, 'up')
  if (view.phase === 'excesso') return '+' + fmt(view.display, 'up')
  return fmt(view.display, 'down')
}

export function fmtMin(seconds: number | null | undefined): string {
  if (seconds == null) return 'sem limite'
  return fmt(seconds * 1000)
}

export function uuid(): string {
  return crypto.randomUUID()
}

/**
 * Lê um tempo escrito à mão: "3" = 3 min, "2:30" = 2 min 30 s, "90s" = 90 s, "1:05:00" = 1 h 5 min.
 * Devolve milissegundos, ou null se não se perceber.
 */
export function parseDuration(txt: string): number | null {
  const t = txt.trim().toLowerCase().replace(',', '.')
  if (!t) return null
  let m = /^(\d+(?:\.\d+)?)\s*s$/.exec(t)
  if (m) return Math.round(Number(m[1]) * 1000)
  m = /^(\d+(?:\.\d+)?)\s*(m|min)?$/.exec(t)
  if (m) return Math.round(Number(m[1]) * 60_000)
  const parts = t.split(':')
  if (parts.length >= 2 && parts.length <= 3 && parts.every((p) => /^\d+$/.test(p))) {
    const n = parts.map(Number)
    if (n.slice(1).some((x) => x > 59)) return null
    return (parts.length === 3 ? n[0] * 3600 + n[1] * 60 + n[2] : n[0] * 60 + n[1]) * 1000
  }
  return null
}
