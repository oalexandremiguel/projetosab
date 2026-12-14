import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { applyTemplate } from '../lib/templates'
import type { Assembly, DisplayToken, Group, InterventionType, Mandate, Member, Papel, Session, Template } from '../lib/types'
import { PAPEL_NOME } from '../lib/types'
import { DurationInput, ErrorBox, Page, Tabs, copy, must, useAssembly, useLoad } from '../components/ui'
import { fullUrl } from '../lib/base'

type Tab = 'sessoes' | 'composicao' | 'tipos' | 'modelos' | 'ecras'

export function AssemblyPage() {
  const { slug } = useParams()
  const { data: a, error } = useAssembly(slug)
  const [tab, setTab] = useState<Tab>('sessoes')
  return (
    <Page assembly={a} title={a?.nome ?? '…'}>
      <ErrorBox error={error} />
      {a && (
        <>
          <Tabs value={tab} onChange={setTab} tabs={[
            ['sessoes', 'Sessões'], ['composicao', 'Grupos e membros'], ['tipos', 'Tipos de intervenção'],
            ['modelos', 'Modelos de sessão'], ['ecras', 'Ecrãs e links'],
          ]} />
          {tab === 'sessoes' && <Sessions a={a} />}
          {tab === 'composicao' && <Composition a={a} />}
          {tab === 'tipos' && <Types a={a} />}
          {tab === 'modelos' && <Templates a={a} />}
          {tab === 'ecras' && <Screens a={a} />}
        </>
      )}
    </Page>
  )
}

