import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import type { Assembly } from '../lib/types'
import { useTheme } from '../lib/theme'
import { asset } from '../lib/base'

/** Pequeno helper de leitura com recarregamento manual. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(async () => {
    setLoading(true)
    try {
      setData(await fn())
      setError(null)
    } catch (e) {
      setError((e as { message?: string }).message ?? String(e))
    } finally {
      setLoading(false)
    }
  }, deps)
  useEffect(() => {
    void run()
  }, [run])
  return { data, error, loading, reload: run, setData }
}

export async function must<T>(p: PromiseLike<{ data: T; error: unknown }>): Promise<T> {
  const { data, error } = await p
  if (error) throw error
  return data
}

export function useAssembly(slug: string | undefined) {
  const r = useLoad(async () => must(supabase.from('assemblies').select('*').eq('slug', slug!).single()) as Promise<Assembly>, [slug])
  useTheme(r.data?.theme, r.data?.slug)
  return r
}

export function Page({ assembly, title, crumbs, actions, children, wide }: {
  assembly?: Assembly | null; title: string; crumbs?: { to: string; label: string }[]; actions?: ReactNode; children: ReactNode; wide?: boolean
}) {
  const { session, superAdmin } = useAuth()
  const nav = useNavigate()
  return (
    <div className="min-h-screen">
      <header className="bg-white shadow-sm ring-1 ring-slate-200">
        <div className={`mx-auto flex items-center gap-4 px-6 py-3 ${wide ? 'max-w-[1600px]' : 'max-w-6xl'}`}>
          <Link to="/" className="flex items-center gap-3">
            {assembly?.theme?.logo_claro ? <img src={asset(assembly.theme.logo_claro)} alt="" className="h-9" /> : <img src={asset("/icon.svg")} alt="" className="h-8" />}
          </Link>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1 text-xs text-slate-500">
              {crumbs?.map((c) => (
                <span key={c.to}><Link className="hover:underline" to={c.to}>{c.label}</Link> ›</span>
              ))}
            </div>
            <h1 className="truncate text-lg font-bold">{title}</h1>
          </div>
          {actions}
          <a href="/#/hoje" className="text-sm text-slate-600 hover:underline" title="Voltar à Plataforma Are&amp;Be">← Plataforma</a>
          {superAdmin && <Link to="/admin" className="text-sm text-slate-600 hover:underline">Super-admin</Link>}
          <span className="hidden text-sm text-slate-500 md:inline">{session?.user.email}</span>
          <button className="text-sm text-slate-600 hover:underline" onClick={async () => { await supabase.auth.signOut(); nav('/entrar') }}>Sair</button>
        </div>
      </header>
      <main className={`mx-auto px-6 py-6 ${wide ? 'max-w-[1600px]' : 'max-w-6xl'}`}>{children}</main>
    </div>
  )
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: [T, string][] }) {
  return (
    <div className="mb-5 flex flex-wrap gap-1 rounded-xl bg-slate-200/70 p-1">
      {tabs.map(([k, label]) => (
        <button key={k} onClick={() => onChange(k)}
          className={`rounded-lg px-4 py-2 text-sm font-semibold ${value === k ? 'bg-white shadow' : 'text-slate-600 hover:text-slate-900'}`}>
          {label}
        </button>
      ))}
    </div>
  )
}

export function ErrorBox({ error }: { error: string | null }) {
  if (!error) return null
  const hint = /schema|PGRST106|Invalid schema/i.test(error)
    ? ' — O schema “cronometro” ainda não está exposto na API (Supabase → Data API → Exposed schemas).'
    : ''
  return <div className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800">{error}{hint}</div>
}

/** Campo de minutos:segundos ↔ segundos. Vazio = null. */
export function DurationInput({ value, onChange, placeholder = 'm:ss', className = '' }: {
  value: number | null; onChange: (s: number | null) => void; placeholder?: string; className?: string
}) {
  const toText = (v: number | null) => (v == null ? '' : `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`)
  const [text, setText] = useState(toText(value))
  useEffect(() => setText(toText(value)), [value])
  const commit = () => {
    const t = text.trim()
    if (!t) return onChange(null)
    const m = t.match(/^(\d+)(?::(\d{1,2}))?$/)
    if (!m) return setText(toText(value))
    onChange(Number(m[1]) * 60 + Number(m[2] ?? 0))
  }
  return <input className={`input tabular ${className}`} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
}

export function copy(text: string) {
  void navigator.clipboard?.writeText(text)
}
