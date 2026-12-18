import { fmt, fmtTimer, timerView } from '../lib/timer'
import type { PublicView, Theme } from '../lib/types'
import { SCREEN_NOME } from '../lib/types'
import { liveSpent } from './useDisplay'
import { asset } from '../lib/base'
import { Show, Swap } from './Motion'
import { VoteSala } from './Vote'

const FULL = { gridTemplate: 'minmax(0,1fr) / minmax(0,1fr)' } as const

const PHASE_BG: Record<string, string> = {
  idle: 'transparent',
  normal: 'transparent',
  livre: 'transparent',
  aviso: 'var(--c-aviso)',
  excesso: 'var(--c-excesso)',
}

/** Conteúdo do ecrã da sala, desenhado num palco 1920×1080. Reutilizado na pré-visualização da Mesa. */
export function SalaView({
  view, theme, assemblyNome, now, poweredBy, connected = true,
}: { view: PublicView | null; theme: Theme; assemblyNome: string; now: number; poweredBy: boolean; connected?: boolean }) {
  const screen = view?.screen ?? 'espera'
  const bg = theme.sala_fundo
    ? `linear-gradient(rgba(10,25,45,.82), rgba(10,25,45,.9)), url(${theme.sala_fundo}) center/cover`
    : 'radial-gradient(120% 120% at 15% 0%, color-mix(in srgb, var(--c-primaria) 55%, var(--c-fundo-escuro)) 0%, var(--c-fundo-escuro) 60%)'

  const wait = screen !== 'sessao'
  const vote = view?.votacao ?? null
  const tv = timerView(view?.timer, now, view?.aviso_ms ?? 30000)
  const speaking = !!view?.speaker && tv.phase !== 'idle'
  const paused = view?.timer?.status === 'paused'
  const cd = view?.countdown ?? null
  const cv = timerView(cd, now, view?.aviso_ms ?? 30000)
  const cdOn = !!cd && cv.phase !== 'idle'
  const cdPaused = cd?.status === 'paused'

  const sp = speaking ? view!.speaker! : null
  const waitTitle = view?.mensagem || SCREEN_NOME[screen]
  const itemLine = view?.item?.titulo ? `${view.item.numero ? `Ponto ${view.item.numero} — ` : ''}${view.item.titulo}` : ''
  const footLine = view?.item?.titulo
    ? `${view.item.numero ? `Ponto ${view.item.numero} — ` : ''}${view.item.parent ? `${view.item.parent} · ` : ''}${view.item.titulo}` : ''
  const timerLabel = paused ? 'Em pausa' : tv.phase === 'excesso' ? 'Tempo excedido' : tv.phase === 'aviso' ? 'A terminar' : ''
  const cdLabel = cdPaused ? 'Em pausa' : cv.phase === 'excesso' ? 'Tempo esgotado' : ''
  const cdColor = cv.phase === 'excesso' ? 'var(--c-excesso)' : cv.phase === 'aviso' ? 'var(--c-aviso)' : '#fff'
  const showPeriod = !!view?.period && view.period.total_ms != null

  return (
    <div className="relative h-full w-full overflow-hidden text-white" style={{ background: bg, fontFamily: 'var(--f-texto)' }}>
      {/* faixa de estado (aviso / excesso) */}
      <div className="absolute inset-0 transition-[background-color,opacity] duration-700" style={{ background: speaking && !paused ? PHASE_BG[tv.phase] : 'transparent', opacity: tv.phase === 'excesso' ? 0.9 : 0.85 }} />

      {/* cabeçalho */}
      <div className="absolute left-0 right-0 top-0 flex h-[150px] items-center justify-between px-[80px]">
        {theme.logo_escuro ? <img src={asset(theme.logo_escuro)} alt="" className="h-[78px]" /> : <div className="text-4xl font-bold">{assemblyNome}</div>}
        <Swap id={view?.session_titulo || null} className="justify-items-end text-right text-[30px] leading-tight opacity-80" style={{ fontFamily: 'var(--f-titulos)' }}>
          {view?.session_titulo}
        </Swap>
      </div>

      <Swap id={vote ? 'votacao' : wait ? 'wait' : 'sessao'} ms={700} className="absolute inset-0" style={FULL}>
        {vote ? (
          <VoteSala v={vote} />
        ) : wait ? (
          <div className="flex h-full flex-col items-center justify-center gap-10">
            {theme.logo_vertical_escuro && <img src={asset(theme.logo_vertical_escuro)} alt="" className="h-[300px]" />}
            <Swap id={waitTitle} variant="up" className="justify-items-center">
              <div className="theme-heading text-[84px] font-semibold" style={{ fontFamily: 'var(--f-titulos)' }}>{waitTitle}</div>
            </Swap>
            <Show when={cdOn} variant="scale" className="justify-items-center">
              <div className="flex flex-col items-center" data-testid="countdown-sala">
                <Swap id={cd?.titulo || null} variant="up" className="justify-items-center">
                  <div className="text-[40px] uppercase tracking-wider opacity-80">{cd?.titulo}</div>
                </Swap>
                <div className={`digits leading-none transition-[color,opacity] duration-500 ${cdPaused ? 'opacity-60' : ''}`} style={{ fontSize: 220, color: cdColor }}>
                  {fmtTimer(cv)}
                </div>
              </div>
            </Show>
            <Swap id={screen !== 'encerrada' && itemLine ? itemLine : null} variant="up" className="justify-items-center">
              <div className="max-w-[1400px] text-center text-[40px] opacity-75">{itemLine}</div>
            </Swap>
          </div>
        ) : (
          <div className="relative h-full w-full">
            {/* orador (ou, sem ninguém a falar, o ponto em discussão) */}
            <Swap
              id={sp ? `sp:${sp.nome}|${sp.tipo}|${sp.grupo?.sigla ?? ''}` : cdOn ? null : `it:${view?.item?.titulo || view?.item?.periodo || ''}`}
              variant="up" ms={600} className="absolute left-[80px] right-[80px] top-[180px] justify-items-center text-center"
            >
              {sp ? (
                <div className="flex flex-col items-center">
                  <div className="flex items-center gap-6">
                    {sp.grupo && <span className="rounded-2xl px-6 py-2 text-[44px] font-bold" style={{ background: sp.grupo.cor }}>{sp.grupo.sigla}</span>}
                    <span className="text-[44px] opacity-90">{sp.tipo}</span>
                  </div>
                  <div className="mt-4 max-w-[1700px] truncate text-[92px] font-bold leading-[1.1]" style={{ fontFamily: 'var(--f-titulos)' }}>{sp.nome}</div>
                  {(sp.qualidade || sp.grupo) && <div className="text-[38px] opacity-75">{sp.qualidade ?? sp.grupo?.nome}</div>}
                </div>
              ) : (
                <div className="mt-16 text-[64px] font-semibold opacity-70" style={{ fontFamily: 'var(--f-titulos)' }}>
                  {view?.item?.titulo || view?.item?.periodo || 'Sessão em curso'}
                </div>
              )}
            </Swap>

            {/* cronómetro gigante */}
            <Show when={speaking} variant="scale" ms={600} className="absolute left-0 right-0 top-[470px] justify-items-center">
              <div className="flex flex-col items-center">
                <div className={`digits leading-none transition-opacity duration-500 ${paused ? 'opacity-60' : ''}`} style={{ fontSize: 330 }}>
                  {fmtTimer(tv)}
                </div>
                <Swap id={timerLabel || null} variant="up" ms={400} className="mt-2 h-[44px] justify-items-center">
                  <div className="text-[36px] font-semibold uppercase tracking-[0.2em]">{timerLabel}</div>
                </Swap>
                <Show when={tv.remaining != null && !!view?.timer?.alloc_ms} className="mt-4">
                  <div className="h-4 w-[1200px] overflow-hidden rounded-full bg-white/20">
                    <div className="h-full rounded-full bg-white transition-[width] duration-200 ease-linear"
                      style={{ width: `${Math.max(0, Math.min(100, ((tv.remaining ?? 0) / (view?.timer?.alloc_ms || 1)) * 100))}%` }} />
                  </div>
                </Show>
              </div>
            </Show>

            {/* contagem decrescente livre: grande quando ninguém fala, pequena ao lado do orador */}
            <Show when={cdOn && !speaking} variant="scale" ms={600} className="absolute left-0 right-0 top-[260px] justify-items-center">
              <div className="flex flex-col items-center" data-testid="countdown-sala">
                <Swap id={cd?.titulo || null} variant="up" className="justify-items-center">
                  <div className="mb-2 text-[52px] font-semibold" style={{ fontFamily: 'var(--f-titulos)' }}>{cd?.titulo}</div>
                </Swap>
                <div className={`digits leading-none transition-[color,opacity] duration-500 ${cdPaused ? 'opacity-60' : ''}`} style={{ fontSize: 330, color: cdColor }}>
                  {fmtTimer(cv)}
                </div>
                <Swap id={cdLabel || null} variant="up" ms={400} className="mt-2 h-[44px] justify-items-center">
                  <div className="text-[36px] font-semibold uppercase tracking-[0.2em]">{cdLabel}</div>
                </Swap>
              </div>
            </Show>
            <Show when={cdOn && speaking} variant="left" className="absolute right-[80px] top-[150px] justify-items-end">
              <div className="rounded-2xl bg-black/30 px-6 py-3 text-right" data-testid="countdown-sala">
                {cd?.titulo && <div className="text-[24px] uppercase tracking-wider opacity-80">{cd.titulo}</div>}
                <div className={`digits text-[64px] leading-none transition-[color,opacity] duration-500 ${cdPaused ? 'opacity-60' : ''}`} style={{ color: cdColor }}>{fmtTimer(cv)}</div>
              </div>
            </Show>

            {/* rodapé: ponto + período + saldos */}
            <div className="absolute bottom-0 left-0 right-0 flex items-end justify-between gap-10 px-[80px] pb-[56px]">
              <div className="min-w-0 flex-1">
                <Swap id={view?.item?.periodo || null} variant="up">
                  <div className="text-[28px] uppercase tracking-wider opacity-70">{view?.item?.periodo}</div>
                </Swap>
                <Swap id={footLine || null} variant="up">
                  <div className="truncate text-[40px] font-semibold">{footLine}</div>
                </Swap>
                <Show when={!!view?.balances} variant="up" className="mt-5">
                  <div className="flex flex-wrap gap-3">
                    {(view?.balances ?? []).map((b) => {
                      const spent = liveSpent(b.spent_ms, b.live, view!.timer, now)
                      const rest = (b.total_ms ?? 0) - spent
                      return (
                        <div key={b.id} className={`flex items-center gap-3 rounded-xl px-4 py-2 text-[30px] transition-colors duration-500 ${b.live && view?.timer?.status === 'running' ? 'bg-white/20' : 'bg-black/25'}`}>
                          <span className="h-5 w-5 rounded-full" style={{ background: b.cor }} />
                          <span className="font-semibold">{b.sigla}</span>
                          <span className={`digits transition-colors duration-500 ${rest < 0 ? 'text-red-300' : ''}`}>{fmt(rest, 'down')}</span>
                        </div>
                      )
                    })}
                  </div>
                </Show>
              </div>
              <Show when={showPeriod} variant="up" className="shrink-0 justify-items-end">
                <div className="text-right">
                  <div className="text-[26px] uppercase tracking-wider opacity-70">Tempo restante do período</div>
                  {(() => {
                    if (!view?.period || view.period.total_ms == null) return <div className="digits text-[72px] leading-none">&nbsp;</div>
                    const rest = view.period.total_ms - liveSpent(view.period.spent_ms, view.period.live, view.timer, now)
                    return <div className={`digits text-[72px] leading-none transition-colors duration-500 ${rest < 0 ? 'text-red-300' : ''}`}>{rest < 0 ? '+' + fmt(-rest) : fmt(rest, 'down')}</div>
                  })()}
                </div>
              </Show>
            </div>
          </div>
        )}
      </Swap>

      {poweredBy && <div className="absolute bottom-[14px] right-[24px] text-[16px] opacity-40">powered by Are&amp;Be</div>}
      <Show when={!connected} className="absolute right-[24px] top-[24px]">
        <div className="h-4 w-4 rounded-full bg-red-500 pulse-soft" title="Sem ligação" />
      </Show>
    </div>
  )
}
