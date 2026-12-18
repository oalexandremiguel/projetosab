import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useClockSync, useTick } from '../lib/clock'
import { subscribeSync, syncStatus } from '../lib/offline'
import { getMesaStore, useMesa, MesaStore } from '../lib/mesa'
import { depthOf, regimentoWarnings } from '../lib/budgets'
import { fmt, fmtTimer, parseDuration, timerView } from '../lib/timer'
import { useTheme } from '../lib/theme'
import type { Group, Member, QueueEntry, Screen, Voto } from '../lib/types'
import { VOTO_COR, VOTO_LETRA, resultColor } from '../displays/Vote'
import { PERIODO_CURTO, SCREEN_NOME } from '../lib/types'
import { SalaView } from '../displays/SalaView'
import { OverlayView } from '../displays/OverlayView'
import { MiniStage } from '../displays/Stage'
import { liveSpent } from '../displays/useDisplay'
import { asset, fullUrl } from '../lib/base'

let syncCache = syncStatus()
function useSync() {
  return useSyncExternalStore(
    (l) => subscribeSync(() => { syncCache = syncStatus(); l() }) as unknown as () => void,
    () => syncCache,
  )
}

export function MesaPage() {
  const { slug, id = '' } = useParams()
  const store = useMesa(useMemo(() => getMesaStore(id), [id]))
  useClockSync(supabase)
  useTheme(store.data?.assembly.theme, store.data?.assembly.slug)
  useEffect(() => {
    document.title = 'Mesa · Hemiciclo'
  }, [])

  if (store.error) return <div className="p-10 text-red-700">{store.error}</div>
  if (store.loading || !store.data || !store.live) return <div className="p-10 text-slate-500">A carregar a sessão…</div>
  return <Mesa store={store} slug={slug!} />
}

