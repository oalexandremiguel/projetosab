import { fmtTimer, timerView } from '../lib/timer'
import type { Overlay, PublicView, Theme } from '../lib/types'
import { asset } from '../lib/base'

const PHASE_COLOR: Record<string, string> = {
  idle: 'var(--c-primaria)', normal: 'var(--c-primaria)', livre: 'var(--c-primaria)',
  aviso: 'var(--c-aviso)', excesso: 'var(--c-excesso)',
}

/** Lower third para a transmissão (fundo transparente, 1920×1080). */
export function OverlayView({ view, overlay, theme, now }: { view: PublicView | null; overlay: Overlay | null; theme: Theme; now: number }) {
  const o: Overlay = { visivel: false, modo: 'orador', posicao: 'inferior-esquerdo', escala: 1, ...(overlay ?? {}) }
  const tv = timerView(view?.timer, now, view?.aviso_ms ?? 30000)
  const sp = view?.speaker
  const paused = view?.timer?.status === 'paused'
  const screen = view?.screen ?? 'espera'
  const cd = view?.countdown ?? null
  const cv = timerView(cd, now, view?.aviso_ms ?? 30000)
  const cdOn = !!cd && cv.phase !== 'idle'

  // o que mostrar
  let mode: 'orador' | 'ponto' | 'intervalo' | 'contagem' | null = o.modo
  if (screen === 'intervalo' || screen === 'suspensa') mode = 'intervalo'
  if (mode === 'orador' && !sp) mode = cdOn ? 'contagem' : view?.item?.titulo ? 'ponto' : null
  const show = o.visivel && mode !== null && screen !== 'espera' && screen !== 'encerrada'

  const right = o.posicao.endsWith('direito')
  const top = o.posicao.startsWith('superior')
  const pos: React.CSSProperties = {
    position: 'absolute',
    [right ? 'right' : 'left']: 96,
    [top ? 'top' : 'bottom']: 80,
    transform: `scale(${o.escala ?? 1})`,
    transformOrigin: `${top ? 'top' : 'bottom'} ${right ? 'right' : 'left'}`,
  }
  const hidden = show ? 'translate-y-0 opacity-100' : top ? '-translate-y-6 opacity-0' : 'translate-y-6 opacity-0'
  const accent = PHASE_COLOR[paused ? 'normal' : tv.phase]

  return (
    <div className="relative h-full w-full" style={{ fontFamily: 'var(--f-texto)' }}>
      {/* banner do ponto (opcional) */}
      {o.banner && view?.item?.titulo && screen === 'sessao' && (
        <div className={`lt-enter absolute left-1/2 top-[48px] -translate-x-1/2 ${o.visivel ? 'opacity-100' : 'opacity-0'}`}>
          <div className="flex items-center gap-4 rounded-full bg-white/95 px-8 py-3 text-[28px] text-slate-900 shadow-xl">
            <span className="h-3 w-3 rounded-full" style={{ background: 'var(--c-destaque)' }} />
            {view.item.numero ? `Ponto ${view.item.numero} — ` : ''}{view.item.titulo}
          </div>
        </div>
      )}

      <div style={pos}>
        <div className={`lt-enter ${hidden}`}>
          {mode === 'orador' && sp && (
            <div className="flex items-stretch overflow-hidden rounded-[18px] shadow-[0_12px_40px_rgba(0,0,0,.35)]">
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
                <div className={`digits text-[72px] leading-none ${paused ? 'opacity-60' : ''}`}>{fmtTimer(tv)}</div>
                <div className="mt-1 text-[18px] font-semibold uppercase tracking-widest opacity-90">
                  {paused ? 'pausa' : tv.phase === 'excesso' ? 'excedido' : tv.phase === 'livre' ? 'decorrido' : 'restante'}
                </div>
              </div>
            </div>
          )}
          {mode === 'ponto' && view?.item && (
            <div className="flex items-stretch overflow-hidden rounded-[18px] shadow-[0_12px_40px_rgba(0,0,0,.35)]">
              <div className="w-[10px]" style={{ background: 'var(--c-destaque)' }} />
              <div className="max-w-[1100px] bg-white px-8 py-5 text-slate-900">
                <div className="text-[22px] font-semibold uppercase tracking-wider" style={{ color: 'var(--c-primaria)' }}>{view.item.periodo}</div>
                <div className="text-[40px] font-bold leading-tight" style={{ fontFamily: 'var(--f-titulos)' }}>
                  {view.item.numero ? `Ponto ${view.item.numero} — ` : ''}{view.item.titulo || view.item.periodo}
                </div>
              </div>
            </div>
          )}
          {mode === 'intervalo' && (
            <div className="flex items-center gap-6 overflow-hidden rounded-[18px] bg-white px-8 py-5 text-slate-900 shadow-[0_12px_40px_rgba(0,0,0,.35)]">
              {theme.logo_claro && <img src={asset(theme.logo_claro)} alt="" className="h-[64px]" />}
              <div className="text-[44px] font-bold" style={{ fontFamily: 'var(--f-titulos)' }}>
                {screen === 'suspensa' ? 'Sessão suspensa' : 'Intervalo'}
              </div>
              {cdOn && <div className="digits text-[56px] leading-none" data-testid="countdown-overlay" style={{ color: PHASE_COLOR[cv.phase] }}>{fmtTimer(cv)}</div>}
            </div>
          )}
          {mode === 'contagem' && cd && (
            <div className="flex items-stretch overflow-hidden rounded-[18px] shadow-[0_12px_40px_rgba(0,0,0,.35)]">
              <div className="w-[10px]" style={{ background: 'var(--c-destaque)' }} />
              {cd.titulo && (
                <div className="flex max-w-[800px] items-center bg-white px-8 py-5 text-[40px] font-bold text-slate-900" style={{ fontFamily: 'var(--f-titulos)' }}>{cd.titulo}</div>
              )}
              <div className="flex min-w-[230px] flex-col items-center justify-center px-6 py-4 text-white transition-colors duration-500" style={{ background: PHASE_COLOR[cd.status === 'paused' ? 'normal' : cv.phase] }}>
                <div className={`digits text-[72px] leading-none ${cd.status === 'paused' ? 'opacity-60' : ''}`} data-testid="countdown-overlay">{fmtTimer(cv)}</div>
                <div className="mt-1 text-[18px] font-semibold uppercase tracking-widest opacity-90">
                  {cd.status === 'paused' ? 'pausa' : cv.phase === 'excesso' ? 'esgotado' : 'restante'}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
