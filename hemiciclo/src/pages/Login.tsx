import { useState, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { asset, fullUrl } from '../lib/base'

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-escuro p-6">
      <div className="w-full max-w-md rounded-3xl bg-white p-8 shadow-xl">
        <div className="mb-6 flex items-center gap-3">
          <img src={asset("/icon.svg")} alt="" className="h-10 w-10" />
          <div>
            <div className="text-xl font-bold">Hemiciclo</div>
            <div className="text-sm text-slate-500">Controlo dos tempos de intervenção</div>
          </div>
        </div>
        {children}
      </div>
    </div>
  )
}

export function LoginPage() {
  const nav = useNavigate()
  const loc = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<'login' | 'reset'>('login')

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    if (mode === 'login') {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      setBusy(false)
      if (error) return setMsg({ ok: false, text: 'Email ou palavra-passe incorretos.' })
      nav((loc.state as { from?: string } | null)?.from ?? '/', { replace: true })
    } else {
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: fullUrl('/definir-palavra-passe') })
      setBusy(false)
      setMsg(error ? { ok: false, text: 'Não foi possível enviar o email.' } : { ok: true, text: 'Se o email existir, recebe uma ligação para definir nova palavra-passe.' })
    }
  }

  return (
    <Shell>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label">Email da assembleia</label>
          <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        {mode === 'login' && (
          <div>
            <label className="label">Palavra-passe</label>
            <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        )}
        {msg && <div className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>{msg.text}</div>}
        <button className="btn-primary w-full" disabled={busy}>{mode === 'login' ? 'Entrar' : 'Enviar ligação de recuperação'}</button>
        <button type="button" className="w-full text-sm text-primaria underline" onClick={() => { setMode(mode === 'login' ? 'reset' : 'login'); setMsg(null) }}>
          {mode === 'login' ? 'Esqueci-me da palavra-passe' : 'Voltar a entrar'}
        </button>
      </form>
    </Shell>
  )
}

export function ResetPasswordPage() {
  const nav = useNavigate()
  const { session } = useAuth()
  const [p1, setP1] = useState('')
  const [p2, setP2] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (p1.length < 8) return setMsg('A palavra-passe deve ter pelo menos 8 caracteres.')
    if (p1 !== p2) return setMsg('As palavras-passe não coincidem.')
    const { error } = await supabase.auth.updateUser({ password: p1 })
    if (error) return setMsg('Não foi possível guardar: ' + error.message)
    nav('/', { replace: true })
  }
  return (
    <Shell>
      {!session ? (
        <p className="text-slate-600">A validar a ligação… Se esta mensagem não desaparecer, peça um novo email de recuperação.</p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label">Nova palavra-passe</label>
            <input className="input" type="password" autoComplete="new-password" value={p1} onChange={(e) => setP1(e.target.value)} />
          </div>
          <div>
            <label className="label">Repetir</label>
            <input className="input" type="password" autoComplete="new-password" value={p2} onChange={(e) => setP2(e.target.value)} />
          </div>
          {msg && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{msg}</div>}
          <button className="btn-primary w-full">Guardar</button>
        </form>
      )}
    </Shell>
  )
}
