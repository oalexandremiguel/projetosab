import { useEffect, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { anon } from '../lib/supabase'
import { syncClock } from '../lib/clock'
import { applyTheme } from '../lib/theme'
import type { Overlay, PublicView, Snapshot, Theme, TimerState } from '../lib/types'

export interface DisplayInit {
  kind: 'sala' | 'overlay' | 'operador'
  assembly: { nome: string; theme: Theme; powered_by: boolean; slug: string }
  snapshot: Snapshot
}

/**
 * Um só canal por token, partilhado. O cliente Realtime devolve o canal existente quando o tópico se repete,
 * e o removeChannel é assíncrono: sem isto, o React StrictMode (monta → desmonta → monta) ficava com um canal
 * a ser fechado e handlers em duplicado. A remoção é adiada e cancelada se alguém voltar a entrar.
 */
type Shared = { channel: RealtimeChannel; snaps: Set<(s: Snapshot) => void>; statuses: Set<(ok: boolean) => void>; ok: boolean; bye: ReturnType<typeof setTimeout> | null }
const shared = new Map<string, Shared>()
function joinDisplay(token: string, onSnap: (s: Snapshot) => void, onStatus: (ok: boolean) => void): () => void {
  let sh = shared.get(token)
  if (!sh) {
    const s: Shared = { channel: null as unknown as RealtimeChannel, snaps: new Set(), statuses: new Set(), ok: false, bye: null }
    s.channel = anon
      .channel('display:' + token, { config: { private: true } })
      .on('broadcast', { event: 'snapshot' }, ({ payload }) => s.snaps.forEach((f) => f(payload as Snapshot)))
      .subscribe((status) => {
        s.ok = status === 'SUBSCRIBED'
        s.statuses.forEach((f) => f(s.ok))
      })
    shared.set(token, s)
    sh = s
  }
  const s = sh
  if (s.bye) { clearTimeout(s.bye); s.bye = null }
  s.snaps.add(onSnap)
  s.statuses.add(onStatus)
  if (s.ok) onStatus(true)
  return () => {
    s.snaps.delete(onSnap)
    s.statuses.delete(onStatus)
    if (!s.snaps.size && !s.bye) {
      s.bye = setTimeout(() => {
        shared.delete(token)
        void anon.removeChannel(s.channel)
      }, 2000)
    }
  }
}

/**
 * Ecrãs públicos: recebem o "retrato público" por um canal privado de Realtime (só leitura).
 * Ao ligar/religar pedem o estado atual; se o canal cair, voltam a pedir de 5 em 5 s até recuperar.
 */
export function useDisplay(token: string) {
  const [init, setInit] = useState<DisplayInit | null>(null)
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [connected, setConnected] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const lastV = useRef({ v: -1, ov: -1 })

  const accept = (s: Snapshot) => {
    const ov = s.overlay_version ?? 0
    if (s.version < lastV.current.v && ov <= lastV.current.ov) return
    lastV.current = { v: Math.max(s.version, lastV.current.v), ov: Math.max(ov, lastV.current.ov) }
    setSnap(s)
  }

  useEffect(() => {
    let alive = true
    let channelOk = false
    const fetchInit = async () => {
      const { data, error } = await anon.rpc('display_init', { p_token: token })
      if (!alive) return
      if (error) {
        setConnected(false)
        return
      }
      if (!data) {
        setInvalid(true)
        return
      }
      const d = data as DisplayInit
      setInit(d)
      applyTheme(d.assembly.theme, d.assembly.slug)
      accept(d.snapshot)
    }
    void syncClock(anon).catch(() => {})
    void fetchInit()

    const leave = joinDisplay(token, (s) => { if (alive) accept(s) }, (ok) => {
      if (!alive) return
      channelOk = ok
      setConnected(ok)
      if (ok) void fetchInit() // ao religar: apanha o que se perdeu
    })

    const poll = setInterval(() => {
      if (!channelOk) void fetchInit()
    }, 5000)
    const safety = setInterval(() => void fetchInit(), 60_000)
    const clock = setInterval(() => void syncClock(anon).catch(() => {}), 60_000)
    const onOnline = () => void fetchInit()
    window.addEventListener('online', onOnline)
    return () => {
      alive = false
      clearInterval(poll)
      clearInterval(safety)
      clearInterval(clock)
      window.removeEventListener('online', onOnline)
      leave()
    }
  }, [token])

  const view = (snap?.state && 'screen' in snap.state ? snap.state : null) as PublicView | null
  const overlay = (snap?.overlay ?? null) as Overlay | null
  return { init, view, overlay, connected, invalid }
}

/** Gasto atual de uma bolsa, incluindo o tempo a decorrer. */
export function liveSpent(spent_ms: number, live: boolean, timer: TimerState | null, now: number) {
  if (live && timer?.status === 'running' && timer.started_at != null) return spent_ms + Math.max(0, now - timer.started_at)
  return spent_ms
}
