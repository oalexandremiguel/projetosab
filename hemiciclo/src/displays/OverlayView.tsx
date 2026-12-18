import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { fmtTimer, timerView } from '../lib/timer'
import type { Overlay, PublicView, Theme } from '../lib/types'
import { asset } from '../lib/base'
import { Show, Swap } from './Motion'
import { VoteOverlay } from './Vote'

const PHASE_COLOR: Record<string, string> = {
  idle: 'var(--c-primaria)', normal: 'var(--c-primaria)', livre: 'var(--c-primaria)',
  aviso: 'var(--c-aviso)', excesso: 'var(--c-excesso)',
}
const SHADOW = 'shadow-[0_12px_40px_rgba(0,0,0,.35)]'

/** Medidas do rodapé (palco 1920×1080). O lower third sobe para ficar por cima do ticker. */
const MARGEM_X = 96
const TICKER_BOTTOM = 48
const TICKER_H = 76
const LT_BOTTOM = 80
const LT_BOTTOM_COM_TICKER = TICKER_BOTTOM + TICKER_H + 24
type Corner = 'inferior-esquerdo' | 'inferior-direito' | 'superior-esquerdo' | 'superior-direito'
const BUG_TOP = 56
const BUG_H = 96
const CORNERS: Corner[] = ['inferior-esquerdo', 'inferior-direito', 'superior-esquerdo', 'superior-direito']

