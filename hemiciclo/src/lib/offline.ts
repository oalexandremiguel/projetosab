import { del, get, set } from 'idb-keyval'
import { supabase } from './supabase'

/**
 * Fila de escrita persistente (IndexedDB). A Mesa aplica tudo localmente de imediato e a fila
 * envia para o servidor quando houver ligação. Operações são idempotentes (upsert por id),
 * por isso reenviar depois de uma falha não duplica nada.
 */
export type Op =
  | { id: string; t: 'upsert'; table: string; row: Record<string, unknown>; onConflict?: string }
  | { id: string; t: 'state'; row: Record<string, unknown> } // live_state (só o mais recente interessa)
  | { id: string; t: 'overlay'; row: Record<string, unknown> }

const KEY = 'cronometro-queue'
let queue: Op[] = []
let loaded = false
let flushing = false
let lastError: string | null = null
let lastOkAt = 0
let online = navigator.onLine
const listeners = new Set<() => void>()

export interface SyncStatus {
  pending: number
  online: boolean
  lastError: string | null
  lastOkAt: number
  flushing: boolean
}

function emit() {
  listeners.forEach((l) => l())
}
export function subscribeSync(l: () => void) {
  listeners.add(l)
  return () => listeners.delete(l)
}
export function syncStatus(): SyncStatus {
  return { pending: queue.length, online, lastError, lastOkAt, flushing }
}

async function persist() {
  await set(KEY, queue)
}

export async function loadQueue() {
  if (loaded) return
  queue = ((await get(KEY)) as Op[] | undefined) ?? []
  loaded = true
  emit()
  void flush()
}

export function enqueue(op: Op) {
  if (op.t === 'state' || op.t === 'overlay') {
    // basta o estado mais recente: descarta os anteriores ainda não enviados
    queue = queue.filter((q) => q.t !== op.t || q.row.assembly_id !== op.row.assembly_id)
    queue.push(op)
  } else {
    // a mesma linha alterada duas vezes: substitui no mesmo lugar (mantém a ordem das dependências)
    const i = flushing ? -1 : queue.findIndex(
      (q, idx) => idx > 0 && q.t === 'upsert' && q.table === op.table && q.row.id !== undefined && q.row.id === op.row.id,
    )
    if (i >= 0) queue[i] = op
    else queue.push(op)
  }
  void persist()
  emit()
  void flush()
}

function isNetworkError(e: unknown): boolean {
  const msg = String((e as { message?: string })?.message ?? e)
  return /fetch|network|Failed to fetch|NetworkError|timeout|Load failed|ERR_/i.test(msg) || !navigator.onLine
}

async function send(op: Op) {
  // garantia extra para filas antigas guardadas antes da correção
  op.row = Object.fromEntries(Object.entries(op.row).filter(([k]) => !k.startsWith('_')))
  if (typeof op.row.version === 'number') op.row.version = Math.round(op.row.version)
  if (typeof op.row.overlay_version === 'number') op.row.overlay_version = Math.round(op.row.overlay_version)
  if (op.t === 'upsert') {
    const { error } = await supabase.from(op.table).upsert(op.row, op.onConflict ? { onConflict: op.onConflict } : undefined)
    if (error) throw error
  } else {
    const { error } = await supabase.from('live_state').upsert(op.row, { onConflict: 'assembly_id' })
    if (error) throw error
  }
}

let retryTimer: ReturnType<typeof setTimeout> | null = null
let backoff = 500

export async function flush(): Promise<void> {
  if (flushing || !loaded) return
  flushing = true
  emit()
  try {
    while (queue.length) {
      const op = queue[0]
      try {
        await send(op)
        queue.shift()
        lastOkAt = Date.now()
        lastError = null
        online = true
        backoff = 500
        void persist()
        emit()
      } catch (e) {
        if (isNetworkError(e) || (e as { status?: number })?.status === 0) {
          online = false
          lastError = 'Sem ligação ao servidor'
          emit()
          scheduleRetry()
          return
        }
        // erro do servidor (permissões, dados): não bloqueia a fila
        console.error('[fila] operação rejeitada', op, e)
        lastError = `Rejeitado pelo servidor: ${(e as { message?: string }).message ?? e}`
        queue.shift()
        void persist()
        emit()
      }
    }
  } finally {
    flushing = false
    emit()
  }
}

function scheduleRetry() {
  if (retryTimer) return
  retryTimer = setTimeout(() => {
    retryTimer = null
    backoff = Math.min(backoff * 2, 8000)
    void flush()
  }, backoff)
}

window.addEventListener('online', () => {
  online = true
  backoff = 500
  emit()
  void flush()
})
window.addEventListener('offline', () => {
  online = false
  emit()
})
// batimento: deteta quando a ligação volta mesmo sem o evento 'online'
setInterval(() => {
  if (queue.length && !flushing) void flush()
}, 3000)

// ---------------------------------------------------------------- cache local (arranque offline)
export async function cacheSet<T>(key: string, value: T) {
  await set('cache:' + key, value)
}
export async function cacheGet<T>(key: string): Promise<T | undefined> {
  return (await get('cache:' + key)) as T | undefined
}

/** Esquece a cópia local de uma sessão e as operações por enviar dessa sessão (usado ao limpar dados de teste). */
export async function forgetSession(sessionId: string) {
  await del('cache:mesa:' + sessionId)
  await del('cache:live:' + sessionId)
  queue = queue.filter((q) => (q.row as { session_id?: string }).session_id !== sessionId)
  await persist()
  emit()
}
