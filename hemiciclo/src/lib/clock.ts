import type { SupabaseClient } from '@supabase/supabase-js'
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from 'react'

/**
 * Relógio corrigido pelo servidor (estilo NTP simples): mede várias vezes a ida-e-volta,
 * usa a amostra com menor latência. Todos os ecrãs calculam o tempo a partir daqui.
 */
const KEY = 'cronometro-clock-offset'
let offset = Number(localStorage.getItem(KEY) ?? 0) || 0
let lastRtt = Infinity
let synced = false
const listeners = new Set<() => void>()

export function serverNow(): number {
  // inteiro: as versões vão para colunas bigint
  return Math.round(Date.now() + offset)
}
export function clockInfo() {
  return { offset, rtt: lastRtt, synced }
}

export async function syncClock(client: SupabaseClient<any, any, any, any, any>, samples = 5): Promise<void> {
  let best: { off: number; rtt: number } | null = null
  for (let i = 0; i < samples; i++) {
    const t0 = Date.now()
    const { data, error } = await client.rpc('server_now')
    const t1 = Date.now()
    if (error || typeof data !== 'number') continue
    const rtt = t1 - t0
    const off = data - (t0 + t1) / 2
    if (!best || rtt < best.rtt) best = { off, rtt }
  }
  if (best) {
    offset = best.off
    lastRtt = best.rtt
    synced = true
    localStorage.setItem(KEY, String(offset))
    listeners.forEach((l) => l())
  }
}

/** Sincroniza ao arrancar e a cada minuto. */
export function useClockSync(client: SupabaseClient<any, any, any, any, any>) {
  useEffect(() => {
    let alive = true
    const run = () => alive && syncClock(client).catch(() => {})
    run()
    const id = setInterval(run, 60_000)
    const onOnline = () => run()
    window.addEventListener('online', onOnline)
    return () => {
      alive = false
      clearInterval(id)
      window.removeEventListener('online', onOnline)
    }
  }, [client])
}

/** Re-render a cada `ms`, alinhado à mudança de segundo do relógio do servidor. */
export function useTick(ms = 100): number {
  const [now, setNow] = useState(serverNow())
  useEffect(() => {
    let raf = 0
    let last = 0
    const loop = () => {
      const n = serverNow()
      if (n - last >= ms) {
        last = n
        setNow(n)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    // requestAnimationFrame pára em separadores escondidos (OBS mantém visível); fallback por intervalo
    const id = setInterval(() => setNow(serverNow()), 500)
    return () => {
      cancelAnimationFrame(raf)
      clearInterval(id)
    }
  }, [ms])
  return now
}
