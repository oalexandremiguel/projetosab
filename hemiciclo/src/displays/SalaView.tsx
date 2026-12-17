import { fmt, fmtTimer, timerView } from '../lib/timer'
import type { PublicView, Theme } from '../lib/types'
import { SCREEN_NOME } from '../lib/types'
import { liveSpent } from './useDisplay'
import { asset } from '../lib/base'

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
  const tv = timerView(view?.timer, now, view?.aviso_ms ?? 30000)
  const speaking = !!view?.speaker && tv.phase !== 'idle'
  const paused = view?.timer?.status === 'paused'
  const cd = view?.countdown ?? null
  const cv = timerView(cd, now, view?.aviso_ms ?? 30000)
  const cdOn = !!cd && cv.phase !== 'idle'
  const cdPaused = cd?.status === 'paused'

  return (
    <div className="relative h-full w-full overflow-hidden text-white" style={{ background: bg, fontFamily: 'var(--f-texto)' }}>
      {/* faixa de estado (aviso / excesso) */}
      <div className="absolute inset-0 transition-colors duration-500" style={{ background: speaking && !paused ? PHASE_BG[tv.phase] : 'transparent', opacity: tv.phase === 'excesso' ? 0.9 : 0.85 }} />

      {/* cabeçalho */}
      <div className="absolute left-0 right-0 top-0 flex h-[150px] items-center justify-between px-[80px]">
        {theme.logo_escuro ? <img src={asset(theme.logo_escuro)} alt="" className="h-[78px]" /> : <div className="text-4xl font-bold">{assemblyNome}</div>}
        <div className="text-right text-[30px] leading-tight opacity-80" style={{ fontFamily: 'var(--f-titulos)' }}>
          {view?.session_titulo ?? ''}
        </div>
      </div>

      {wait ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-10">
          {theme.logo_vertical_escuro && <img src={asset(theme.logo_vertical_escuro)} alt="" className="h-[300px]" />}
          <div className="theme-heading text-[84px] font-semibold" style={{ fontFamily: 'var(--f-titulos)' }}>
            {view?.mensagem || SCREEN_NOME[screen]}
          </div>
          {cdOn && (
            <div className="flex flex-col items-center" data-testid="countdown-sala">
              {cd!.titulo && <div className="text-[40px] uppercase tracking-wider opacity-80">{cd!.titulo}</div>}
              <div className={`digits leading-none ${cdPaused ? 'opacity-60' : ''}`} style={{ fontSize: 220, color: cv.phase === 'excesso' ? 'var(--c-excesso)' : cv.phase === 'aviso' ? 'var(--c-aviso)' : undefined }}>
                {fmtTimer(cv)}
              </div>
            </div>
          )}
          {screen !== 'encerrada' && view?.item && view.item.titulo && (
            <div className="max-w-[1400px] text-center text-[40px] opacity-75">
              {view.item.numero ? `Ponto ${view.item.numero} — ` : ''}{view.item.titulo}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* orador */}
          <div className="absolute left-[80px] right-[80px] top-[180px] flex flex-col items-center text-center">
            {speaking ? (
              <>
                <div className="flex items-center gap-6">
                  {view!.speaker!.grupo && (
                    <span className="rounded-2xl px-6 py-2 text-[44px] font-bold" style={{ background: view!.speaker!.grupo.cor }}>
                      {view!.speaker!.grupo.sigla}
                    </span>
                  )}
                  <span className="text-[44px] opacity-90">{view!.speaker!.tipo}</span>
                </div>
                <div className="mt-4 max-w-[1700px] truncate text-[92px] font-bold leading-[1.1]" style={{ fontFamily: 'var(--f-titulos)' }}>
                  {view!.speaker!.nome}
                </div>
                {(view!.speaker!.qualidade || view!.speaker!.grupo) && (
                  <div className="text-[38px] opacity-75">{view!.speaker!.qualidade ?? view!.speaker!.grupo?.nome}</div>
                )}
              </>
            ) : cdOn ? null : (
              <div className="mt-16 text-[64px] font-semibold opacity-70" style={{ fontFamily: 'var(--f-titulos)' }}>
                {view?.item?.titulo || view?.item?.periodo || 'Sessão em curso'}
              </div>
            )}
          </div>

          {/* cronómetro gigante */}
          {speaking && (
            <div className="absolute left-0 right-0 top-[470px] flex flex-col items-center">
              <div className={`digits leading-none ${paused ? 'opacity-60' : ''}`} style={{ fontSize: 330 }}>
                {fmtTimer(tv)}
              </div>
              <div className="mt-2 h-[44px] text-[36px] font-semibold uppercase tracking-[0.2em]">
                {paused ? 'Em pausa' : tv.phase === 'excesso' ? 'Tempo excedido' : tv.phase === 'aviso' ? 'A terminar' : tv.phase === 'livre' ? 'Sem limite' : ''}
              </div>
              {tv.remaining != null && view!.timer!.alloc_ms ? (
                <div className="mt-4 h-4 w-[1200px] overflow-hidden rounded-full bg-white/20">
                  <div className="h-full rounded-full bg-white transition-[width] duration-200"
                    style={{ width: `${Math.max(0, Math.min(100, (tv.remaining / view!.timer!.alloc_ms) * 100))}%` }} />
                </div>
              ) : null}
            </div>
          )}

          {/* contagem decrescente livre */}
          {cdOn && !speaking && (
            <div className="absolute left-0 right-0 top-[260px] flex flex-col items-center" data-testid="countdown-sala">
              {cd!.titulo && <div className="mb-2 text-[52px] font-semibold" style={{ fontFamily: 'var(--f-titulos)' }}>{cd!.titulo}</div>}
              <div className={`digits leading-none ${cdPaused ? 'opacity-60' : ''}`} style={{ fontSize: 330, color: cv.phase === 'excesso' ? 'var(--c-excesso)' : cv.phase === 'aviso' ? 'var(--c-aviso)' : undefined }}>
                {fmtTimer(cv)}
              </div>
              <div className="mt-2 h-[44px] text-[36px] font-semibold uppercase tracking-[0.2em]">{cdPaused ? 'Em pausa' : cv.phase === 'excesso' ? 'Tempo esgotado' : ''}</div>
            </div>
          )}
          {cdOn && speaking && (
            <div className="absolute right-[80px] top-[150px] rounded-2xl bg-black/30 px-6 py-3 text-right" data-testid="countdown-sala">
              {cd!.titulo && <div className="text-[24px] uppercase tracking-wider opacity-80">{cd!.titulo}</div>}
              <div className={`digits text-[64px] leading-none ${cdPaused ? 'opacity-60' : ''}`}>{fmtTimer(cv)}</div>
            </div>
          )}

          {/* rodapé: ponto + período + saldos */}
          <div className="absolute bottom-0 left-0 right-0 flex items-end justify-between gap-10 px-[80px] pb-[56px]">
            <div className="min-w-0 flex-1">
              <div className="text-[28px] uppercase tracking-wider opacity-70">{view?.item?.periodo}</div>
              {view?.item?.titulo && (
                <div className="truncate text-[40px] font-semibold">
                  {view.item.numero ? `Ponto ${view.item.numero} — ` : ''}{view.item.parent ? `${view.item.parent} · ` : ''}{view.item.titulo}
                </div>
              )}
              {view?.balances && (
                <div className="mt-5 flex flex-wrap gap-3">
                  {view.balances.map((b) => {
                    const spent = liveSpent(b.spent_ms, b.live, view.timer, now)
                    const rest = (b.total_ms ?? 0) - spent
                    return (
                      <div key={b.id} className="flex items-center gap-3 rounded-xl bg-black/25 px-4 py-2 text-[30px]">
                        <span className="h-5 w-5 rounded-full" style={{ background: b.cor }} />
                        <span className="font-semibold">{b.sigla}</span>
                        <span className={`digits ${rest < 0 ? 'text-red-300' : ''}`}>{fmt(rest, 'down')}</span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
            {view?.period && view.period.total_ms != null && (
              <div className="shrink-0 text-right">
                <div className="text-[26px] uppercase tracking-wider opacity-70">Tempo restante do período</div>
                {(() => {
                  const rest = view.period.total_ms! - liveSpent(view.period.spent_ms, view.period.live, view.timer, now)
                  return <div className={`digits text-[72px] leading-none ${rest < 0 ? 'text-red-300' : ''}`}>{rest < 0 ? '+' + fmt(-rest) : fmt(rest, 'down')}</div>
                })()}
              </div>
            )}
          </div>
        </>
      )}

      {poweredBy && <div className="absolute bottom-[14px] right-[24px] text-[16px] opacity-40">powered by Are&amp;Be</div>}
      {!connected && <div className="absolute right-[24px] top-[24px] h-4 w-4 rounded-full bg-red-500 pulse-soft" title="Sem ligação" />}
    </div>
  )
}