function Mesa({ store, slug }: { store: MesaStore; slug: string }) {
  const now = useTick(100)
  const d = store.data!
  const live = store.live!
  const sync = useSync()
  const [preview, setPreview] = useState<'sala' | 'overlay' | null>(null)
  const [showHelp, setShowHelp] = useState(false)
  const [showVote, setShowVote] = useState(false)

  // atalhos de teclado
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (document.querySelector('[data-modal-open]')) return // os atalhos não atuam por trás de uma janela
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); store.undo(); return }
      if (e.metaKey || e.ctrlKey || e.altKey) return
      switch (e.key) {
        case ' ': e.preventDefault(); if (live.timer.status === 'idle') { const n = store.nextInQueue(); if (n) store.startFromQueue(n) } else store.pauseResume(); break
        case 'n': case 'N': store.next(); break
        case 't': case 'T': case 'Escape': store.stop(); break
        case '+': case '=': store.adjust(30000); break
        case '-': case '_': store.adjust(-30000); break
        case 'o': case 'O': store.setOverlay({ visivel: !store.overlay.visivel }); break
        case 'i': case 'I': store.setScreen(live.screen === 'intervalo' ? 'sessao' : 'intervalo'); break
        case 'ArrowDown': if (e.shiftKey) { e.preventDefault(); store.stepItem(1) } break
        case 'ArrowUp': if (e.shiftKey) { e.preventDefault(); store.stepItem(-1) } break
        case '?': setShowHelp((v) => !v); break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [store, live])

  const token = (k: 'sala' | 'overlay' | 'operador') => d.tokens.find((t) => t.kind === k)?.token

  return (
    <div className="flex h-screen flex-col bg-slate-100">
      {/* barra superior */}
      <header className="flex items-center gap-3 bg-white px-4 py-2 shadow-sm ring-1 ring-slate-200">
        <Link to={`/a/${slug}`} title="Voltar">{d.assembly.theme.logo_claro ? <img src={asset(d.assembly.theme.logo_claro)} alt="" className="h-8" /> : '←'}</Link>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-bold">{d.session.titulo}</div>
          <div className="text-xs text-slate-500">{SCREEN_NOME[live.screen]}</div>
        </div>
        <SyncBadge sync={sync} fromCache={store.fromCache} />
        <div className="flex gap-1 rounded-xl bg-slate-100 p-1">
          {(['espera', 'sessao', 'intervalo', 'suspensa', 'encerrada'] as Screen[]).map((s) => (
            <button key={s} onClick={() => (s !== 'encerrada' || confirm('Encerrar a sessão?')) && store.setScreen(s)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${live.screen === s ? 'bg-primaria text-white shadow' : 'text-slate-600 hover:bg-white'}`}>
              {{ espera: 'Espera', sessao: 'Em sessão', intervalo: 'Intervalo', suspensa: 'Suspensa', encerrada: 'Encerrada' }[s]}
            </button>
          ))}
        </div>
        <BroadcastButton store={store} now={now} />
        <button className={`!px-3 !py-1.5 text-sm ${store.currentVote() ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setShowVote(true)}>
          {store.currentVote()?.estado === 'aberta' ? '● Votação em curso' : store.currentVote() ? 'Votação (resultado)' : 'Votação'}
        </button>
        <button className="btn-ghost !px-3 !py-1.5 text-sm" onClick={() => setShowHelp((v) => !v)} title="Atalhos (?)">⌨</button>
        <Link className="btn-ghost !px-3 !py-1.5 text-sm" to={`/a/${slug}/s/${d.session.id}/relatorio`}>Relatório</Link>
      </header>

      {showVote && <VotePanel store={store} onClose={() => setShowVote(false)} />}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(240px,300px)_1fr_minmax(320px,400px)] gap-3 p-3">
        <AgendaPanel store={store} />
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
          <TimerPanel store={store} now={now} />
          <CountdownPanel store={store} now={now} />
          <PeriodAndBalances store={store} now={now} />
          <div className="card !p-4">
            <div className="mb-2 flex items-center gap-2">
              <div className="flex-1 text-sm font-bold">Transmissão e ecrãs</div>
              <button className={`rounded-lg px-4 py-2 text-sm font-bold text-white ${store.overlay.visivel ? 'bg-emerald-600' : 'bg-slate-400'}`}
                onClick={() => store.setOverlay({ visivel: !store.overlay.visivel })}>
                Overlay {store.overlay.visivel ? 'VISÍVEL' : 'escondido'} (O)
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {(['orador', 'ponto', 'intervalo'] as const).map((m) => (
                <button key={m} className={`rounded-lg px-3 py-1.5 ${store.overlay.modo === m ? 'bg-primaria text-white' : 'bg-slate-100'}`} onClick={() => store.setOverlay({ modo: m })}>
                  {{ orador: 'Orador', ponto: 'Ponto atual', intervalo: 'Intervalo' }[m]}
                </button>
              ))}
              <select className="rounded-lg bg-slate-100 px-2 py-1.5" value={store.overlay.posicao} onChange={(e) => store.setOverlay({ posicao: e.target.value as never })}>
                <option value="inferior-esquerdo">↙ Inferior esquerdo</option><option value="inferior-direito">↘ Inferior direito</option>
                <option value="superior-esquerdo">↖ Superior esquerdo</option><option value="superior-direito">↗ Superior direito</option>
              </select>
              <label className="flex items-center gap-1"><input type="checkbox" checked={!!store.overlay.banner} onChange={(e) => store.setOverlay({ banner: e.target.checked })} /> ticker do ponto (rodapé)</label>
              <label className="flex items-center gap-1"><input type="checkbox" checked={!!store.overlay.relogio} onChange={(e) => store.setOverlay({ relogio: e.target.checked })} /> relógio</label>
              {(d.assembly.theme.brasao || d.assembly.theme.logo_vertical) && (
                <label className="flex items-center gap-1"><input type="checkbox" checked={!!store.overlay.brasao} onChange={(e) => store.setOverlay({ brasao: e.target.checked })} /> brasão</label>
              )}
              <label className="flex items-center gap-1"><input type="checkbox" checked={d.session.config?.mostrar_saldos !== false} onChange={(e) => store.setShowBalances(e.target.checked)} /> saldos na sala</label>
              <div className="flex-1" />
              <button className={`rounded-lg px-3 py-1.5 ${preview === 'sala' ? 'bg-slate-800 text-white' : 'bg-slate-100'}`} onClick={() => setPreview(preview === 'sala' ? null : 'sala')}>Ver sala</button>
              <button className={`rounded-lg px-3 py-1.5 ${preview === 'overlay' ? 'bg-slate-800 text-white' : 'bg-slate-100'}`} onClick={() => setPreview(preview === 'overlay' ? null : 'overlay')}>Ver overlay</button>
              {(['sala', 'overlay', 'operador'] as const).map((k) => token(k) && (
                <a key={k} className="text-xs text-primaria underline" href={fullUrl(`/${k}/${token(k)}`)} target="_blank" rel="noreferrer">abrir {k}</a>
              ))}
            </div>
            <IdentPanel store={store} />
            {preview && (
              <div className="mt-3 overflow-hidden rounded-lg" style={preview === 'overlay' ? { background: 'repeating-conic-gradient(#ddd 0% 25%, #fff 0% 50%) 50% / 20px 20px' } : undefined}>
                <ResponsivePreview>
                  {(w) => (
                    <MiniStage width={w}>
                      {preview === 'sala'
                        ? <SalaView view={store.publicView()} theme={d.assembly.theme} assemblyNome={d.assembly.nome} now={now} poweredBy={d.assembly.powered_by} />
                        : <OverlayView view={store.publicView()} overlay={store.overlay} theme={d.assembly.theme} now={now} />}
                    </MiniStage>
                  )}
                </ResponsivePreview>
              </div>
            )}
          </div>
        </div>
        <QueuePanel store={store} />
      </div>
      {showHelp && <HelpOverlay onClose={() => setShowHelp(false)} />}
    </div>
  )
}

function ResponsivePreview({ children }: { children: (w: number) => React.ReactNode }) {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const [w, setW] = useState(600)
  useEffect(() => {
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return <div ref={setEl}>{children(w)}</div>
}

function SyncBadge({ sync, fromCache }: { sync: ReturnType<typeof syncStatus>; fromCache: boolean }) {
  const ok = sync.online && sync.pending === 0
  return (
    <div className={`flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${ok ? 'bg-emerald-100 text-emerald-800' : sync.online ? 'bg-amber-100 text-amber-800' : 'bg-red-100 text-red-800'}`}
      title={sync.lastError ?? ''}>
      <span className={`h-2.5 w-2.5 rounded-full ${ok ? 'bg-emerald-500' : sync.online ? 'bg-amber-500' : 'bg-red-500 pulse-soft'}`} />
      {ok ? 'Ligado' : sync.online ? `A sincronizar (${sync.pending})` : `Sem ligação · ${sync.pending} por enviar`}
      {fromCache && ' · cópia local'}
    </div>
  )
}

function BroadcastButton({ store, now }: { store: MesaStore; now: number }) {
  const sit = store.data!.sittings.find((s) => s.id === store.live!.sitting_id)
  if (sit?.inicio_emissao) {
    return <div className="rounded-lg bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700">● Emissão {fmt(now - new Date(sit.inicio_emissao).getTime())}</div>
  }
  return <button className="btn-danger !px-3 !py-1.5 text-sm" onClick={() => store.startBroadcast()}>● Início da emissão</button>
}

// ------------------------------------------------------------------ ordem de trabalhos
function AgendaPanel({ store }: { store: MesaStore }) {
  const live = store.live!
  const items = store.items
  const cur = store.currentItem()
  return (
    <div className="card flex min-h-0 flex-col !p-3">
      <div className="mb-2 flex items-center gap-2">
        <div className="flex-1 text-sm font-bold">Ordem de trabalhos</div>
        <button className="rounded-lg bg-slate-100 px-3 py-1.5 text-lg" title="Anterior (Shift+↑)" onClick={() => store.stepItem(-1)}>↑</button>
        <button className="rounded-lg bg-slate-100 px-3 py-1.5 text-lg" title="Seguinte (Shift+↓)" onClick={() => store.stepItem(1)}>↓</button>
      </div>
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
        {items.map((i) => (
          <button key={i.id} onClick={() => store.setItem(i.id)}
            className={`block w-full rounded-lg px-2 py-2 text-left text-sm transition ${i.id === live.item_id ? 'bg-primaria text-white shadow' : i.estado === 'concluido' ? 'text-slate-400 hover:bg-slate-50' : 'hover:bg-slate-100'}`}
            style={{ paddingLeft: 8 + depthOf(i) * 16 }}>
            {i.tipo === 'periodo'
              ? <span className="font-bold uppercase tracking-wide">{PERIODO_CURTO[i.periodo]}{i.periodo === 'abertura' || i.periodo === 'encerramento' ? '' : ''}</span>
              : <span>{i.numero ? <b>{i.numero}. </b> : null}{i.titulo}</span>}
          </button>
        ))}
      </div>
      {cur && (cur.tipo === 'periodo' || cur.tipo === 'ponto' || cur.parent_id) && (
        <button className="mt-2 rounded-lg border border-dashed border-slate-300 py-2 text-sm text-slate-600 hover:bg-slate-50" onClick={() => {
          const parent = cur.tipo === 'periodo' || cur.tipo === 'ponto' ? cur : store.data!.items.find((x) => x.id === cur.parent_id)!
          const t = prompt(parent.periodo === 'paod' ? 'Novo assunto do PAOD:' : `Novo sub-ponto de “${parent.titulo}”:`)
          if (t) { const it = store.addAgendaChild(parent, t, parent.periodo === 'paod' ? 'assunto' : 'fase'); store.setItem(it.id) }
        }}>+ {cur.periodo === 'paod' ? 'Assunto do PAOD' : 'Sub-ponto'}</button>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ cronómetro
const PHASE_STYLE: Record<string, string> = {
  idle: 'bg-slate-800', normal: 'bg-primaria', livre: 'bg-primaria', aviso: 'bg-aviso', excesso: 'bg-excesso',
}

function TimerPanel({ store, now }: { store: MesaStore; now: number }) {
  const d = store.data!
  const live = store.live!
  const t = live.timer
  const tv = timerView(t, now, (d.session.config?.aviso_s ?? 30) * 1000)
  const iv = store.currentIntervention()
  const type = store.typeById(iv?.intervention_type_id)
  const member = store.memberById(iv?.member_id)
  const group = store.groupById(member?.group_id)
  const next = store.nextInQueue()
  const paused = t.status === 'paused'
  const item = store.currentItem()

  return (
    <div className={`overflow-hidden rounded-2xl text-white shadow-lg transition-colors duration-300 ${PHASE_STYLE[paused ? 'idle' : tv.phase]}`}>
      <div className="flex items-start gap-4 px-6 pt-5">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm uppercase tracking-wider opacity-80">
            {item ? (item.tipo === 'periodo' ? PERIODO_CURTO[item.periodo] : `${item.numero ? 'Ponto ' + item.numero + ' · ' : ''}${item.titulo}`) : 'Escolha o ponto da ordem de trabalhos'}
          </div>
          {iv && t.status !== 'idle' ? (
            <>
              <div className="mt-1 flex items-center gap-3">
                {group && <span className="rounded-md px-2 py-0.5 text-sm font-bold" style={{ background: group.cor }}>{group.sigla}</span>}
                <span className="text-sm opacity-90">{type?.nome}</span>
              </div>
              <div className="truncate text-4xl font-bold">{store.speakerName(iv)}</div>
            </>
          ) : (
            <div className="mt-2 text-2xl font-semibold opacity-80">Ninguém a falar</div>
          )}
        </div>
        <div className="text-right">
          <div className={`digits text-[96px] leading-none ${paused ? 'opacity-60' : ''}`}>{fmtTimer(tv)}</div>
          <div className="text-sm opacity-80">
            {t.status === 'idle' ? '' : paused ? 'EM PAUSA' : tv.phase === 'excesso' ? 'EXCESSO' : tv.phase === 'livre' ? 'sem limite — a contar' : 'restante'}
            {t.alloc_ms != null && t.status !== 'idle' && <> · atribuído {fmt(t.alloc_ms)} · decorrido {fmt(tv.elapsed)}</>}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 bg-black/15 px-6 py-3">
        {t.status === 'idle' ? (
          <button className="rounded-xl bg-white px-6 py-4 text-xl font-bold text-slate-900 disabled:opacity-40" disabled={!next} onClick={() => next && store.startFromQueue(next)}>
            ▶ Iniciar {next ? `— ${store.speakerName(next)}` : '(inscreva alguém)'}
          </button>
        ) : (
          <>
            <button className="min-w-[150px] rounded-xl bg-white px-6 py-4 text-xl font-bold text-slate-900" onClick={() => store.pauseResume()}>
              {paused ? '▶ Retomar' : '❚❚ Pausar'}
            </button>
            <button className="rounded-xl bg-white/90 px-5 py-4 text-xl font-bold text-slate-900" onClick={() => store.stop()}>■ Terminar</button>
            <button className="rounded-xl bg-white/90 px-5 py-4 text-xl font-bold text-slate-900 disabled:opacity-40" disabled={!next} onClick={() => store.next()} title="N">
              ⏭ Próximo
            </button>
          </>
        )}
        <div className="flex-1" />
        <button className="rounded-xl bg-white/20 px-4 py-4 text-lg font-bold disabled:opacity-40" disabled={t.status === 'idle'} onClick={() => store.adjust(-30000)}>−30 s</button>
        <button className="rounded-xl bg-white/20 px-4 py-4 text-lg font-bold disabled:opacity-40" disabled={t.status === 'idle'} onClick={() => store.adjust(30000)}>+30 s</button>
        <button className="rounded-xl bg-white/20 px-4 py-4 text-lg font-bold disabled:opacity-40" disabled={!store.undoLabel} onClick={() => store.undo()}
          title={store.undoLabel ? `Anular: ${store.undoLabel} (Ctrl+Z)` : ''}>↶ Anular</button>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ contagem decrescente livre
const PRESETS = [1, 2, 3, 5, 10, 15]

/** Contagem decrescente simples: escreve-se o tempo, inicia-se, e pode acertar-se a meio sem parar. Aparece na sala e no overlay. */
/** Votação: cada membro presente com três quadrados (F, C, A); totais e resultado vão para a sala e o overlay. */
function VotePanel({ store, onClose }: { store: MesaStore; onClose: () => void }) {
  const d = store.data!
  const v = store.currentVote()
  const item = store.currentItem()
  const [titulo, setTitulo] = useState(() => v?.titulo ?? (item && item.tipo !== 'periodo' ? `${item.numero ? 'Ponto ' + item.numero + ' — ' : ''}${item.titulo}` : ''))
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const voters = store.voters()
  const presentes = new Set(v ? v.presentes : store.presentVoters().map((m) => m.id))
  const groups = [...d.groups.filter((g) => voters.some((m) => m.group_id === g.id))]
  const semGrupo = voters.filter((m) => !groups.some((g) => g.id === m.group_id))
  const blocos: { g: Group | null; ms: Member[] }[] = [
    ...groups.map((g) => ({ g, ms: voters.filter((m) => m.group_id === g.id) })),
    ...(semGrupo.length ? [{ g: null, ms: semGrupo }] : []),
  ]
  const aberta = v?.estado === 'aberta'
  const nPres = voters.filter((m) => presentes.has(m.id)).length
  const votaram = v ? v.favor + v.contra + v.abstencao : 0
  const previa = v ? store.voteMessage(v) : null
  const showing = !!store.live?.vote_show
  const VS: Voto[] = ['favor', 'contra', 'abstencao']

  return (
    <div data-modal-open className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-6" onClick={onClose}>
      <div className="w-full max-w-[1100px] rounded-2xl bg-white p-6 shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Votação">
        <div className="mb-4 flex items-center gap-3">
          <h2 className="flex-1 text-xl font-bold">Votação {v && <span className={`ml-2 rounded-full px-2 py-0.5 text-xs font-bold text-white ${aberta ? 'bg-red-600' : 'bg-slate-600'}`}>{aberta ? 'EM CURSO' : 'FECHADA'}</span>}</h2>
          {v && (
            <button className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${showing ? 'bg-emerald-600 text-white' : 'bg-slate-200'}`} onClick={() => store.voteShow(!showing)}>
              {showing ? 'Nos ecrãs ✓' : 'Mostrar nos ecrãs'}
            </button>
          )}
          <button className="rounded-lg bg-slate-100 px-3 py-1.5 text-sm" onClick={onClose} title="Fechar a janela (a votação continua)">✕</button>
        </div>

        <div className="mb-4 flex gap-2">
          <input className="input flex-1" placeholder="O que se vota (ex.: Ponto 3 — Aprovação da ata)" value={titulo} aria-label="O que se vota"
            onChange={(e) => setTitulo(e.target.value)} onBlur={() => v && titulo.trim() && titulo !== v.titulo && store.voteTitle(titulo.trim())} />
          {!v && <button className="btn-primary" onClick={() => store.voteOpen(titulo)}>▶ Abrir votação e mostrar</button>}
        </div>

        {v && (
          <div className="mb-4 grid grid-cols-4 gap-3 text-center">
            {VS.map((k) => (
              <div key={k} className="rounded-xl bg-slate-50 py-2">
                <div className="text-3xl font-bold" style={{ color: VOTO_COR[k] }}>{v[k]}</div>
                <div className="text-xs font-semibold uppercase text-slate-500">{{ favor: 'A favor', contra: 'Contra', abstencao: 'Abstenções' }[k]}</div>
              </div>
            ))}
            <div className="rounded-xl bg-slate-50 py-2">
              <div className="text-3xl font-bold text-slate-400">{nPres - votaram}</div>
              <div className="text-xs font-semibold uppercase text-slate-500">Por registar</div>
            </div>
          </div>
        )}

        {v && aberta && (
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-slate-500">Todos os presentes:</span>
            {VS.map((k) => (
              <button key={k} className="rounded-lg px-3 py-1.5 font-semibold text-white" style={{ background: VOTO_COR[k] }}
                onClick={() => store.voteMany(voters.filter((m) => presentes.has(m.id)).map((m) => m.id), k)}>
                {{ favor: 'A favor', contra: 'Contra', abstencao: 'Abstenção' }[k]}
              </button>
            ))}
            <button className="rounded-lg bg-slate-100 px-3 py-1.5" onClick={() => store.voteClear()}>Limpar</button>
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-2">
          {blocos.map(({ g, ms }) => (
            <div key={g?.id ?? 'sem'} className="rounded-xl border border-slate-200 p-3">
              <div className="mb-2 flex items-center gap-2">
                <span className="rounded-md px-2 py-0.5 text-sm font-bold text-white" style={{ background: g?.cor ?? '#64748b' }}>{g?.sigla ?? 'IND'}</span>
                <span className="flex-1 truncate text-sm text-slate-600">{g?.nome ?? 'Sem grupo'}</span>
                {v && aberta && VS.map((k) => (
                  <button key={k} title={`Grupo todo: ${k}`} className="h-7 rounded-md px-2 text-xs font-bold text-white" style={{ background: VOTO_COR[k] }}
                    onClick={() => store.voteMany(ms.filter((m) => presentes.has(m.id)).map((m) => m.id), k)}>
                    {VOTO_LETRA[k]}
                  </button>
                ))}
              </div>
              {ms.map((m) => {
                const pres = presentes.has(m.id)
                const cur = v?.votos[m.id] ?? null
                return (
                  <div key={m.id} className={`flex items-center gap-2 border-t border-slate-100 py-1.5 ${pres ? '' : 'opacity-40'}`}>
                    <span className="min-w-0 flex-1 truncate text-sm">{m.nome_ecra || m.nome}</span>
                    {v && pres && VS.map((k) => (
                      <button key={k} disabled={!aberta} aria-label={`${m.nome}: ${k}`} aria-pressed={cur === k}
                        className="flex h-8 w-8 items-center justify-center rounded-md border-2 text-xs font-bold transition-colors disabled:cursor-default"
                        style={{ borderColor: VOTO_COR[k], background: cur === k ? VOTO_COR[k] : 'transparent', color: cur === k ? '#fff' : VOTO_COR[k] }}
                        onClick={() => store.voteSet(m.id, k)}>
                        {VOTO_LETRA[k]}
                      </button>
                    ))}
                    {(!v || aberta) && (
                      <button className="ml-1 w-16 rounded-md bg-slate-100 px-1 py-1 text-[11px]" title="Presente / ausente nesta votação"
                        onClick={() => v ? store.votePresent(m.id, !pres) : undefined} disabled={!v}>
                        {pres ? 'presente' : 'ausente'}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
        {!v && <p className="mt-3 text-sm text-slate-500">Lista dos membros presentes segundo as Presenças da preparação (o executivo não vota). Depois de abrir, pode marcar ausências aqui.</p>}

        {v && (
          <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-4">
            <div className="flex-1 text-lg font-bold" style={{ color: resultColor(previa?.sentido) }}>{previa?.texto ?? 'Sem votos registados'}{aberta && previa ? ' (provisório)' : ''}</div>
            {aberta ? (
              <>
                <button className="rounded-lg bg-slate-100 px-3 py-2 text-sm" onClick={() => confirm('Anular esta votação?') && store.voteCancel()}>Anular</button>
                <button className="btn-primary" disabled={votaram === 0} onClick={() => store.voteClose()}>■ Encerrar e anunciar resultado</button>
              </>
            ) : (
              <>
                <button className="rounded-lg bg-slate-100 px-3 py-2 text-sm" onClick={() => store.voteReopen()}>Reabrir</button>
                <button className="btn-primary" onClick={() => { store.voteDone(); onClose() }}>Concluir (tirar dos ecrãs)</button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** Oráculo sem tempo: identifica quem está a falar (ex.: Presidente a conduzir os trabalhos) sem contar tempo. */
function IdentPanel({ store }: { store: MesaStore }) {
  const opts = store.identOptions()
  const [sel, setSel] = useState(() => opts[0]?.id ?? '')
  const base = opts.find((o) => o.id === sel)?.ident
  const [qualidade, setQualidade] = useState(base?.qualidade ?? '')
  const [legenda, setLegenda] = useState(base?.legenda ?? '')
  const pick = (id: string) => {
    setSel(id)
    const b = opts.find((o) => o.id === id)?.ident
    setQualidade(b?.qualidade ?? ''); setLegenda(b?.legenda ?? '')
  }
  const onAir = store.overlay.ident
  const putOnAir = () => {
    if (!base) return
    store.setOverlay({ ident: { ...base, qualidade: qualidade.trim() || null, legenda: legenda.trim() || null } })
  }
  return (
    <div className="mt-3 rounded-lg border border-slate-200 p-3">
      <div className="mb-2 flex items-center gap-2">
        <div className="flex-1 text-sm font-bold">Oráculo sem tempo <span className="font-normal text-slate-500">(ex.: condução dos trabalhos)</span></div>
        {onAir && <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-bold text-white">NO AR · {onAir.nome}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select className="rounded-lg bg-slate-100 px-2 py-1.5" value={sel} onChange={(e) => pick(e.target.value)} aria-label="Quem está a falar">
          {opts.map((o) => <option key={o.id} value={o.id}>{o.ident.nome}{o.ident.qualidade ? ` — ${o.ident.qualidade}` : ''}</option>)}
        </select>
        <input className="min-w-0 flex-1 rounded-lg bg-slate-100 px-2 py-1.5" placeholder="Qualidade (ex.: Presidente da Assembleia)" value={qualidade} onChange={(e) => setQualidade(e.target.value)} aria-label="Qualidade" />
        <input className="w-56 rounded-lg bg-slate-100 px-2 py-1.5" placeholder="Legenda (opcional)" value={legenda} onChange={(e) => setLegenda(e.target.value)} aria-label="Legenda" />
        <button className="rounded-lg bg-red-600 px-3 py-1.5 font-bold text-white disabled:opacity-40" disabled={!base} onClick={putOnAir}>
          {onAir ? '↻ Atualizar no ar' : '▶ Pôr no ar'}
        </button>
        {onAir && <button className="rounded-lg bg-slate-200 px-3 py-1.5" onClick={() => store.setOverlay({ ident: null })}>■ Tirar do ar</button>}
      </div>
      <p className="mt-1 text-xs text-slate-500">Aparece no overlay sem cronómetro. Sai sozinho quando se inicia um orador com tempo.</p>
    </div>
  )
}

function CountdownPanel({ store, now }: { store: MesaStore; now: number }) {
  const d = store.data!
  const c = store.live!.countdown
  const active = !!c && c.status !== 'idle'
  const [txt, setTxt] = useState('')
  const [titulo, setTitulo] = useState(c?.titulo ?? '')
  const [err, setErr] = useState(false)
  const tv = timerView(active ? c : null, now, (d.session.config?.aviso_s ?? 30) * 1000)
  const paused = c?.status === 'paused'

  const apply = (ms: number | null) => {
    if (ms == null) { setErr(true); return }
    setErr(false)
    store.countdownSet(ms, titulo.trim() || null)
    setTxt('')
  }

  return (
    <div className="card !p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="text-sm font-bold">Contagem decrescente</div>
        <span className="text-xs text-slate-500">aparece na sala e no overlay</span>
        <div className="flex-1" />
        {active && (
          <div className={`digits rounded-xl px-4 py-1 text-4xl text-white ${paused ? 'bg-slate-500' : tv.phase === 'excesso' ? 'bg-excesso' : tv.phase === 'aviso' ? 'bg-aviso' : 'bg-primaria'}`}
            data-testid="countdown-mesa">
            {fmtTimer(tv)}
          </div>
        )}
      </div>
      <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); apply(parseDuration(txt)) }}>
        <input className="input !w-44" placeholder="Título (opcional)" value={titulo} onChange={(e) => setTitulo(e.target.value)} />
        <input className={`input !w-28 tabular ${err ? '!border-red-500' : ''}`} placeholder="m:ss" value={txt} aria-label="Tempo"
          onChange={(e) => { setTxt(e.target.value); setErr(false) }} />
        <button className="btn-primary !py-2" type="submit">{active ? 'Acertar para' : '▶ Iniciar'}</button>
        {PRESETS.map((m) => (
          <button key={m} type="button" className="rounded-lg bg-slate-100 px-2.5 py-2 text-sm font-semibold hover:bg-slate-200" onClick={() => apply(m * 60_000)}>{m} min</button>
        ))}
      </form>
      {err && <div className="mt-1 text-xs text-red-700">Escreva o tempo como 3 (minutos), 2:30 ou 90s.</div>}
      {active && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn-ghost !py-2" onClick={() => store.countdownPauseResume()}>{paused ? '▶ Retomar' : '❚❚ Pausar'}</button>
          <button className="btn-ghost !py-2" onClick={() => store.countdownAdjust(-30_000)}>−30 s</button>
          <button className="btn-ghost !py-2" onClick={() => store.countdownAdjust(30_000)}>+30 s</button>
          <button className="btn-ghost !py-2" onClick={() => store.countdownStop()}>■ Parar</button>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ período e saldos
function PeriodAndBalances({ store, now }: { store: MesaStore; now: number }) {
  const live = store.live!
  const pu = store.periodUse()
  const item = store.currentItem()
  const balances = store.groupBalances()
  const exec = store.executiveBalance()
  const warn: string[] = []
  let periodRest: number | null = null
  if (pu && pu.total_s != null) {
    const spent = liveSpent(pu.spent_ms, pu.live, live.timer, now)
    periodRest = pu.total_s * 1000 - spent
    if (pu.max_s != null && spent > pu.max_s * 1000) warn.push(`O ${PERIODO_CURTO[item!.periodo]} ultrapassou o máximo de ${fmt(pu.max_s * 1000)} previsto no Regimento.`)
    else if (!pu.budget.alargado && pu.budget.segundos_alargamento > 0 && periodRest < 0) warn.push(`Tempo do período esgotado — pode alargar até ${fmt((pu.max_s ?? 0) * 1000)}.`)
  }
  return (
    <div className="card !p-4">
      {pu && (
        <div className="mb-3 flex items-center gap-4">
          <div className="flex-1">
            <div className="text-xs font-semibold uppercase text-slate-500">{item ? PERIODO_CURTO[item.periodo] : ''} — tempo restante do período</div>
            <div className="mt-1 h-3 overflow-hidden rounded-full bg-slate-200">
              {pu.total_s != null && (
                <div className={`h-full ${periodRest! < 0 ? 'bg-excesso' : 'bg-primaria'}`} style={{ width: `${Math.max(0, Math.min(100, (periodRest! / (pu.total_s * 1000)) * 100))}%` }} />
              )}
            </div>
          </div>
          <div className={`digits text-3xl ${periodRest != null && periodRest < 0 ? 'text-excesso' : ''}`}>
            {periodRest == null ? '—' : periodRest < 0 ? '+' + fmt(-periodRest) : fmt(periodRest, 'down')}
          </div>
          {pu.budget.segundos_alargamento > 0 && (
            <button className={pu.budget.alargado ? 'btn-primary !py-2 text-sm' : 'btn-ghost !py-2 text-sm'} onClick={() => store.extendBudget(pu.budget)}>
              {pu.budget.alargado ? `Alargado (+${fmt(pu.budget.segundos_alargamento * 1000)})` : `Alargar +${fmt(pu.budget.segundos_alargamento * 1000)}`}
            </button>
          )}
        </div>
      )}
      {warn.map((w) => <div key={w} className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">⚠ {w}</div>)}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-4">
        {balances.map(({ group, use }) => {
          const spent = use ? liveSpent(use.spent_ms, use.live, live.timer, now) : 0
          const rest = use?.total_s != null ? use.total_s * 1000 - spent : null
          return (
            <div key={group.id} className={`rounded-xl border-l-4 bg-slate-50 px-3 py-2 ${use?.live && live.timer.status === 'running' ? 'ring-2 ring-primaria' : ''}`} style={{ borderColor: group.cor }}>
              <div className="flex items-center justify-between text-xs font-bold"><span>{group.sigla}</span><span className="font-normal text-slate-400">{group.n_eleitos} el.</span></div>
              <div className={`digits text-2xl ${rest != null && rest < 0 ? 'text-excesso' : ''}`}>{rest == null ? (use ? fmt(spent) : '—') : rest < 0 ? '−' + fmt(-rest) : fmt(rest, 'down')}</div>
              <div className="text-[11px] text-slate-400">{use ? (rest == null ? 'gasto (sem limite)' : `de ${fmt(use.total_s! * 1000)} · ${use.budget.ambito === 'ponto' ? 'ponto' : use.budget.ambito === 'periodo' ? 'período' : 'sessão'}`) : 'sem bolsa'}</div>
            </div>
          )
        })}
        {exec && (
          <div className={`rounded-xl border-l-4 border-slate-700 bg-slate-50 px-3 py-2 ${exec.live && live.timer.status === 'running' ? 'ring-2 ring-primaria' : ''}`}>
            <div className="text-xs font-bold">Executivo</div>
            {(() => {
              const spent = liveSpent(exec.spent_ms, exec.live, live.timer, now)
              const rest = exec.total_s != null ? exec.total_s * 1000 - spent : null
              return <div className={`digits text-2xl ${rest != null && rest < 0 ? 'text-excesso' : ''}`}>{rest == null ? fmt(spent) : fmt(rest, 'down')}</div>
            })()}
            <div className="text-[11px] text-slate-400">{exec.total_s == null ? 'gasto (sem limite)' : 'restante'}</div>
          </div>
        )}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ inscrições
type Picker = { kind: 'grupo'; group: Group } | { kind: 'executivo' } | { kind: 'publico' } | { kind: 'convidado' } | null

function QueuePanel({ store }: { store: MesaStore }) {
  const d = store.data!
  const live = store.live!
  const item = store.currentItem()
  const [typeId, setTypeId] = useState<string>(() => store.typeByCode('intervencao')?.id ?? d.types[0]?.id)
  const [picker, setPicker] = useState<Picker>(null)
  const [pending, setPending] = useState<{ entry: Omit<QueueEntry, 'id' | 'assembly_id' | 'session_id' | 'ordem' | 'estado'>; warnings: string[] } | null>(null)
  const queue = d.queue.filter((q) => q.agenda_item_id === live.item_id && q.estado === 'inscrito').sort((a, b) => a.ordem - b.ordem)
  const done = store.activeInterventions().filter((i) => i.agenda_item_id === live.item_id && i.fim).slice(-4).reverse()
  const type = store.typeById(typeId)

  // no período do público, o tipo por omissão é "Intervenção do público"
  useEffect(() => {
    if (item?.periodo === 'publico') {
      const pt = item.tipo === 'fase' ? store.typeByCode('mesa_respostas') : store.typeByCode('publico')
      if (pt) setTypeId(pt.id)
    } else if (type?.codigo === 'publico' || type?.codigo === 'mesa_respostas') {
      setTypeId(store.typeByCode('intervencao')!.id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id])

  const add = (who: { member?: Member; guest_id?: string; public_speaker_id?: string }, force = false) => {
    if (!item) return alert('Escolha primeiro o ponto da ordem de trabalhos.')
    let tid = typeId
    const m = who.member
    // membro do executivo com "Intervenção" → tipo do executivo
    if (m && (m.papel === 'presidente_junta' || m.papel === 'vogal_executivo') && store.typeById(tid)?.codigo === 'intervencao') {
      tid = store.typeByCode('executivo')?.id ?? tid
    }
    const t = store.typeById(tid)
    const lastIv = [...store.activeInterventions()].filter((i) => i.agenda_item_id === item.id).pop()
    const entry = {
      agenda_item_id: item.id, member_id: m?.id ?? null, guest_id: who.guest_id ?? null, public_speaker_id: who.public_speaker_id ?? null,
      group_id: m?.group_id ?? null, intervention_type_id: tid, em_resposta_a: t?.regras.liga_a_anterior ? lastIv?.id ?? null : null,
    }
    const warnings = force ? [] : regimentoWarnings({
      type: t, groupId: entry.group_id, itemId: item.id, types: d.types, queue: d.queue, interventions: store.activeInterventions(), emRespostaA: entry.em_resposta_a,
    })
    if (warnings.length) return setPending({ entry, warnings })
    store.addToQueue(entry)
    setPicker(null)
  }

  const typeButtons = d.types.filter((t) => t.ativo)
  const execMembers = d.members.filter((m) => m.ativo && (m.papel === 'presidente_junta' || m.papel === 'vogal_executivo'))

  return (
    <div className="card flex min-h-0 flex-col !p-3">
      <div className="mb-2 text-sm font-bold">Inscrições {item ? <span className="font-normal text-slate-500">· {item.tipo === 'periodo' ? PERIODO_CURTO[item.periodo] : item.titulo}</span> : null}</div>

      <div className="min-h-[120px] flex-1 space-y-1 overflow-y-auto">
        {queue.length === 0 && <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-400">Sem inscrições neste ponto.</div>}
        {queue.map((q, i) => {
          const m = store.memberById(q.member_id)
          const g = store.groupById(q.group_id)
          const t = store.typeById(q.intervention_type_id)
          return (
            <div key={q.id} className={`flex items-center gap-2 rounded-lg px-2 py-2 ${i === 0 ? 'bg-primaria/10 ring-1 ring-primaria/30' : 'bg-slate-50'}`}>
              <span className="w-5 text-center text-xs text-slate-400">{i + 1}</span>
              <span className="h-8 w-1.5 rounded-full" style={{ background: g?.cor ?? '#94a3b8' }} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">{m ? (m.nome_ecra || m.nome) : store.speakerName(q)}</div>
                <div className="truncate text-xs text-slate-500">{g?.sigla ? g.sigla + ' · ' : ''}{t?.nome}{t?.tempo_fixo_s ? ` · ${fmt(t.tempo_fixo_s * 1000)}` : ''}{q.em_resposta_a ? ' · em resposta' : ''}</div>
              </div>
              <button className="rounded px-1.5 text-slate-400 hover:bg-white" onClick={() => store.move(q, -1)} title="Subir">↑</button>
              <button className="rounded px-1.5 text-slate-400 hover:bg-white" onClick={() => store.move(q, 1)} title="Descer">↓</button>
              <button className="rounded px-1.5 text-red-400 hover:bg-white" onClick={() => store.withdraw(q)} title="Retirar">✕</button>
              <button className="rounded-lg bg-primaria px-2.5 py-1.5 text-sm font-bold text-white" onClick={() => store.startFromQueue(q)} title="Dar a palavra">▶</button>
            </div>
          )
        })}
        {done.length > 0 && (
          <div className="pt-2">
            <div className="text-[11px] font-semibold uppercase text-slate-400">Já falaram</div>
            {done.map((i) => (
              <div key={i.id} className="flex justify-between text-xs text-slate-500">
                <span className="truncate">{i.orador_nome} · {store.typeById(i.intervention_type_id)?.nome}</span>
                <span className={`tabular ${i.excesso_s > 0 ? 'text-excesso' : ''}`}>{fmt((i.duracao_s ?? 0) * 1000)}{i.excesso_s > 0 ? ` (+${fmt(i.excesso_s * 1000)})` : ''}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* adicionar em 2 toques: (tipo) → grupo → membro */}
      <div className="mt-3 border-t border-slate-200 pt-3">
        <div className="mb-2 flex flex-wrap gap-1">
          {typeButtons.map((t) => (
            <button key={t.id} onClick={() => setTypeId(t.id)}
              className={`rounded-full px-2.5 py-1 text-xs font-semibold ${t.id === typeId ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600'}`}>{t.nome}</button>
          ))}
        </div>
        {!picker ? (
          <div className="grid grid-cols-3 gap-2">
            {d.groups.map((g) => (
              <button key={g.id} className="rounded-xl py-3 text-base font-bold text-white shadow-sm" style={{ background: g.cor }} onClick={() => setPicker({ kind: 'grupo', group: g })}>{g.sigla}</button>
            ))}
            <button className="rounded-xl bg-slate-700 py-3 text-sm font-bold text-white" onClick={() => setPicker({ kind: 'executivo' })}>Executivo</button>
            <button className="rounded-xl bg-slate-500 py-3 text-sm font-bold text-white" onClick={() => setPicker({ kind: 'publico' })}>Público</button>
            <button className="rounded-xl bg-slate-400 py-3 text-sm font-bold text-white" onClick={() => setPicker({ kind: 'convidado' })}>Convidado</button>
          </div>
        ) : (
          <div>
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold">{picker.kind === 'grupo' ? picker.group.nome : picker.kind[0].toUpperCase() + picker.kind.slice(1)} · {type?.nome}</span>
              <button className="text-primaria underline" onClick={() => setPicker(null)}>voltar</button>
            </div>
            <div className="grid max-h-56 grid-cols-2 gap-1.5 overflow-y-auto">
              {picker.kind === 'grupo' && d.members.filter((m) => m.ativo && m.group_id === picker.group.id).map((m) => (
                <button key={m.id} className="rounded-lg bg-slate-100 px-2 py-2.5 text-left text-sm font-semibold hover:bg-slate-200" onClick={() => add({ member: m })}>
                  {m.nome_ecra || m.nome}{m.papel.startsWith('mesa') && <span className="block text-[10px] font-normal text-slate-500">membro da Mesa — sai da Mesa</span>}
                </button>
              ))}
              {picker.kind === 'executivo' && execMembers.map((m) => (
                <button key={m.id} className="rounded-lg bg-slate-100 px-2 py-2.5 text-left text-sm font-semibold hover:bg-slate-200" onClick={() => add({ member: m })}>{m.nome_ecra || m.nome}</button>
              ))}
              {picker.kind === 'publico' && (
                <>
                  {d.publicSpeakers.map((p) => (
                    <button key={p.id} className="rounded-lg bg-slate-100 px-2 py-2.5 text-left text-sm font-semibold hover:bg-slate-200" onClick={() => add({ public_speaker_id: p.id })}>
                      {p.nome}<span className="block text-[10px] font-normal text-slate-500">{p.autoriza_nome ? 'nome autorizado' : 'aparece “Munícipe”'}</span>
                    </button>
                  ))}
                  <button className="rounded-lg border border-dashed border-slate-300 px-2 py-2.5 text-sm" onClick={() => {
                    const nome = prompt('Nome do munícipe:')
                    if (!nome) return
                    const ok = confirm('Autoriza mostrar o nome na sala e na transmissão?\n(OK = sim, Cancelar = aparece “Munícipe”)')
                    const p = store.addPublicSpeaker(nome, '', ok)
                    add({ public_speaker_id: p.id })
                  }}>+ Novo munícipe</button>
                </>
              )}
              {picker.kind === 'convidado' && (
                <>
                  {d.guests.map((g) => (
                    <button key={g.id} className="rounded-lg bg-slate-100 px-2 py-2.5 text-left text-sm font-semibold hover:bg-slate-200" onClick={() => add({ guest_id: g.id })}>
                      {g.nome}<span className="block text-[10px] font-normal text-slate-500">{g.qualidade}</span>
                    </button>
                  ))}
                  <button className="rounded-lg border border-dashed border-slate-300 px-2 py-2.5 text-sm" onClick={() => {
                    const nome = prompt('Nome do convidado:')
                    if (!nome) return
                    const q = prompt('Qualidade (ex.: Representante dos requerentes):') ?? ''
                    const g = store.addGuest(nome, q, true)
                    add({ guest_id: g.id })
                  }}>+ Novo convidado</button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {pending && (
        <div className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-300">
          <div className="font-bold">Aviso do Regimento</div>
          {pending.warnings.map((w) => <div key={w}>• {w}</div>)}
          <div className="mt-2 flex gap-2">
            <button className="btn-ghost !py-1.5 text-sm" onClick={() => setPending(null)}>Cancelar</button>
            <button className="btn-primary !py-1.5 text-sm" onClick={() => { store.addToQueue(pending.entry); setPending(null); setPicker(null) }}>Inscrever mesmo assim</button>
          </div>
        </div>
      )}
    </div>
  )
}

function HelpOverlay({ onClose }: { onClose: () => void }) {
  const keys: [string, string][] = [
    ['Espaço', 'Iniciar o próximo / pausar / retomar'], ['N', 'Próximo orador (termina o atual)'], ['T ou Esc', 'Terminar intervenção'],
    ['+ / −', '+30 s / −30 s ao tempo atribuído'], ['Ctrl/⌘ + Z', 'Anular a última ação'], ['O', 'Mostrar/esconder overlay'],
    ['I', 'Intervalo / retomar'], ['Shift + ↑/↓', 'Ponto anterior / seguinte'], ['?', 'Esta ajuda'],
  ]
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="card w-[480px]" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 text-lg font-bold">Atalhos de teclado</div>
        {keys.map(([k, v]) => (
          <div key={k} className="flex justify-between border-t border-slate-100 py-1.5 text-sm"><kbd className="rounded bg-slate-100 px-2 font-mono">{k}</kbd><span>{v}</span></div>
        ))}
        <p className="mt-3 text-xs text-slate-500">O cronómetro nunca corta a palavra: quando o tempo acaba passa a vermelho e conta o excesso.</p>
      </div>
    </div>
  )
}
