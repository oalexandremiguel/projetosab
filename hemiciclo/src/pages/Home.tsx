import { Link, Navigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import type { Assembly } from '../lib/types'
import { ErrorBox, Page, must, useLoad } from '../components/ui'
import { asset } from '../lib/base'

export function HomePage() {
  const { superAdmin } = useAuth()
  const { data, error, loading } = useLoad(async () => (await must(supabase.from('assemblies').select('*').order('nome'))) as Assembly[], [])
  if (!loading && data?.length === 1 && !superAdmin) return <Navigate to={`/a/${data[0].slug}`} replace />
  return (
    <Page title="Assembleias">
      <ErrorBox error={error} />
      {loading && <div className="text-slate-500">A carregar…</div>}
      {!loading && !data?.length && !error && (
        <div className="card text-slate-600">Esta conta ainda não está associada a nenhuma assembleia. Contacte a Are&amp;Be.</div>
      )}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {data?.map((a) => (
          <Link key={a.id} to={`/a/${a.slug}`} className="card flex flex-col gap-4 transition hover:ring-primaria">
            {a.theme?.logo_claro ? <img src={asset(a.theme.logo_claro)} alt="" className="h-12 self-start" /> : null}
            <div>
              <div className="font-bold">{a.nome}</div>
              <div className="text-sm text-slate-500">{a.tipo === 'municipal' ? 'Assembleia Municipal' : 'Assembleia de Freguesia'} · {a.concelho}</div>
            </div>
          </Link>
        ))}
      </div>
    </Page>
  )
}
