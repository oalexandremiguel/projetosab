import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { applyTemplate, sessionToTemplateConfig } from '../lib/templates'
import { depthOf, flattenAgenda, proportional } from '../lib/budgets'
import { fmtMin } from '../lib/timer'
import type { AgendaItem, Budget, Group, Guest, Member, Periodo, PublicSpeaker, Session, Sitting, Template } from '../lib/types'
import { PERIODO_CURTO, PAPEL_NOME } from '../lib/types'
import { DurationInput, ErrorBox, Page, Tabs, must, useAssembly, useLoad } from '../components/ui'
import { Screens } from './Assembly'
import { useAuth } from '../lib/auth'
import { forgetSession } from '../lib/offline'
import { dropMesaStore } from '../lib/mesa'
import { Gravacoes } from '../components/Gravacoes'

type Tab = 'ordem' | 'tempos' | 'publico' | 'presencas' | 'ecras' | 'gravacoes'

export function SessionPrepPage() {
  const { slug, id } = useParams()
  const { data: a } = useAssembly(slug)
  const [tab, setTab] = useState<Tab>(() => (new URLSearchParams(location.search).get('aba') === 'gravacoes' ? 'gravacoes' : 'ordem'))
  const [err, setErr] = useState<string | null>(null)
  const r = useLoad(async () => {
    const s = (await must(supabase.from('sessions').select('*').eq('id', id!).single())) as Session
    const [items, budgets, groups, members, templates, speakers, guests, sittings] = await Promise.all([
      must(supabase.from('agenda_items').select('*').eq('session_id', id!).order('ordem')) as Promise<AgendaItem[]>,
      must(supabase.from('time_budgets').select('*').eq('session_id', id!)) as Promise<Budget[]>,
      must(supabase.from('groups').select('*').eq('mandate_id', s.mandate_id!).order('ordem')) as Promise<Group[]>,
      must(supabase.from('members').select('*').eq('mandate_id', s.mandate_id!).order('ordem')) as Promise<Member[]>,
      must(supabase.from('time_rule_templates').select('*').eq('assembly_id', s.assembly_id).order('ordem')) as Promise<Template[]>,
      must(supabase.from('public_speakers').select('*').eq('session_id', id!).order('ordem')) as Promise<PublicSpeaker[]>,
      must(supabase.from('guests').select('*').eq('session_id', id!)) as Promise<Guest[]>,
      must(supabase.from('sittings').select('*').eq('session_id', id!).order('numero')) as Promise<Sitting[]>,
    ])
    return { s, items, budgets, groups, members, templates, speakers, guests, sittings }
  }, [id])

  const run = async (fn: () => PromiseLike<{ error: unknown }> | Promise<unknown>) => {
    setErr(null)
    try {
      const res = (await fn()) as { error?: { message: string } } | undefined
      if (res && res.error) throw res.error
      await r.reload()
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  const d = r.data
  return (
    <Page assembly={a} title={d?.s.titulo ?? '…'} crumbs={a ? [{ to: `/a/${a.slug}`, label: a.nome }] : []}
      actions={d && a && <Link className="btn-primary" to={`/a/${a.slug}/s/${d.s.id}/mesa`}>Abrir Mesa →</Link>}>
      <ErrorBox error={err ?? r.error} />
      {d && (
        <>
          <SessionHeader s={d.s} run={run} templates={d.templates} />
          <Tabs value={tab} onChange={setTab} tabs={[
            ['ordem', 'Ordem de trabalhos'], ['tempos', 'Tempos e bolsas'], ['publico', 'Público e convidados'],
            ['presencas', 'Presenças'], ['ecras', 'Links dos ecrãs'], ['gravacoes', 'Gravações'],
          ]} />
          {tab === 'ordem' && <Agenda s={d.s} items={d.items} run={run} />}
          {tab === 'tempos' && <Budgets s={d.s} items={d.items} budgets={d.budgets} groups={d.groups} run={run} />}
          {tab === 'publico' && <PublicAndGuests s={d.s} speakers={d.speakers} guests={d.guests} run={run} />}
          {tab === 'presencas' && <Attendance s={d.s} members={d.members} groups={d.groups} sitting={d.sittings[d.sittings.length - 1]} />}
          {tab === 'ecras' && a && <Screens a={a} />}
          {tab === 'gravacoes' && <Gravacoes sessionId={d.s.id} />}
        </>
      )}
    </Page>
  )
}

type Run = (fn: () => PromiseLike<{ error: unknown }> | Promise<unknown>) => Promise<void>

function SessionHeader({ s, run, templates }: { s: Session; run: Run; templates: Template[] }) {
  const { superAdmin } = useAuth()
  const upd = (patch: Partial<Session>) => run(() => supabase.from('sessions').update(patch).eq('id', s.id))
  const [tpl, setTpl] = useState('')
  return (
    <div className="card mb-5 grid gap-4 md:grid-cols-6">
      <div className="md:col-span-2">
        <label className="label">Título</label>
        <input className="input" defaultValue={s.titulo} onBlur={(e) => e.target.value !== s.titulo && upd({ titulo: e.target.value })} />
      </div>
      <div>
        <label className="label">Data</label>
        <input className="input" type="date" defaultValue={s.data} onBlur={(e) => upd({ data: e.target.value })} />
      </div>
      <div>
        <label className="label">Local</label>
        <input className="input" defaultValue={s.local ?? ''} onBlur={(e) => upd({ local: e.target.value || null })} />
      </div>
      <div>
        <label className="label">Aviso antes do fim</label>
        <DurationInput value={s.config?.aviso_s ?? 30} onChange={(v) => upd({ config: { ...s.config, aviso_s: v ?? 30 } })} />
      </div>
      <div>
        <label className="label">Saldos no ecrã</label>
        <label className="flex h-10 items-center gap-2 text-sm">
          <input type="checkbox" checked={s.config?.mostrar_saldos !== false} onChange={(e) => upd({ config: { ...s.config, mostrar_saldos: e.target.checked } })} />
          Mostrar saldos por grupo
        </label>
      </div>
      <div className="flex flex-wrap items-end gap-2 md:col-span-6">
        <div className="text-sm text-slate-500">{s.tipo === 'ordinaria' ? 'Sessão ordinária' : 'Sessão extraordinária (sem PAOD)'}{s.convocada_por_cidadaos ? ' · convocada por cidadãos' : ''}</div>
        <div className="flex-1" />
        <select className="input w-64" value={tpl} onChange={(e) => setTpl(e.target.value)}>
          <option value="">Aplicar modelo…</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.nome}</option>)}
        </select>
        <button className="btn-ghost" disabled={!tpl} onClick={() => {
          if (!confirm('Substituir a ordem de trabalhos e as bolsas desta sessão pelas do modelo?')) return
          const t = templates.find((x) => x.id === tpl)!
          void run(() => applyTemplate(s, t, { replace: true }))
        }}>Aplicar</button>
        <button className="btn-ghost" onClick={async () => {
          const nome = prompt('Nome do novo modelo (ex.: “Orçamento”):')
          if (!nome) return
          const [items, budgets] = await Promise.all([
            must(supabase.from('agenda_items').select('*').eq('session_id', s.id).order('ordem')) as Promise<AgendaItem[]>,
            must(supabase.from('time_budgets').select('*').eq('session_id', s.id)) as Promise<Budget[]>,
          ])
          const fixed = flattenAgenda(items).filter((i) => i.fixo || i.tipo === 'periodo')
          await run(() => supabase.from('time_rule_templates').insert({
            assembly_id: s.assembly_id, nome, tipo_sessao: s.tipo, ordem: 10, config: sessionToTemplateConfig(fixed, budgets, s.config?.aviso_s ?? 30),
          }))
          alert('Modelo guardado.')
        }}>Guardar como modelo</button>
        {superAdmin && (
          <button className="btn-danger" title="Apaga intervenções, inscrições e marcadores; mantém a preparação" onClick={() => {
            if (!confirm('Limpar os dados desta sessão?\n\nApaga todas as intervenções, a fila de inscrições e os marcadores/capítulos. ' +
              'Mantém a ordem de trabalhos, as bolsas, o público inscrito e os convidados. Não pode ser anulado.')) return
            void run(async () => {
              const { error } = await supabase.rpc('reset_session_data', { p_session: s.id })
              if (error) throw error
              await forgetSession(s.id)
              dropMesaStore(s.id)
              alert('Dados da sessão limpos. Os ecrãs voltaram a “A sessão vai começar”.')
            })
          }}>Limpar dados da sessão</button>
        )}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ ordem de trabalhos
function Agenda({ s, items, run }: { s: Session; items: AgendaItem[]; run: Run }) {
  const flat = flattenAgenda(items)
  const [novo, setNovo] = useState('')
  const odParent = flat.find((i) => i.periodo === 'ordem_do_dia' && i.tipo === 'periodo')
  const nextNum = () => {
    const nums = items.filter((i) => i.tipo === 'ponto' && i.periodo === 'ordem_do_dia').map((i) => Number(i.numero) || 0)
    return String(Math.max(0, ...nums) + 1)
  }
  const addPoint = () => {
    if (!novo.trim()) return
    const enc = items.find((i) => i.periodo === 'encerramento')
    const odItems = items.filter((i) => i.periodo === 'ordem_do_dia' && !i.parent_id)
    const ordem = Math.max(0, ...odItems.map((i) => i.ordem)) + 1
    void run(() => supabase.from('agenda_items').insert({
      assembly_id: s.assembly_id, session_id: s.id, periodo: 'ordem_do_dia', tipo: 'ponto', numero: nextNum(), titulo: novo.trim(),
      ordem: enc && ordem >= enc.ordem ? enc.ordem - 0.5 : ordem,
    }))
    setNovo('')
  }
  const swap = (i: AgendaItem, dir: -1 | 1) => {
    const sib = flat.filter((x) => x.parent_id === i.parent_id)
    const k = sib.findIndex((x) => x.id === i.id) + dir
    const o = sib[k]
    if (!o) return
    void run(async () => {
      await supabase.from('agenda_items').update({ ordem: o.ordem }).eq('id', i.id)
      return supabase.from('agenda_items').update({ ordem: i.ordem }).eq('id', o.id)
    })
  }
  return (
    <div className="card">
      <p className="mb-4 text-sm text-slate-500">
        Os pontos marcados como <b>fixo</b> vêm do modelo (Regimento). Os assuntos do PAOD também podem ser criados durante a sessão, na Mesa.
        {!odParent && ' Esta sessão ainda não tem Período da Ordem do Dia — aplique um modelo.'}
      </p>
      <div className="divide-y divide-slate-100">
        {flat.map((i) => (
          <div key={i.id} className="flex items-center gap-2 py-2" style={{ paddingLeft: depthOf(i) * 28 }}>
            <span className={`w-28 shrink-0 text-xs font-semibold uppercase ${i.tipo === 'periodo' ? 'text-primaria' : 'text-slate-400'}`}>
              {i.tipo === 'periodo' ? PERIODO_CURTO[i.periodo] : i.tipo}
            </span>
            {i.tipo === 'ponto' && <input className="input w-16" defaultValue={i.numero ?? ''} onBlur={(e) => run(() => supabase.from('agenda_items').update({ numero: e.target.value || null }).eq('id', i.id))} />}
            <input className={`input flex-1 ${i.tipo === 'periodo' ? 'font-semibold' : ''}`} defaultValue={i.titulo}
              onBlur={(e) => e.target.value !== i.titulo && run(() => supabase.from('agenda_items').update({ titulo: e.target.value }).eq('id', i.id))} />
            {i.fixo && <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-500">fixo</span>}
            <button className="px-1 text-slate-400 hover:text-slate-800" title="Subir" onClick={() => swap(i, -1)}>↑</button>
            <button className="px-1 text-slate-400 hover:text-slate-800" title="Descer" onClick={() => swap(i, 1)}>↓</button>
            {(i.tipo === 'ponto' || i.tipo === 'periodo') && (
              <button className="text-xs text-primaria hover:underline" onClick={() => {
                const t = prompt(i.periodo === 'paod' ? 'Novo assunto do PAOD:' : 'Nova fase/sub-ponto:')
                if (t) void run(() => supabase.from('agenda_items').insert({
                  assembly_id: s.assembly_id, session_id: s.id, parent_id: i.id, periodo: i.periodo,
                  tipo: i.periodo === 'paod' ? 'assunto' : 'fase', titulo: t, ordem: Math.max(0, ...items.filter((x) => x.parent_id === i.id).map((x) => x.ordem)) + 1,
                }))
              }}>+ sub</button>
            )}
            <button className="text-xs text-red-600 hover:underline" onClick={() => confirm('Apagar este item (e os sub-itens)?') && run(() => supabase.from('agenda_items').delete().eq('id', i.id))}>apagar</button>
          </div>
        ))}
      </div>
      <div className="mt-4 flex gap-2">
        <input className="input" placeholder={`Ponto ${nextNum()} da Ordem do Dia — título`} value={novo} onChange={(e) => setNovo(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addPoint()} />
        <button className="btn-primary" onClick={addPoint}>Adicionar ponto</button>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ bolsas
function scopeLabel(b: Pick<Budget, 'ambito' | 'ambito_ref'>, items: AgendaItem[]) {
  if (b.ambito === 'sessao') return 'Sessão inteira'
  if (b.ambito === 'periodo') return PERIODO_CURTO[b.ambito_ref as Periodo] ?? b.ambito_ref
  const it = items.find((i) => i.id === b.ambito_ref)
  return it ? `Ponto ${it.numero ?? ''} ${it.titulo}`.trim() : 'Ponto?'
}

function Budgets({ s, items, budgets, groups, run }: { s: Session; items: AgendaItem[]; budgets: Budget[]; groups: Group[]; run: Run }) {
  const [scope, setScope] = useState('sessao:')
  const [total, setTotal] = useState<number | null>(40 * 60)
  const [min, setMin] = useState<number | null>(3 * 60)
  const periods = [...new Set(items.map((i) => i.periodo))].filter((p) => p !== 'abertura' && p !== 'encerramento')
  const points = flattenAgenda(items).filter((i) => i.tipo === 'ponto' || i.tipo === 'assunto')
  const scopes: [string, string][] = [
    ['sessao:', 'Sessão inteira'],
    ...periods.map((p) => [`periodo:${p}`, `Período: ${PERIODO_CURTO[p]}`] as [string, string]),
    ...points.map((p) => [`ponto:${p.id}`, `Ponto ${p.numero ?? ''} ${p.titulo}`.trim()] as [string, string]),
  ]
  const [ambito, ref] = scope.split(':') as [Budget['ambito'], string]
  const preview = total != null ? proportional(groups, total, min ?? 0) : new Map()

  const applyProp = () =>
    run(async () => {
      const old = budgets.filter((b) => b.group_id && b.ambito === ambito && (b.ambito_ref ?? '') === ref)
      if (old.length) await supabase.from('time_budgets').delete().in('id', old.map((b) => b.id))
      return supabase.from('time_budgets').insert(groups.map((g) => ({
        assembly_id: s.assembly_id, session_id: s.id, ambito, ambito_ref: ref || null, group_id: g.id, segundos: preview.get(g.id) ?? 0,
      })))
    })

  const global = budgets.filter((b) => !b.group_id)
  const byGroup = budgets.filter((b) => b.group_id)
  const groupScopes = [...new Set(byGroup.map((b) => `${b.ambito}:${b.ambito_ref ?? ''}`))]

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
      <div className="space-y-6">
        <div className="card">
          <div className="mb-3 text-lg font-bold">Tempos globais (período, ponto, executivo)</div>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-slate-500"><th className="p-2">Âmbito</th><th className="p-2">Quem</th><th className="p-2">Tempo</th><th className="p-2">Alargável +</th><th /></tr></thead>
            <tbody>
              {global.map((b) => (
                <tr key={b.id} className="border-t border-slate-100">
                  <td className="p-2">{scopeLabel(b, items)}</td>
                  <td className="p-2">{b.executivo ? 'Executivo' : 'Todos (tempo do período/ponto)'}</td>
                  <td className="w-32 p-2"><DurationInput value={b.segundos} placeholder="sem limite" onChange={(v) => run(() => supabase.from('time_budgets').update({ segundos: v }).eq('id', b.id))} /></td>
                  <td className="w-32 p-2"><DurationInput value={b.segundos_alargamento} onChange={(v) => run(() => supabase.from('time_budgets').update({ segundos_alargamento: v ?? 0 }).eq('id', b.id))} /></td>
                  <td className="p-2 text-right"><button className="text-red-600 hover:underline" onClick={() => run(() => supabase.from('time_budgets').delete().eq('id', b.id))}>apagar</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-3 flex flex-wrap gap-2">
            <select className="input w-auto" value={scope} onChange={(e) => setScope(e.target.value)}>
              {scopes.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <button className="btn-ghost" onClick={() => run(() => supabase.from('time_budgets').insert({ assembly_id: s.assembly_id, session_id: s.id, ambito, ambito_ref: ref || null, segundos: 45 * 60 }))}>+ Tempo global</button>
            <button className="btn-ghost" onClick={() => run(() => supabase.from('time_budgets').insert({ assembly_id: s.assembly_id, session_id: s.id, ambito, ambito_ref: ref || null, executivo: true, segundos: null }))}>+ Tempo do executivo</button>
          </div>
        </div>

        <div className="card">
          <div className="mb-3 text-lg font-bold">Bolsas por grupo</div>
          {groupScopes.length === 0 && <div className="text-sm text-slate-500">Sem bolsas por grupo. Use a distribuição proporcional ao lado ou defina valores à mão.</div>}
          {groupScopes.map((k) => {
            const [amb, rf] = k.split(':')
            const list = byGroup.filter((b) => b.ambito === amb && (b.ambito_ref ?? '') === rf)
            return (
              <div key={k} className="mb-4">
                <div className="mb-2 flex items-center justify-between text-sm font-semibold">
                  <span>{scopeLabel({ ambito: amb as Budget['ambito'], ambito_ref: rf }, items)}</span>
                  <button className="text-xs text-red-600 hover:underline" onClick={() => run(() => supabase.from('time_budgets').delete().in('id', list.map((b) => b.id)))}>apagar estas bolsas</button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {groups.map((g) => {
                    const b = list.find((x) => x.group_id === g.id)
                    return (
                      <div key={g.id} className="flex items-center gap-2">
                        <span className="h-3 w-3 rounded-full" style={{ background: g.cor }} />
                        <span className="w-14 text-sm font-semibold">{g.sigla}</span>
                        <DurationInput value={b?.segundos ?? null} placeholder="—" onChange={(v) => run(() => b
                          ? supabase.from('time_budgets').update({ segundos: v }).eq('id', b.id)
                          : supabase.from('time_budgets').insert({ assembly_id: s.assembly_id, session_id: s.id, ambito: amb, ambito_ref: rf || null, group_id: g.id, segundos: v }))} />
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div className="card h-fit space-y-3">
        <div className="text-lg font-bold">Distribuição proporcional</div>
        <p className="text-sm text-slate-500">Mínimo igual para cada grupo + o restante dividido pelo nº de eleitos. Arredonda a 15 s.</p>
        <div>
          <label className="label">Âmbito</label>
          <select className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
            {scopes.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label">Total</label><DurationInput value={total} onChange={setTotal} /></div>
          <div><label className="label">Mínimo por grupo</label><DurationInput value={min} onChange={setMin} /></div>
        </div>
        <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm">
          {groups.map((g) => (
            <div key={g.id} className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-full" style={{ background: g.cor }} />
              <span className="flex-1">{g.sigla} <span className="text-slate-400">({g.n_eleitos} eleitos)</span></span>
              <span className="tabular font-semibold">{fmtMin(preview.get(g.id) ?? null)}</span>
            </div>
          ))}
        </div>
        <button className="btn-primary w-full" onClick={applyProp} disabled={total == null}>Criar / substituir bolsas</button>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ público e convidados
function PublicAndGuests({ s, speakers, guests, run }: { s: Session; speakers: PublicSpeaker[]; guests: Guest[]; run: Run }) {
  const [p, setP] = useState({ nome: '', assunto: '', autoriza: false })
  const [g, setG] = useState({ nome: '', qualidade: '', mostrar: true })
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="card">
        <div className="mb-1 text-lg font-bold">Inscrições do público</div>
        <p className="mb-3 text-sm text-slate-500">Sem autorização, o nome aparece como “Munícipe” na sala e na transmissão (RGPD).</p>
        {speakers.map((x, i) => (
          <div key={x.id} className="flex items-center gap-3 border-t border-slate-100 py-2 text-sm">
            <span className="w-6 text-slate-400">{i + 1}.</span>
            <span className="flex-1"><b>{x.nome}</b>{x.assunto ? ` — ${x.assunto}` : ''}</span>
            <label className="flex items-center gap-1 text-xs">
              <input type="checkbox" checked={x.autoriza_nome} onChange={(e) => run(() => supabase.from('public_speakers').update({ autoriza_nome: e.target.checked }).eq('id', x.id))} /> autoriza nome
            </label>
            <button className="text-xs text-red-600 hover:underline" onClick={() => run(() => supabase.from('public_speakers').delete().eq('id', x.id))}>apagar</button>
          </div>
        ))}
        <div className="mt-3 grid gap-2">
          <input className="input" placeholder="Nome" value={p.nome} onChange={(e) => setP({ ...p, nome: e.target.value })} />
          <input className="input" placeholder="Assunto" value={p.assunto} onChange={(e) => setP({ ...p, assunto: e.target.value })} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={p.autoriza} onChange={(e) => setP({ ...p, autoriza: e.target.checked })} /> Autoriza mostrar o nome no ecrã e na transmissão</label>
          <button className="btn-primary" disabled={!p.nome.trim()} onClick={() => {
            void run(() => supabase.from('public_speakers').insert({ assembly_id: s.assembly_id, session_id: s.id, nome: p.nome.trim(), assunto: p.assunto || null, autoriza_nome: p.autoriza, ordem: speakers.length + 1 }))
            setP({ nome: '', assunto: '', autoriza: false })
          }}>Inscrever</button>
        </div>
      </div>
      <div className="card">
        <div className="mb-1 text-lg font-bold">Convidados</div>
        <p className="mb-3 text-sm text-slate-500">Ex.: representantes dos requerentes (art. 34.º n.º 6), técnicos convidados.</p>
        {guests.map((x) => (
          <div key={x.id} className="flex items-center gap-3 border-t border-slate-100 py-2 text-sm">
            <span className="flex-1"><b>{x.nome}</b>{x.qualidade ? ` — ${x.qualidade}` : ''}</span>
            <button className="text-xs text-red-600 hover:underline" onClick={() => run(() => supabase.from('guests').delete().eq('id', x.id))}>apagar</button>
          </div>
        ))}
        <div className="mt-3 grid gap-2">
          <input className="input" placeholder="Nome" value={g.nome} onChange={(e) => setG({ ...g, nome: e.target.value })} />
          <input className="input" placeholder="Qualidade (ex.: Representante dos requerentes)" value={g.qualidade} onChange={(e) => setG({ ...g, qualidade: e.target.value })} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={g.mostrar} onChange={(e) => setG({ ...g, mostrar: e.target.checked })} /> Mostrar o nome (senão mostra a qualidade)</label>
          <button className="btn-primary" disabled={!g.nome.trim()} onClick={() => {
            void run(() => supabase.from('guests').insert({ assembly_id: s.assembly_id, session_id: s.id, nome: g.nome.trim(), qualidade: g.qualidade || null, mostrar_nome: g.mostrar }))
            setG({ nome: '', qualidade: '', mostrar: true })
          }}>Adicionar convidado</button>
        </div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ presenças
function Attendance({ s, members, groups, sitting }: { s: Session; members: Member[]; groups: Group[]; sitting?: Sitting }) {
  const r = useLoad(async () => sitting
    ? ((await must(supabase.from('attendance').select('*').eq('sitting_id', sitting.id))) as { member_id: string; presente: boolean; substitui_member_id: string | null }[])
    : [], [sitting?.id])
  if (!sitting) return <div className="card">Sem reunião criada.</div>
  const get = (id: string) => r.data?.find((x) => x.member_id === id)
  const set = async (m: Member, patch: Record<string, unknown>) => {
    const cur = get(m.id)
    await supabase.from('attendance').upsert({ sitting_id: sitting.id, member_id: m.id, assembly_id: s.assembly_id, presente: cur?.presente ?? true, substitui_member_id: cur?.substitui_member_id ?? null, ...patch })
    void r.reload()
  }
  return (
    <div className="card">
      <p className="mb-3 text-sm text-slate-500">Registo de apoio (a presença oficial continua a ser a lista assinada, art. 10.º). Substituições: indique quem o membro substitui.</p>
      <div className="grid gap-x-6 md:grid-cols-2">
        {members.filter((m) => m.ativo).map((m) => {
          const a = get(m.id)
          const g = groups.find((x) => x.id === m.group_id)
          return (
            <div key={m.id} className="flex items-center gap-2 border-t border-slate-100 py-1.5 text-sm">
              <input type="checkbox" checked={a?.presente ?? true} onChange={(e) => set(m, { presente: e.target.checked })} />
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: g?.cor ?? '#ccc' }} />
              <span className="flex-1">{m.nome} <span className="text-xs text-slate-400">{m.papel !== 'deputado' ? PAPEL_NOME[m.papel] : g?.sigla}</span></span>
              <select className="rounded border border-slate-200 px-1 py-0.5 text-xs" value={a?.substitui_member_id ?? ''} onChange={(e) => set(m, { substitui_member_id: e.target.value || null })}>
                <option value="">não substitui</option>
                {members.filter((x) => x.id !== m.id).map((x) => <option key={x.id} value={x.id}>substitui {x.nome}</option>)}
              </select>
            </div>
          )
        })}
      </div>
    </div>
  )
}