/** Overlay da transmissão (fundo transparente, 1920×1080): lower third + ticker do ponto em rodapé. */
export function OverlayView({ view, overlay, theme, now }: { view: PublicView | null; overlay: Overlay | null; theme: Theme; now: number }) {
  const o: Overlay = { visivel: false, modo: 'orador', posicao: 'inferior-esquerdo', escala: 1, ...(overlay ?? {}) }
  const tv = timerView(view?.timer, now, view?.aviso_ms ?? 30000)
  const sp = view?.speaker && tv.phase !== 'idle' ? view.speaker : null
  const paused = view?.timer?.status === 'paused'
  const screen = view?.screen ?? 'espera'
  const cd = view?.countdown ?? null
  const cv = timerView(cd, now, view?.aviso_ms ?? 30000)
  const cdOn = !!cd && cv.phase !== 'idle'
  const item = view?.item ?? null
  const emSessao = screen === 'sessao'

  // lower third: o que mostrar
  const ident = o.ident ?? null
  const vote = view?.votacao ?? null
  let lt: 'orador' | 'intervalo' | 'contagem' | 'ident' | 'votacao' | null = null
  if (vote) lt = 'votacao'
  else if (screen === 'intervalo' || screen === 'suspensa') lt = 'intervalo'
  else if (ident) lt = 'ident'
  else if (emSessao && o.modo === 'intervalo') lt = 'intervalo'
  else if (emSessao && o.modo === 'orador' && sp) lt = 'orador'
  else if (emSessao && cdOn) lt = 'contagem'
  if (!o.visivel && lt !== 'ident' && lt !== 'votacao') lt = null // oráculo sem tempo e votação vão para o ar à parte

  // ticker do ponto: com o ticker ligado ou no modo "Ponto atual"
  const tickerOn = !vote && o.visivel && emSessao && !!item && o.modo !== 'intervalo' && (!!o.banner || o.modo === 'ponto')
  // o lower third só desce depois de o ticker acabar de sair (nunca se sobrepõem)
  const raised = useHold(tickerOn, 650)

  const ltKey = lt === 'votacao' ? `votacao:${vote!.id}` : lt === 'ident' ? `ident:${ident!.nome}|${ident!.qualidade ?? ''}|${ident!.legenda ?? ''}` : lt === 'orador' ? `orador:${sp!.nome}|${sp!.tipo}|${sp!.grupo?.sigla ?? ''}` : lt === 'intervalo' ? `intervalo:${screen}` : lt
  // relógio e brasão (canto superior esquerdo)
  const brasaoSrc = theme.brasao || theme.logo_vertical || null
  const showBrasao = !!o.brasao && !!brasaoSrc
  const showRelogio = !!o.relogio
  const bugOn = showBrasao || showRelogio
  const bugDown = useHold(bugOn, 650)
  const accent = PHASE_COLOR[paused ? 'normal' : tv.phase]

  const ltContent = (
    <>
      {lt === 'orador' && sp && (
        <div className={`flex items-stretch overflow-hidden rounded-[18px] ${SHADOW}`}>
          <div className="w-[10px]" style={{ background: sp.grupo?.cor ?? 'var(--c-destaque)' }} />
          <div className="flex min-w-[560px] max-w-[900px] flex-col justify-center bg-white px-8 py-5 text-slate-900">
            <div className="flex items-center gap-3 text-[22px] font-semibold uppercase tracking-wider" style={{ color: 'var(--c-primaria)' }}>
              {sp.grupo && <span className="rounded-md px-2 py-0.5 text-white" style={{ background: sp.grupo.cor }}>{sp.grupo.sigla}</span>}
              <span>{sp.tipo}</span>
            </div>
            <div className="mt-1 truncate text-[46px] font-bold leading-tight" style={{ fontFamily: 'var(--f-titulos)' }}>{sp.nome}</div>
            {(sp.qualidade || sp.grupo?.nome) && <div className="truncate text-[24px] text-slate-500">{sp.qualidade ?? sp.grupo?.nome}</div>}
          </div>
          <div className="flex min-w-[230px] flex-col items-center justify-center px-6 text-white transition-colors duration-500" style={{ background: accent }}>
            <div className={`digits text-[72px] leading-none transition-opacity duration-500 ${paused ? 'opacity-60' : ''}`}>{fmtTimer(tv)}</div>
            <Swap id={paused ? 'pausa' : tv.phase === 'excesso' ? 'excedido' : tv.phase === 'livre' ? 'decorrido' : 'restante'} variant="up" ms={350} className="mt-1 justify-items-center">
              <div className="text-[18px] font-semibold uppercase tracking-widest opacity-90">
                {paused ? 'pausa' : tv.phase === 'excesso' ? 'excedido' : tv.phase === 'livre' ? 'decorrido' : 'restante'}
              </div>
            </Swap>
          </div>
        </div>
      )}
      {lt === 'votacao' && vote && <VoteOverlay v={vote} />}
      {lt === 'ident' && ident && (
        <div className={`flex items-stretch overflow-hidden rounded-[18px] ${SHADOW}`}>
          <div className="w-[10px]" style={{ background: ident.grupo?.cor ?? 'var(--c-primaria)' }} />
          <div className="flex min-w-[560px] max-w-[1100px] flex-col justify-center bg-white px-8 py-5 text-slate-900">
            {(ident.legenda || ident.grupo) && (
              <div className="flex items-center gap-3 text-[22px] font-semibold uppercase tracking-wider" style={{ color: 'var(--c-primaria)' }}>
                {ident.grupo && <span className="rounded-md px-2 py-0.5 text-white" style={{ background: ident.grupo.cor }}>{ident.grupo.sigla}</span>}
                {ident.legenda && <span>{ident.legenda}</span>}
              </div>
            )}
            <div className="mt-1 truncate text-[46px] font-bold leading-tight" style={{ fontFamily: 'var(--f-titulos)' }}>{ident.nome}</div>
            {ident.qualidade && <div className="truncate text-[24px] text-slate-500">{ident.qualidade}</div>}
          </div>
        </div>
      )}
      {lt === 'intervalo' && (
        <div className={`flex items-center gap-6 overflow-hidden rounded-[18px] bg-white px-8 py-5 text-slate-900 ${SHADOW}`}>
          {theme.logo_claro && <img src={asset(theme.logo_claro)} alt="" className="h-[64px]" />}
          <div className="text-[44px] font-bold" style={{ fontFamily: 'var(--f-titulos)' }}>{screen === 'suspensa' ? 'Sessão suspensa' : 'Intervalo'}</div>
          <Show when={cdOn} variant="left">
            <div className="digits text-[56px] leading-none transition-colors duration-500" data-testid="countdown-overlay" style={{ color: PHASE_COLOR[cv.phase] }}>{fmtTimer(cv)}</div>
          </Show>
        </div>
      )}
      {lt === 'contagem' && cd && (
        <div className={`flex items-stretch overflow-hidden rounded-[18px] ${SHADOW}`}>
          <div className="w-[10px]" style={{ background: 'var(--c-destaque)' }} />
          {cd.titulo && (
            <div className="flex max-w-[800px] items-center bg-white px-8 py-5 text-[40px] font-bold text-slate-900" style={{ fontFamily: 'var(--f-titulos)' }}>{cd.titulo}</div>
          )}
          <div className="flex min-w-[230px] flex-col items-center justify-center px-6 py-4 text-white transition-colors duration-500" style={{ background: PHASE_COLOR[cd.status === 'paused' ? 'normal' : cv.phase] }}>
            <div className={`digits text-[72px] leading-none transition-opacity duration-500 ${cd.status === 'paused' ? 'opacity-60' : ''}`} data-testid="countdown-overlay">{fmtTimer(cv)}</div>
            <div className="mt-1 text-[18px] font-semibold uppercase tracking-widest opacity-90">
              {cd.status === 'paused' ? 'pausa' : cv.phase === 'excesso' ? 'esgotado' : 'restante'}
            </div>
          </div>
        </div>
      )}
    </>
  )

  return (
    <div className="relative h-full w-full overflow-hidden" style={{ fontFamily: 'var(--f-texto)' }}>
      {/* lower third: um por canto, para que mudar de posição também seja uma saída + entrada */}
      {CORNERS.map((c) => {
        const right = c.endsWith('direito')
        const top = c.startsWith('superior')
        const here = lt !== null && o.posicao === c
        return (
          <div key={c} style={{
            position: 'absolute',
            [right ? 'right' : 'left']: MARGEM_X,
            ...(top ? { top: c === 'superior-esquerdo' && bugDown ? BUG_TOP + BUG_H + 24 : 80 } : { bottom: raised ? LT_BOTTOM_COM_TICKER : LT_BOTTOM }),
            transition: 'bottom 600ms cubic-bezier(.2,.8,.2,1), top 600ms cubic-bezier(.2,.8,.2,1)',
          }}>
            <Swap id={here ? ltKey : null} variant={top ? 'down' : 'up'} ms={600}
              className={`${right ? 'justify-items-end' : 'justify-items-start'} ${top ? 'items-start' : 'items-end'}`}>
              <div style={{ transform: `scale(${o.escala ?? 1})`, transformOrigin: `${top ? 'top' : 'bottom'} ${right ? 'right' : 'left'}`, transition: 'transform 500ms cubic-bezier(.2,.8,.2,1)' }}>
                {ltContent}
              </div>
            </Swap>
          </div>
        )
      })}

      {/* relógio e brasão */}
      <Show when={bugOn} variant="down" ms={600} className="absolute" style={{ left: MARGEM_X, top: BUG_TOP }}>
        <div className={`flex items-center gap-5 rounded-[18px] bg-white px-5 text-slate-900 ${SHADOW}`} style={{ height: BUG_H }}>
          <Show when={showBrasao} variant="left" ms={500}>
            {brasaoSrc && <img src={asset(brasaoSrc)} alt="" className="h-[76px] w-auto object-contain" />}
          </Show>
          <Show when={showRelogio} variant="right" ms={500}>
            <Relogio now={now} />
          </Show>
        </div>
      </Show>

      {/* ticker do ponto em rodapé */}
      <Show when={tickerOn} variant="up" ms={600} className="absolute" style={{ left: MARGEM_X, right: MARGEM_X, bottom: TICKER_BOTTOM }}>
        <Ticker item={item} />
      </Show>
    </div>
  )
}

