import type { SupabaseClient } from '@supabase/supabase-js'
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from 'react'

/**
 * Relógio corrigido pelo servidor (estilo NTP simples): mede várias vezes a ida-e-volta e usa a amostra
 * com menor latência. Todos os ecrãs calculam o tempo a partir daqui.
 *
 * Regras:
 * - A base local é monótona (performance.timeOrigin + performance.now()), não Date.now(): se o relógio do
 *   computador for acertado a meio da sessão, o cronómetro não salta.
 * - A correção (offset) só muda quando se sincroniza (ao abrir, a cada minuto, ao voltar a rede ou o separador),
 *   nunca em cada tique. Quem precisa de saber que mudou (a Mesa) subscreve onClockAdjust.
 */
const KEY = 'cronometro-clock-offset'
const localNow = () => performance.timeOrigin + performance.now()
// offset guardado é sempre "servidor − relógio local de parede": converte-se para a base monótona
const wallToMono = Date.now() - localNow()
let offset = (Number(localStorage.getItem(KEY) ?? 0) || 0) + wallToMono
let lastRtt = Infinity
let synced = false
/** Diferenças abaixo disto são ruído de rede: não vale a pena mexer no relógio. */
const MIN_CHANGE_MS = 25
const listeners = new Set<(deltaMs: number, first: boolean) => void>()

export function serverNow(): number {
  // inteiro: as versões vão para colunas bigint
  return Math.round(localNow() + offset)
}
export function clockInfo() {
  return { offset, rtt: lastRtt, synced }
}
export function isClockSynced() {
  return synced
}
/**
 * Avisa quando a correção do relógio muda (delta em ms: positivo = o servidor está mais à frente do que se julgava).
 * `first` = primeira sincronização desta página: as marcas de tempo tiradas antes dela usaram uma correção provisória.
 */
export function onClockAdjust(l: (deltaMs: number, first: boolean) => void) {
  listeners.add(l)
  return () => listeners.delete(l)
}

let inflight: Promise<void> | null = null
export function syncClock(client: SupabaseClient<any, any, any, any, any>, samples = 5): Promise<void> {
  // pedidos simultâneos (vários componentes) partilham a mesma medição
  if (!inflight) inflight = doSync(client, samples).finally(() => { inflight = null })
  return inflight
}

async function doSync(client: SupabaseClient<any, any, any, any, any>, samples: number) {
  let best: { off: number; rtt: number } | null = null
  for (let i = 0; i < samples; i++) {
    const t0 = localNow()
    const { data, error } = await client.rpc('server_now')
    const t1 = localNow()
    const v = typeof data === 'string' ? Number(data) : data
    if (error || typeof v !== 'number' || !Number.isFinite(v)) continue
    const rtt = t1 - t0
    const off = v - (t0 + t1) / 2
    if (!best || rtt < best.rtt) best = { off, rtt }
  }
  if (!best) return
  const delta = best.off - offset
  lastRtt = best.rtt
  const first = !synced
  synced = true
  if (!first && Math.abs(delta) < MIN_CHANGE_MS) return
  offset = best.off
  localStorage.setItem(KEY, String(offset - (Date.now() - localNow())))
  if (delta !== 0) listeners.forEach((l) => l(delta, first))
}

/** Sincroniza ao arrancar, a cada minuto, ao voltar a rede e ao voltar a mostrar o separador. */
export function useClockSync(client: SupabaseClient<any, any, any, any, any>) {
  useEffect(() => {
    let alive = true
    const run = () => { if (alive) void syncClock(client).catch(() => {}) }
    run()
    const id = setInterval(run, 60_000)
    const onVisible = () => { if (document.visibilityState === 'visible') run() }
    window.addEventListener('online', run)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      clearInterval(id)
      window.removeEventListener('online', run)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [client])
}

/**
 * Só serve para voltar a desenhar: devolve a hora corrigida do servidor a cada `ms`.
 * O tempo mostrado é sempre recalculado de raiz a partir de started_at / acc_ms (ver timer.ts).
 */
export function useTick(ms = 100): number {
  const [now, setNow] = useState(serverNow())
  useEffect(() => {
    let raf = 0
    let last = 0
    const loop = () => {
      const n = serverNow()
      if (Math.abs(n - last) >= ms) {
        last = n
        setNow(n)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    // requestAnimationFrame pára em separadores escondidos (OBS mantém visível); reserva por intervalo
    const id = setInterval(() => setNow(serverNow()), 500)
    return () => {
      cancelAnimationFrame(raf)
      clearInterval(id)
    }
  }, [ms])
  return now
}
