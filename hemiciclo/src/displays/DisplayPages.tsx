import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useTick } from '../lib/clock'
import { anon } from '../lib/supabase'
import type { Overlay } from '../lib/types'
import { OverlayView } from './OverlayView'
import { SalaView } from './SalaView'
import { MiniStage, Stage } from './Stage'
import { useDisplay } from './useDisplay'

function Invalid() {
  return (
    <div className="flex h-screen items-center justify-center bg-slate-900 text-xl text-white">
      Ligação inválida ou regenerada. Peça um novo link à Mesa.
    </div>
  )
}

export function SalaPage() {
  const { token = '' } = useParams()
  const { init, view, connected, invalid } = useDisplay(token)
  const now = useTick(100)
  const [hint, setHint] = useState(true)
  const [cursor, setCursor] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    document.title = 'Sala · Hemiciclo'
    const t = setTimeout(() => setHint(false), 8000)
    const onMove = () => {
      setCursor(true)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setCursor(false), 2500)
    }
    window.addEventListener('mousemove', onMove)
    return () => {
      clearTimeout(t)
      window.removeEventListener('mousemove', onMove)
    }
  }, [])

  if (invalid) return <Invalid />
  const goFull = () => {
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => {})
    setHint(false)
  }
  return (
    <div className={`fixed inset-0 bg-black ${cursor ? '' : 'no-cursor'}`} onDoubleClick={goFull} onClick={() => hint && goFull()}>
      <Stage>
        <SalaView view={view} theme={init?.assembly.theme ?? {}} assemblyNome={init?.assembly.nome ?? ''} now={now}
          poweredBy={init?.assembly.powered_by ?? true} connected={connected} />
      </Stage>
      {hint && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 rounded-full bg-white/90 px-5 py-2 text-sm text-slate-800 shadow">
          Clique para ecrã inteiro · duplo clique alterna
        </div>
      )}
    </div>
  )
}

export function OverlayPage() {
  const { token = '' } = useParams()
  const { init, view, overlay, invalid } = useDisplay(token)
  const now = useTick(100)
  useEffect(() => {
    document.title = 'Overlay · Hemiciclo'
    document.documentElement.style.background = 'transparent'
    document.body.style.background = 'transparent'
  }, [])
  if (invalid) return null
  return (
    <div className="fixed inset-0 overflow-hidden" style={{ background: 'transparent' }}>
      <Stage fit="width">
        <OverlayView view={view} overlay={overlay} theme={init?.assembly.theme ?? {}} now={now} />
      </Stage>
    </div>
  )
}

/** Vista simples para o técnico de transmissão: só mostra/esconde e muda o overlay. Não mexe nos tempos. */
export function OperadorPage() {
  const { token = '' } = useParams()
  const { init, view, overlay, connected, invalid } = useDisplay(token)
  const now = useTick(200)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [local, setLocal] = useState<Overlay | null>(null)
  useEffect(() => {
    document.title = 'Operador · Hemiciclo'
  }, [])
  useEffect(() => {
    if (overlay) setLocal(null)
  }, [overlay])
  if (invalid) return <Invalid />
  const o: Overlay = { visivel: false, modo: 'orador', posicao: 'inferior-esquerdo', escala: 1, ...(overlay ?? {}), ...(local ?? {}) }

  const set = async (patch: Partial<Overlay>) => {
    setLocal({ ...o, ...patch })
    setBusy(true)
    setErr(null)
    const { error } = await anon.rpc('operator_set_overlay', { p_token: token, p_patch: patch })
    setBusy(false)
    if (error) setErr('Não foi possível alterar (sem ligação?). Tente de novo.')
  }

  const Opt = <K extends keyof Overlay>({ k, v, label }: { k: K; v: Overlay[K]; label: string }) => (
    <button className={o[k] === v ? 'btn-primary' : 'btn-ghost'} onClick={() => set({ [k]: v } as Partial<Overlay>)}>{label}</button>
  )

  return (
    <div className="min-h-screen bg-slate-100 p-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm text-slate-500">Operador de transmissão</div>
            <h1 className="text-2xl font-bold">{init?.assembly.nome ?? '…'}</h1>
          </div>
          <span className={`rounded-full px-3 py-1 text-sm font-semibold ${connected ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
            {connected ? 'Ligado' : 'Sem ligação'}
          </span>
        </div>

        <div className="card">
          <button
            className={`w-full rounded-2xl py-8 text-3xl font-bold text-white transition ${o.visivel ? 'bg-emerald-600' : 'bg-slate-500'}`}
            onClick={() => set({ visivel: !o.visivel })} disabled={busy}
          >
            {o.visivel ? 'Overlay VISÍVEL — clique para esconder' : 'Overlay escondido — clique para mostrar'}
          </button>
          <div className="mt-5 grid gap-4 md:grid-cols-3">
            <div>
              <div className="label">Conteúdo</div>
              <div className="flex flex-wrap gap-2">
                <Opt k="modo" v="orador" label="Orador" />
                <Opt k="modo" v="ponto" label="Ponto" />
                <Opt k="modo" v="intervalo" label="Intervalo" />
              </div>
            </div>
            <div>
              <div className="label">Posição</div>
              <div className="flex flex-wrap gap-2">
                <Opt k="posicao" v="inferior-esquerdo" label="↙ Inf. esq." />
                <Opt k="posicao" v="inferior-direito" label="↘ Inf. dir." />
                <Opt k="posicao" v="superior-esquerdo" label="↖ Sup. esq." />
                <Opt k="posicao" v="superior-direito" label="↗ Sup. dir." />
              </div>
            </div>
            <div>
              <div className="label">Tamanho e extras</div>
              <div className="flex flex-wrap gap-2">
                <Opt k="escala" v={0.8} label="80%" />
                <Opt k="escala" v={1} label="100%" />
                <Opt k="escala" v={1.2} label="120%" />
                <button className={o.banner ? 'btn-primary' : 'btn-ghost'} onClick={() => set({ banner: !o.banner })}>Ticker do ponto (rodapé)</button>
                <button className={o.relogio ? 'btn-primary' : 'btn-ghost'} onClick={() => set({ relogio: !o.relogio })}>Relógio</button>
                <button className={o.brasao ? 'btn-primary' : 'btn-ghost'} onClick={() => set({ brasao: !o.brasao })}>Brasão</button>
                {o.ident && <button className="btn-ghost" onClick={() => set({ ident: null })}>Tirar oráculo: {o.ident.nome}</button>}
              </div>
            </div>
          </div>
          {err && <div className="mt-3 text-sm text-red-700">{err}</div>}
        </div>

        <div className="card">
          <div className="label">Pré-visualização (fundo xadrez = transparente)</div>
          <div className="overflow-hidden rounded-lg" style={{ background: 'repeating-conic-gradient(#ddd 0% 25%, #fff 0% 50%) 50% / 24px 24px' }}>
            <MiniStage width={900}>
              <OverlayView view={view} overlay={o} theme={init?.assembly.theme ?? {}} now={now} />
            </MiniStage>
          </div>
          <p className="mt-3 text-sm text-slate-500">
            No OBS: Fonte → Browser → URL do overlay, 1920 × 1080, sem CSS personalizado. Marque “Atualizar o browser quando a cena fica ativa”.
          </p>
        </div>
      </div>
    </div>
  )
}