const HORA = new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** Hora de Lisboa pelo relógio do servidor; os dois pontos piscam suavemente. */
function Relogio({ now }: { now: number }) {
  const [h, m] = HORA.format(new Date(now)).split(':')
  const on = Math.floor(now / 1000) % 2 === 0
  return (
    <div className="digits flex items-center text-[52px] font-bold leading-none" style={{ color: 'var(--c-primaria)' }} data-testid="overlay-relogio">
      <span>{h}</span>
      <span className="px-0.5 transition-opacity duration-300" style={{ opacity: on ? 1 : 0.35 }}>:</span>
      <span>{m}</span>
    </div>
  )
}

/** true enquanto `on`, e mais `ms` depois de passar a false. */
function useHold(on: boolean, ms: number) {
  const [held, setHeld] = useState(on)
  useEffect(() => {
    if (on) { setHeld(true); return }
    const t = setTimeout(() => setHeld(false), ms)
    return () => clearTimeout(t)
  }, [on, ms])
  return on || held
}

/** Faixa em rodapé com o ponto da ordem de trabalhos. Texto comprido passa a correr (marquee); a mudança de ponto desliza. */
function Ticker({ item }: { item: PublicView['item'] }) {
  const chip = item?.numero ? `Ponto ${item.numero}` : 'Em discussão'
  const text = item ? (item.titulo ? (item.parent ? `${item.parent} · ${item.titulo}` : item.titulo) : item.periodo) : ''
  return (
    <div className={`flex items-stretch overflow-hidden rounded-[14px] bg-white ${SHADOW}`} style={{ height: TICKER_H }}>
      <div className="flex shrink-0 items-center px-7 text-[26px] font-bold uppercase tracking-wider text-white" style={{ background: 'var(--c-primaria)' }}>
        <Swap id={chip} variant="up" ms={500}><span className="whitespace-nowrap">{chip}</span></Swap>
      </div>
      <div className="w-[8px] shrink-0" style={{ background: 'var(--c-destaque)' }} />
      <Swap id={text} variant="up" ms={600} className="min-w-0 flex-1" style={{ gridTemplate: 'minmax(0,1fr) / minmax(0,1fr)' }}>
        <Marquee text={text} />
      </Swap>
    </div>
  )
}

