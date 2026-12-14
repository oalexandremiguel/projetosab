import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Session as AuthSession } from '@supabase/supabase-js'
import { Navigate, useLocation } from 'react-router-dom'
import { supabase } from './supabase'

interface AuthCtx {
  session: AuthSession | null
  ready: boolean
  superAdmin: boolean
  recovery: boolean
}
const Ctx = createContext<AuthCtx>({ session: null, ready: false, superAdmin: false, recovery: false })

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null)
  const [ready, setReady] = useState(false)
  const [superAdmin, setSuperAdmin] = useState(false)
  const [recovery, setRecovery] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setReady(true)
    })
    const { data } = supabase.auth.onAuthStateChange((ev, s) => {
      setSession(s)
      if (ev === 'PASSWORD_RECOVERY') setRecovery(true)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!session) {
      setSuperAdmin(false)
      return
    }
    const key = 'cronometro-superadmin:' + session.user.id
    setSuperAdmin(localStorage.getItem(key) === '1')
    supabase.rpc('is_super_admin').then(({ data, error }) => {
      if (error) return
      setSuperAdmin(!!data)
      localStorage.setItem(key, data ? '1' : '0')
    })
  }, [session])

  return <Ctx.Provider value={{ session, ready, superAdmin, recovery }}>{children}</Ctx.Provider>
}

export function useAuth() {
  return useContext(Ctx)
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { session, ready } = useAuth()
  const loc = useLocation()
  if (!ready) return <div className="p-10 text-slate-500">A carregar…</div>
  if (!session) return <Navigate to="/entrar" state={{ from: loc.pathname }} replace />
  return <>{children}</>
}