// ------------------------------------------------------------------ sessões
function Sessions({ a }: { a: Assembly }) {
  const nav = useNavigate()
  const sessions = useLoad(async () => (await must(supabase.from('sessions').select('*').eq('assembly_id', a.id).order('data', { ascending: false }))) as Session[], [a.id])
  const templates = useLoad(async () => (await must(supabase.from('time_rule_templates').select('*').eq('assembly_id', a.id).order('ordem'))) as Template[], [a.id])
  const [f, setF] = useState({ titulo: '', data: new Date().toISOString().slice(0, 10), tipo: 'ordinaria' as Session['tipo'], local: '', cidadaos: false, template: '' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const create = async () => {
    setBusy(true)
    setErr(null)
    try {
      const mandate = (await must(supabase.from('mandates').select('*').eq('assembly_id', a.id).eq('ativo', true).order('inicio', { ascending: false }).limit(1))) as Mandate[]
      const tipoNome = f.tipo === 'ordinaria' ? 'Sessão Ordinária' : 'Sessão Extraordinária'
      const dataTxt = new Date(f.data + 'T12:00').toLocaleDateString('pt-PT', { day: 'numeric', month: 'long', year: 'numeric' })
      const s = (await must(supabase.from('sessions').insert({
        assembly_id: a.id, mandate_id: mandate[0]?.id ?? null, tipo: f.tipo, convocada_por_cidadaos: f.cidadaos,
        titulo: f.titulo || `${tipoNome} — ${dataTxt}`, data: f.data, local: f.local || null, config: { aviso_s: 30, mostrar_saldos: true },
      }).select().single())) as Session
      await must(supabase.from('sittings').insert({ assembly_id: a.id, session_id: s.id, numero: 1, data: f.data }))
      const tpl = templates.data?.find((t) => t.id === f.template) ?? templates.data?.find((t) => t.tipo_sessao === f.tipo)
      if (tpl) await applyTemplate(s, tpl, { replace: false })
      nav(`/a/${a.slug}/s/${s.id}`)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
      <div className="space-y-3">
        <ErrorBox error={sessions.error} />
        {sessions.data?.length === 0 && <div className="card text-slate-500">Ainda não há sessões.</div>}
        {sessions.data?.map((s) => (
          <div key={s.id} className="card flex flex-wrap items-center gap-4">
            <div className="min-w-0 flex-1">
              <div className="font-bold">{s.titulo}</div>
              <div className="text-sm text-slate-500">
                {new Date(s.data + 'T12:00').toLocaleDateString('pt-PT')} · {s.tipo === 'ordinaria' ? 'Ordinária' : 'Extraordinária'}{s.local ? ` · ${s.local}` : ''} ·{' '}
                <span className="font-semibold">{{ preparacao: 'Em preparação', em_curso: 'Em curso', suspensa: 'Suspensa', encerrada: 'Encerrada' }[s.estado]}</span>
              </div>
            </div>
            <Link className="btn-ghost" to={`/a/${a.slug}/s/${s.id}`}>Preparar</Link>
            <Link className="btn-primary" to={`/a/${a.slug}/s/${s.id}/mesa`}>Abrir Mesa</Link>
            <Link className="btn-ghost" to={`/a/${a.slug}/s/${s.id}/relatorio`}>Relatório</Link>
          </div>
        ))}
      </div>
      <div className="card h-fit space-y-3">
        <div className="text-lg font-bold">Nova sessão</div>
        <div>
          <label className="label">Tipo</label>
          <div className="flex gap-2">
            {(['ordinaria', 'extraordinaria'] as const).map((t) => (
              <button key={t} className={f.tipo === t ? 'btn-primary flex-1' : 'btn-ghost flex-1'} onClick={() => setF({ ...f, tipo: t, template: '' })}>
                {t === 'ordinaria' ? 'Ordinária' : 'Extraordinária'}
              </button>
            ))}
          </div>
        </div>
        {f.tipo === 'extraordinaria' && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={f.cidadaos} onChange={(e) => setF({ ...f, cidadaos: e.target.checked })} />
            Convocada por cidadãos eleitores (começa com os 2 representantes)
          </label>
        )}
        <div>
          <label className="label">Data</label>
          <input className="input" type="date" value={f.data} onChange={(e) => setF({ ...f, data: e.target.value })} />
        </div>
        <div>
          <label className="label">Título (opcional)</label>
          <input className="input" value={f.titulo} placeholder="Gerado automaticamente" onChange={(e) => setF({ ...f, titulo: e.target.value })} />
        </div>
        <div>
          <label className="label">Local</label>
          <input className="input" value={f.local} onChange={(e) => setF({ ...f, local: e.target.value })} />
        </div>
        <div>
          <label className="label">Modelo</label>
          <select className="input" value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })}>
            <option value="">Automático ({f.tipo === 'ordinaria' ? 'ordinária' : 'extraordinária'})</option>
            {templates.data?.map((t) => <option key={t.id} value={t.id}>{t.nome}</option>)}
          </select>
        </div>
        <ErrorBox error={err} />
        <button className="btn-primary w-full" onClick={create} disabled={busy}>Criar sessão</button>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ composição
function Composition({ a }: { a: Assembly }) {
  const r = useLoad(async () => {
    const mandates = (await must(supabase.from('mandates').select('*').eq('assembly_id', a.id).order('inicio', { ascending: false }))) as Mandate[]
    const m = mandates.find((x) => x.ativo) ?? mandates[0]
    const groups = m ? ((await must(supabase.from('groups').select('*').eq('mandate_id', m.id).order('ordem'))) as Group[]) : []
    const members = m ? ((await must(supabase.from('members').select('*').eq('mandate_id', m.id).order('ordem'))) as Member[]) : []
    return { mandates, m, groups, members }
  }, [a.id])
  const [err, setErr] = useState<string | null>(null)
  if (!r.data) return <ErrorBox error={r.error} />
  const { m, groups, members } = r.data

  const save = async (table: 'groups' | 'members', id: string, patch: Record<string, unknown>) => {
    const { error } = await supabase.from(table).update(patch).eq('id', id)
    if (error) setErr(error.message)
    else void r.reload()
  }
  const add = async (table: 'groups' | 'members', row: Record<string, unknown>) => {
    const { error } = await supabase.from(table).insert({ assembly_id: a.id, mandate_id: m!.id, ...row })
    if (error) setErr(error.message)
    else void r.reload()
  }
  const del = async (table: 'groups' | 'members', id: string) => {
    if (!confirm('Apagar? Se já tiver intervenções registadas, prefira desativar.')) return
    const { error } = await supabase.from(table).delete().eq('id', id)
    if (error) setErr(error.message)
    else void r.reload()
  }

  return (
    <div className="space-y-6">
      <ErrorBox error={err} />
      <div className="text-sm text-slate-500">Mandato: <b>{m?.nome}</b>. Os dados de demonstração são fictícios — substitua pela composição real.</div>
      <div className="card overflow-x-auto">
        <div className="mb-3 flex items-center justify-between">
          <div className="text-lg font-bold">Grupos políticos</div>
          <button className="btn-ghost" onClick={() => add('groups', { nome: 'Novo grupo', sigla: 'NG', cor: '#888888', ordem: groups.length + 1, n_eleitos: 1 })}>+ Grupo</button>
        </div>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-slate-500"><th className="p-2">Cor</th><th className="p-2">Nome</th><th className="p-2">Sigla</th><th className="p-2">Eleitos</th><th className="p-2">Ordem</th><th /></tr></thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.id} className="border-t border-slate-100">
                <td className="p-2"><input type="color" defaultValue={g.cor} onBlur={(e) => save('groups', g.id, { cor: e.target.value })} /></td>
                <td className="p-2"><input className="input" defaultValue={g.nome} onBlur={(e) => e.target.value !== g.nome && save('groups', g.id, { nome: e.target.value })} /></td>
                <td className="p-2 w-28"><input className="input" defaultValue={g.sigla} onBlur={(e) => e.target.value !== g.sigla && save('groups', g.id, { sigla: e.target.value })} /></td>
                <td className="p-2 w-24"><input className="input" type="number" defaultValue={g.n_eleitos} onBlur={(e) => save('groups', g.id, { n_eleitos: Number(e.target.value) })} /></td>
                <td className="p-2 w-24"><input className="input" type="number" defaultValue={g.ordem} onBlur={(e) => save('groups', g.id, { ordem: Number(e.target.value) })} /></td>
                <td className="p-2 text-right"><button className="text-red-600 hover:underline" onClick={() => del('groups', g.id)}>apagar</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card overflow-x-auto">
        <div className="mb-3 flex items-center justify-between">
          <div className="text-lg font-bold">Membros ({members.length})</div>
          <button className="btn-ghost" onClick={() => add('members', { nome: 'Novo membro', papel: 'deputado', group_id: groups[0]?.id ?? null, ordem: members.length + 1 })}>+ Membro</button>
        </div>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-slate-500"><th className="p-2">Nome</th><th className="p-2">Nome no ecrã</th><th className="p-2">Grupo</th><th className="p-2">Papel</th><th className="p-2">Ativo</th><th /></tr></thead>
          <tbody>
            {members.map((mm) => (
              <tr key={mm.id} className={`border-t border-slate-100 ${mm.ativo ? '' : 'opacity-50'}`}>
                <td className="p-2"><input className="input" defaultValue={mm.nome} onBlur={(e) => e.target.value !== mm.nome && save('members', mm.id, { nome: e.target.value })} /></td>
                <td className="p-2"><input className="input" defaultValue={mm.nome_ecra ?? ''} placeholder="(igual)" onBlur={(e) => save('members', mm.id, { nome_ecra: e.target.value || null })} /></td>
                <td className="p-2">
                  <select className="input" value={mm.group_id ?? ''} onChange={(e) => save('members', mm.id, { group_id: e.target.value || null })}>
                    <option value="">— (executivo / sem grupo)</option>
                    {groups.map((g) => <option key={g.id} value={g.id}>{g.sigla} · {g.nome}</option>)}
                  </select>
                </td>
                <td className="p-2">
                  <select className="input" value={mm.papel} onChange={(e) => save('members', mm.id, { papel: e.target.value as Papel })}>
                    {Object.entries(PAPEL_NOME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </td>
                <td className="p-2"><input type="checkbox" checked={mm.ativo} onChange={(e) => save('members', mm.id, { ativo: e.target.checked })} /></td>
                <td className="p-2 text-right"><button className="text-red-600 hover:underline" onClick={() => del('members', mm.id)}>apagar</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ tipos de intervenção
function Types({ a }: { a: Assembly }) {
  const r = useLoad(async () => (await must(supabase.from('intervention_types').select('*').eq('assembly_id', a.id).order('ordem'))) as InterventionType[], [a.id])
  const [err, setErr] = useState<string | null>(null)
  const save = async (id: string, patch: Partial<InterventionType>) => {
    const { error } = await supabase.from('intervention_types').update(patch).eq('id', id)
    if (error) setErr(error.message)
    else void r.reload()
  }
  return (
    <div className="card overflow-x-auto">
      <ErrorBox error={err ?? r.error} />
      <p className="mb-4 text-sm text-slate-500">
        Os tempos são valores de exemplo: o Regimento de Avenidas Novas não fixa tempos por intervenção. “Conta para” define de que bolsa sai o tempo
        (esclarecimentos, defesas da honra e protestos não contam).
      </p>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-slate-500"><th className="p-2">Tipo</th><th className="p-2">Tempo fixo</th><th className="p-2">Conta para</th><th className="p-2">Regras (avisos)</th><th className="p-2">Ativo</th></tr></thead>
        <tbody>
          {r.data?.map((t) => (
            <tr key={t.id} className="border-t border-slate-100">
              <td className="p-2"><input className="input" defaultValue={t.nome} onBlur={(e) => e.target.value !== t.nome && save(t.id, { nome: e.target.value })} /></td>
              <td className="w-32 p-2"><DurationInput value={t.tempo_fixo_s} placeholder="bolsa" onChange={(v) => save(t.id, { tempo_fixo_s: v })} /></td>
              <td className="p-2">
                <select className="input" value={t.conta_para} onChange={(e) => save(t.id, { conta_para: e.target.value as InterventionType['conta_para'] })}>
                  <option value="grupo">Bolsa do grupo</option><option value="executivo">Tempo do executivo</option><option value="nenhum">Não conta</option>
                </select>
              </td>
              <td className="p-2 text-xs text-slate-500">
                {t.regras.max_por_grupo_por_materia ? `máx. ${t.regras.max_por_grupo_por_materia} por grupo/matéria; ` : ''}
                {t.regras.um_por_grupo ? 'um representante por grupo; ' : ''}
                {t.regras.nao_admitido_apos?.length ? `não admitido após ${t.regras.nao_admitido_apos.length} tipos; ` : ''}
                {t.regras.liga_a_anterior ? 'liga à intervenção anterior' : ''}
              </td>
              <td className="p-2"><input type="checkbox" checked={t.ativo} onChange={(e) => save(t.id, { ativo: e.target.checked })} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ------------------------------------------------------------------ modelos
function Templates({ a }: { a: Assembly }) {
  const r = useLoad(async () => (await must(supabase.from('time_rule_templates').select('*').eq('assembly_id', a.id).order('ordem'))) as Template[], [a.id])
  const [err, setErr] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const save = async (t: Template, text: string, nome: string) => {
    try {
      const config = JSON.parse(text)
      const { error } = await supabase.from('time_rule_templates').update({ config, nome }).eq('id', t.id)
      if (error) throw error
      setErr(null)
      void r.reload()
    } catch (e) {
      setErr('Não guardado: ' + (e as Error).message)
    }
  }
  return (
    <div className="space-y-4">
      <ErrorBox error={err ?? r.error} />
      <p className="text-sm text-slate-500">
        Um modelo define a ordem de trabalhos fixa e as bolsas de tempo que são copiadas para uma sessão nova. Na página de preparação de uma sessão
        pode guardar a configuração atual como novo modelo (ex.: “Orçamento”).
      </p>
      {r.data?.map((t) => (
        <div key={t.id} className="card">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-bold">{t.nome}</div>
              <div className="text-sm text-slate-500">
                {t.tipo_sessao === 'ordinaria' ? 'Ordinária' : 'Extraordinária'} · {t.config.agenda?.length ?? 0} pontos/fases fixos · {t.config.budgets?.length ?? 0} bolsas
              </div>
            </div>
            <div className="flex gap-2">
              <button className="btn-ghost" onClick={() => setOpen(open === t.id ? null : t.id)}>{open === t.id ? 'Fechar' : 'Editar (avançado)'}</button>
              <button className="text-sm text-red-600 hover:underline" onClick={async () => {
                if (!confirm('Apagar este modelo?')) return
                await supabase.from('time_rule_templates').delete().eq('id', t.id)
                void r.reload()
              }}>apagar</button>
            </div>
          </div>
          <ul className="mt-3 grid gap-1 text-sm text-slate-700 md:grid-cols-2">
            {t.config.agenda?.map((i) => <li key={i.key} className={i.parent ? 'pl-5 text-slate-500' : ''}>{i.numero ? `${i.numero}. ` : ''}{i.titulo}</li>)}
          </ul>
          {open === t.id && <TemplateEditor t={t} onSave={save} />}
        </div>
      ))}
    </div>
  )
}
function TemplateEditor({ t, onSave }: { t: Template; onSave: (t: Template, text: string, nome: string) => void }) {
  const [text, setText] = useState(JSON.stringify(t.config, null, 2))
  const [nome, setNome] = useState(t.nome)
  return (
    <div className="mt-4 space-y-2">
      <input className="input" value={nome} onChange={(e) => setNome(e.target.value)} />
      <textarea className="input h-96 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} />
      <button className="btn-primary" onClick={() => onSave(t, text, nome)}>Guardar modelo</button>
    </div>
  )
}

// ------------------------------------------------------------------ ecrãs
export function Screens({ a }: { a: Assembly }) {
  const r = useLoad(async () => (await must(supabase.from('display_tokens').select('*').eq('assembly_id', a.id))) as DisplayToken[], [a.id])
  const info: Record<DisplayToken['kind'], [string, string]> = {
    sala: ['Ecrã da sala', 'TV ou projetor, 16:9. Abrir no browser e clicar para ecrã inteiro.'],
    overlay: ['Overlay da transmissão', 'Fonte de browser no OBS, 1920 × 1080, fundo transparente.'],
    operador: ['Vista do operador', 'Para o técnico de transmissão mostrar/esconder o overlay sem mexer nos tempos.'],
  }
  const regen = async (kind: DisplayToken['kind']) => {
    if (!confirm('Regenerar? O link atual deixa de funcionar de imediato.')) return
    await supabase.rpc('regenerate_token', { p_assembly: a.id, p_kind: kind })
    void r.reload()
  }
  return (
    <div className="space-y-3">
      <ErrorBox error={r.error} />
      {(['sala', 'overlay', 'operador'] as const).map((k) => {
        const tok = r.data?.find((t) => t.kind === k)
        const url = tok ? `${fullUrl(`/${k}/${tok.token}`)}` : ''
        return (
          <div key={k} className="card flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="font-bold">{info[k][0]}</div>
              <div className="text-sm text-slate-500">{info[k][1]}</div>
              <div className="mt-2 truncate rounded bg-slate-100 px-2 py-1 font-mono text-xs">{url || '—'}</div>
            </div>
            <button className="btn-ghost" onClick={() => copy(url)}>Copiar</button>
            <a className="btn-ghost" href={url} target="_blank" rel="noreferrer">Abrir</a>
            <button className="btn-ghost" onClick={() => regen(k)}>Regenerar</button>
          </div>
        )
      })}
      <p className="text-sm text-slate-500">Estes links não pedem login e só mostram o que já aparece no ecrã. Os nomes do público só aparecem com autorização.</p>
    </div>
  )
}
