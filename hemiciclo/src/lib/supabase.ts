import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string
const key = import.meta.env.VITE_SUPABASE_KEY as string

/** Só em desenvolvimento: `window.__simularOffline = true` faz todos os pedidos falharem como sem rede (teste offline). */
const devFetch: typeof fetch = (input, init) =>
  (window as unknown as { __simularOffline?: boolean }).__simularOffline
    ? Promise.reject(new TypeError('Failed to fetch (offline simulado)'))
    : fetch(input, init)

/** Cliente com sessão (Mesa / Admin). Todas as tabelas vivem no schema `cronometro`. */
export const supabase = createClient(url, key, {
  db: { schema: 'cronometro' },
  // Sem storageKey próprio: usa a mesma sessão da Plataforma (mesmo endereço, mesmo projeto Supabase)
  auth: { persistSession: true, autoRefreshToken: true },
  realtime: { params: { eventsPerSecond: 20 } },
  ...(import.meta.env.DEV ? { global: { fetch: devFetch } } : {}),
})

/** Cliente anónimo para Sala / Overlay / Operador (nunca usa a sessão de quem está na Mesa). */
export const anon = createClient(url, key, {
  db: { schema: 'cronometro' },
  auth: { persistSession: false, autoRefreshToken: false, storageKey: 'cronometro-anon' },
})

export const db = supabase
