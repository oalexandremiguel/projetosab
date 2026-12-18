import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import type { Assembly } from '../lib/types'
import { ErrorBox, Page, must, useLoad } from '../components/ui'
import { asset } from '../lib/base'
import { ArmazenamentoTeste } from '../components/Gravacoes'

interface AssemblyUser { assembly_id: string; user_id: string; papel: string; email?: string | null }

export function AdminPage() {
  const { superAdmin } = useAuth()
  const r = useLoad(async () => (await must(supabase.from('assemblies').select('*').order('nome'))) as Assembly[], [])
  const users = useLoad(async () => (await must(supabase.from('assembly_users').select('*'))) as AssemblyUser[], [])
  const [err, setErr] = useState<string | null>(null)
  const [f, setF] = useState({ nome: '', slug: '', tipo: 'freguesia' as Assembly['tipo'], concelho: '' })
  const [open, setOpen] = useState<string | null>(null)

  if (!superAdmin) return <Page title="Super-admin"><div className="card">Sem permissão.</div></Page>

  const create = async () => {
    setErr(null)
    try {
      const a = (await must(supabase.from('assemblies').insert({
        nome: f.nome, slug: f.slug || f.nome.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        tipo: f.tipo, concelho: f.concelho || null, theme: {}, powered_by: true,
      }).select().single())) as Assembly
      await must(supabase.from('mandates').insert({ assembly_id: a.id, nome: 'Mandato atual', inicio: new Date().toISOString().slice(0, 10), ativo: true }))
      const { error } = await supabase.rpc('seed_defaults', { a: a.id })
      if (error) throw error
      setF({ nome: '', slug: '', tipo: 'freguesia', concelho: '' })
      void r.reload()
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  const save = async (a: Assembly, patch: Partial<Assembly>) => {
    const { error } = await supabase.from('assemblies').update(patch).eq('id', a.id)
    if (error) setErr(error.message)
    else void r.reload()
  }

  return (
    <Page title="Super-admin Are&Be">
      <ErrorBox error={err ?? r.error} />
      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-3">
          {r.data?.map((a) => (
            <div key={a.id} className="card">
              <div className="flex flex-wrap items-center gap-3">
                {a.theme?.logo_claro && <img src={asset(a.theme.logo_claro)} alt="" className="h-8" />}
                <div className="min-w-0 flex-1">
                  <div className="font-bold">{a.nome}</div>
                  <div className="text-sm text-slate-500">/{a.slug} · {a.tipo}{a.concelho ? ` · ${a.concelho}` : ''} · {users.data?.filter((u) => u.assembly_id === a.id).length ?? 0} contas</div>
                </div>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={a.powered_by} onChange={(e) => save(a, { powered_by: e.target.checked })} /> “powered by Are&Be”</label>
                <button className="btn-ghost" onClick={() => setOpen(open === a.id ? null : a.id)}>Tema</button>
                <Link className="btn-primary" to={`/a/${a.slug}`}>Abrir</Link>
              </div>
              {open === a.id && <ThemeEditor a={a} onSave={(theme) => save(a, { theme })} />}
            </div>
          ))}
        </div>
        <div className="space-y-6">
          <div className="card space-y-3">
            <div className="text-lg font-bold">Nova assembleia</div>
            <input className="input" placeholder="Assembleia de Freguesia de …" value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} />
            <input className="input" placeholder="slug (opcional)" value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value })} />
            <div className="flex gap-2">
              {(['freguesia', 'municipal'] as const).map((t) => (
                <button key={t} className={f.tipo === t ? 'btn-primary flex-1' : 'btn-ghost flex-1'} onClick={() => setF({ ...f, tipo: t })}>{t === 'freguesia' ? 'Freguesia' : 'Municipal'}</button>
              ))}
            </div>
            <input className="input" placeholder="Concelho" value={f.concelho} onChange={(e) => setF({ ...f, concelho: e.target.value })} />
            <button className="btn-primary w-full" disabled={!f.nome.trim()} onClick={create}>Criar (com tipos e modelos por omissão)</button>
          </div>
          <ArmazenamentoTeste />
          <div className="card space-y-2 text-sm text-slate-600">
            <div className="text-lg font-bold text-slate-900">Contas das assembleias</div>
            <p>
              A autenticação é partilhada com a Plataforma Interna. <b>Não use “Invite user” no painel do Supabase</b> para contas de assembleias:
              essas contas ficariam ativas na Plataforma. A criação de contas pela app fica para a próxima fase (função no servidor).
            </p>
            <p>Para já, a Are&Be (admins da Plataforma) entra como super-admin e opera a Mesa.</p>
          </div>
        </div>
      </div>
    </Page>
  )
}

function ThemeEditor({ a, onSave }: { a: Assembly; onSave: (t: Assembly['theme']) => void }) {
  const [text, setText] = useState(JSON.stringify(a.theme, null, 2))
  const [err, setErr] = useState<string | null>(null)
  return (
    <div className="mt-4 space-y-2">
      <p className="text-sm text-slate-500">Cores, fontes e logótipos. Os ficheiros ficam em <code>public/themes/{a.slug}/</code>.</p>
      <textarea className="input h-80 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} />
      <ErrorBox error={err} />
      <button className="btn-primary" onClick={() => {
        try { onSave(JSON.parse(text)); setErr(null) } catch (e) { setErr('JSON inválido: ' + (e as Error).message) }
      }}>Guardar tema</button>
    </div>
  )
}
