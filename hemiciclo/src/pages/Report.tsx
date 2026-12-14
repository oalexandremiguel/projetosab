import { useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { flattenAgenda, rootItem } from '../lib/budgets'
import { fmt } from '../lib/timer'
import type { AgendaItem, Group, Intervention, InterventionType, Marker, Member, Session, Sitting } from '../lib/types'
import { PERIODO_CURTO } from '../lib/types'
import { ErrorBox, Page, copy, must, useAssembly, useLoad } from '../components/ui'

const hhmmss = (d: string | null) => (d ? new Date(d).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '')

/** Tempo para capítulos do YouTube: m:ss abaixo de 1 h, h:mm:ss acima. */
function chapterTime(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`
}

export function ReportPage() {
  const { slug, id } = useParams()
  const { data: a } = useAssembly(slug)
  const r = useLoad(async () => {
    const s = (await must(supabase.from('sessions').select('*').eq('id', id!).single())) as Session
    const [items, ivs, groups, members, types, markers, sittings] = await Promise.all([
      must(supabase.from('agenda_items').select('*').eq('session_id', id!).order('ordem')) as Promise<AgendaItem[]>,
      must(supabase.from('interventions').select('*').eq('session_id', id!).eq('anulada', false).order('inicio')) as Promise<Intervention[]>,
      must(supabase.from('groups').select('*').eq('assembly_id', s.assembly_id)) as Promise<Group[]>,
      must(supabase.from('members').select('*').eq('assembly_id', s.assembly_id)) as Promise<Member[]>,
      must(supabase.from('intervention_types').select('*').eq('assembly_id', s.assembly_id)) as Promise<InterventionType[]>,
      must(supabase.from('markers').select('*').eq('session_id', id!).order('ts')) as Promise<Marker[]>,
      must(supabase.from('sittings').select('*').eq('session_id', id!).order('numero')) as Promise<Sitting[]>,
    ])
    return { s, items, ivs: ivs.map((i) => ({ ...i, duracao_s: Number(i.duracao_s ?? 0), excesso_s: Number(i.excesso_s ?? 0), atribuido_s: i.atribuido_s == null ? null : Number(i.atribuido_s) })), groups, members, types, markers, sittings }
  }, [id])

  const [withSpeakers, setWithSpeakers] = useState(false)
  const [sitId, setSitId] = useState<string | null>(null)
  const d = r.data

  const rows = useMemo(() => {
    if (!d) return []
    flattenAgenda(d.items)
    return d.ivs.map((i) => {
      const item = d.items.find((x) => x.id === i.agenda_item_id)
      const root = rootItem(d.items, i.agenda_item_id)
      const g = d.groups.find((x) => x.id === i.group_id)
      const m = d.members.find((x) => x.id === i.member_id)
      const t = d.types.find((x) => x.id === i.intervention_type_id)
      const pontoTxt = item ? (item.tipo === 'periodo' ? '' : `${item.numero ?? root?.numero ?? ''} ${item.titulo}`.trim()) : ''
      return {
        iv: i, periodo: item ? PERIODO_CURTO[item.periodo] : '', ponto: pontoTxt, orador: i.orador_nome ?? m?.nome ?? '',
        grupo: g?.sigla ?? (i.conta_para === 'executivo' ? 'Executivo' : ''), tipo: t?.nome ?? '',
      }
    })
  }, [d])

  const totals = useMemo(() => {
    const by = (key: (x: (typeof rows)[number]) => string) => {
      const m = new Map<string, { n: number; dur: number; exc: number }>()
      for (const x of rows) {
        const k = key(x) || '—'
        const v = m.get(k) ?? { n: 0, dur: 0, exc: 0 }
        v.n++
        v.dur += x.iv.duracao_s ?? 0
        v.exc += x.iv.excesso_s ?? 0
        m.set(k, v)
      }
      return [...m.entries()].sort((a, b) => b[1].dur - a[1].dur)
    }
    return { grupo: by((x) => x.grupo), membro: by((x) => x.orador), periodo: by((x) => x.periodo) }
  }, [rows])

  const csv = () => {
    const head = ['Hora início', 'Hora fim', 'Período', 'Ponto', 'Orador', 'Grupo', 'Tipo', 'Duração (s)', 'Duração', 'Atribuído (s)', 'Excesso (s)', 'Pausas (s)']
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const lines = rows.map((x) => [
      hhmmss(x.iv.inicio), hhmmss(x.iv.fim), x.periodo, x.ponto, x.orador, x.grupo, x.tipo,
      x.iv.duracao_s?.toFixed(1), fmt((x.iv.duracao_s ?? 0) * 1000), x.iv.atribuido_s ?? '', x.iv.excesso_s?.toFixed(1), Number(x.iv.pausas_s ?? 0).toFixed(1),
    ].map(esc).join(';'))
    const blob = new Blob(['﻿' + [head.map(esc).join(';'), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const aEl = document.createElement('a')
    aEl.href = URL.createObjectURL(blob)
    aEl.download = `intervencoes-${d!.s.data}.csv`
    aEl.click()
  }

  const sitting = d?.sittings.find((x) => x.id === (sitId ?? d.sittings[d.sittings.length - 1]?.id))
  const chapters = useMemo(() => {
    if (!d || !sitting?.inicio_emissao) return null
    const t0 = new Date(sitting.inicio_emissao).getTime()
    type C = { t: number; txt: string }
    const cs: C[] = d.markers
      .filter((m) => m.sitting_id === sitting.id && ['periodo', 'ponto', 'assunto', 'intervalo', 'retoma', 'suspensa', 'encerrada'].includes(m.tipo))
      .map((m) => ({ t: new Date(m.ts).getTime() - t0, txt: m.titulo }))
    if (withSpeakers) {
      for (const x of rows) {
        if (x.iv.sitting_id !== sitting.id || !x.iv.inicio) continue
        cs.push({ t: new Date(x.iv.inicio).getTime() - t0, txt: `${x.orador}${x.grupo ? ` (${x.grupo})` : ''}${x.tipo && x.tipo !== 'Intervenção' ? ` — ${x.tipo}` : ''}` })
      }
    }
    cs.sort((p, q) => p.t - q.t)
    // o capítulo 00:00 é o ponto que estava em curso quando a emissão começou (ou “Abertura”)
    const before = cs.filter((c) => c.t < 0).pop()
    const out: C[] = [{ t: 0, txt: before?.txt ?? 'Abertura' }]
    for (const c of cs) {
      if (c.t < 0) continue
      const last = out[out.length - 1]
      // o YouTube exige ≥10 s entre capítulos: junta os muito próximos
      if (c.t - last.t < 10_000) {
        if (last.t === 0 && last.txt === 'Abertura') out[out.length - 1] = { t: 0, txt: c.txt }
        continue
      }
      out.push(c)
    }
    return out.map((c) => `${chapterTime(c.t)} ${c.txt}`).join('\n')
  }, [d, sitting, rows, withSpeakers])

  return (
    <Page assembly={a} title={`Relatório — ${d?.s.titulo ?? ''}`} crumbs={a && d ? [{ to: `/a/${a.slug}`, label: a.nome }, { to: `/a/${a.slug}/s/${d.s.id}`, label: d.s.titulo }] : []}
      actions={<div className="flex gap-2"><button className="btn-ghost" onClick={() => window.print()}>Imprimir / PDF</button><button className="btn-primary" onClick={csv} disabled={!rows.length}>Exportar CSV</button></div>}>
      <ErrorBox error={r.error} />
      {d && (
        <div className="space-y-6">
          <div className="grid gap-4 md:grid-cols-3">
            {(['grupo', 'periodo', 'membro'] as const).map((k) => (
              <div key={k} className="card">
                <div className="mb-2 font-bold">Totais por {k === 'grupo' ? 'grupo' : k === 'periodo' ? 'período' : 'orador'}</div>
                <div className="max-h-64 overflow-y-auto text-sm">
                  {totals[k].map(([name, v]) => (
                    <div key={name} className="flex justify-between border-t border-slate-100 py-1">
                      <span className="truncate">{name} <span className="text-slate-400">({v.n})</span></span>
                      <span className="tabular">{fmt(v.dur * 1000)}{v.exc > 0 && <span className="text-excesso"> +{fmt(v.exc * 1000)}</span>}</span>
                    </div>
                  ))}
                  {!totals[k].length && <div className="text-slate-400">Sem intervenções.</div>}
                </div>
              </div>
            ))}
          </div>

          <div className="card">
            <div className="mb-2 flex flex-wrap items-center gap-3">
              <div className="flex-1 font-bold">Capítulos para o YouTube</div>
              {d.sittings.length > 1 && (
                <select className="input w-auto" value={sitting?.id} onChange={(e) => setSitId(e.target.value)}>
                  {d.sittings.map((x) => <option key={x.id} value={x.id}>Reunião {x.numero} — {x.data}</option>)}
                </select>
              )}
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={withSpeakers} onChange={(e) => setWithSpeakers(e.target.checked)} /> incluir oradores</label>
              {chapters && <button className="btn-ghost" onClick={() => copy(chapters)}>Copiar</button>}
            </div>
            {chapters
              ? <textarea readOnly className="input h-56 font-mono text-sm" value={chapters} />
              : <div className="text-sm text-slate-500">Carregue em “● Início da emissão” na Mesa no momento em que a transmissão começa — os tempos são contados a partir daí.</div>}
          </div>

          <div className="card overflow-x-auto">
            <div className="mb-2 font-bold">Intervenções ({rows.length}) — apoio à elaboração da ata (art. 49.º)</div>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs uppercase text-slate-500">
                <th className="p-2">Hora</th><th className="p-2">Período</th><th className="p-2">Ponto</th><th className="p-2">Orador</th><th className="p-2">Grupo</th>
                <th className="p-2">Tipo</th><th className="p-2 text-right">Duração</th><th className="p-2 text-right">Atribuído</th><th className="p-2 text-right">Excesso</th>
              </tr></thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.iv.id} className="border-t border-slate-100">
                    <td className="tabular p-2">{hhmmss(x.iv.inicio)}</td><td className="p-2">{x.periodo}</td><td className="p-2">{x.ponto}</td>
                    <td className="p-2 font-semibold">{x.orador}</td><td className="p-2">{x.grupo}</td><td className="p-2">{x.tipo}</td>
                    <td className="tabular p-2 text-right">{x.iv.fim ? fmt((x.iv.duracao_s ?? 0) * 1000) : 'a decorrer'}</td>
                    <td className="tabular p-2 text-right">{x.iv.atribuido_s == null ? '—' : fmt(x.iv.atribuido_s * 1000)}</td>
                    <td className={`tabular p-2 text-right ${x.iv.excesso_s > 0 ? 'font-semibold text-excesso' : ''}`}>{x.iv.excesso_s > 0 ? fmt(x.iv.excesso_s * 1000) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card">
            <div className="mb-2 font-bold">Registo de ocorrências</div>
            <div className="text-sm">
              {d.markers.map((m) => (
                <div key={m.id} className="flex gap-3 border-t border-slate-100 py-1"><span className="tabular w-20 text-slate-500">{hhmmss(m.ts)}</span><span>{m.titulo}</span></div>
              ))}
            </div>
          </div>
        </div>
      )}
    </Page>
  )
}