function Marquee({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null)
  const span = useRef<HTMLSpanElement>(null)
  const [dist, setDist] = useState(0) // > 0 quando o texto não cabe
  const GAP = 120

  useLayoutEffect(() => {
    const measure = () => {
      if (!box.current || !span.current) return
      const over = span.current.scrollWidth - box.current.clientWidth
      setDist(over > 0 ? span.current.scrollWidth + GAP : 0)
    }
    measure()
    const ro = new ResizeObserver(measure)
    if (box.current) ro.observe(box.current)
    void document.fonts?.ready.then(measure)
    return () => ro.disconnect()
  }, [text])

  // velocidade constante (~110 px/s), começa depois de 2,5 s com o início do texto parado à vista
  const [run, setRun] = useState(false)
  useEffect(() => {
    setRun(false)
    if (!dist) return
    const t = setTimeout(() => setRun(true), 2500)
    return () => clearTimeout(t)
  }, [dist, text])

  return (
    <div ref={box} className="relative flex h-full items-center overflow-hidden px-8 text-slate-900"
      style={dist ? { maskImage: 'linear-gradient(90deg, transparent 0, #000 32px, #000 calc(100% - 48px), transparent 100%)' } : undefined}>
      <div className="flex whitespace-nowrap" style={run ? { animation: `ticker-scroll ${dist / 110}s linear infinite`, ['--ticker-dist' as string]: `-${dist}px` } : undefined}>
        <span ref={span} className="text-[34px] font-semibold" style={{ fontFamily: 'var(--f-titulos)' }}>{text}</span>
        {dist > 0 && <span className="text-[34px] font-semibold" style={{ fontFamily: 'var(--f-titulos)', paddingLeft: GAP }} aria-hidden>{text}</span>}
      </div>
    </div>
  )
}
