import type { PublicVote, Voto } from '../lib/types'
import { Show, Swap } from './Motion'

export const VOTO_COR: Record<Voto, string> = { favor: 'var(--c-favor)', contra: 'var(--c-contra)', abstencao: 'var(--c-abstencao)' }
export const VOTO_LETRA: Record<Voto, string> = { favor: 'F', contra: 'C', abstencao: 'A' }
const ORDEM: Voto[] = ['favor', 'contra', 'abstencao']
const ROTULO: Record<Voto, string> = { favor: 'A favor', contra: 'Contra', abstencao: 'Abstenções' }

export function resultColor(sentido: 'aprovado' | 'rejeitado' | 'empate' | null | undefined) {
  if (!sentido) return 'inherit'
  return sentido === 'aprovado' ? 'var(--c-favor)' : sentido === 'rejeitado' ? 'var(--c-contra)' : 'var(--c-abstencao)'
}

/** Quadrado de um membro: vazio (ainda não votou) ou com a cor do sentido de voto. */
function Square({ v, size, dark }: { v: Voto | null; size: number; dark: boolean }) {
  return (
    <span
      className="inline-block rounded-[22%] transition-[background-color,border-color,transform] duration-500"
      style={{
        width: size, height: size,
        background: v ? VOTO_COR[v] : 'transparent',
        border: `${Math.max(2, Math.round(size / 14))}px solid ${v ? VOTO_COR[v] : dark ? 'rgba(255,255,255,.35)' : 'rgba(15,23,42,.2)'}`,
        transform: v ? 'scale(1)' : 'scale(.86)',
      }}
    />
  )
}

/** Número que muda a deslizar. */
function Num({ n, className, style }: { n: number; className?: string; style?: React.CSSProperties }) {
  return (
    <Swap id={String(n)} variant="up" ms={350} className="justify-items-center">
      <span className={className} style={style}>{n}</span>
    </Swap>
  )
}

/** Ecrã da sala: votação a ocupar o centro. */
export function VoteSala({ v }: { v: PublicVote }) {
  return (
    <div className="flex h-full w-full flex-col items-center px-[80px] pt-[170px]" data-testid="votacao-sala">
      <div className="flex items-center gap-4 text-[34px] uppercase tracking-[0.2em] opacity-80">
        <span>Votação</span>
        <Show when={v.estado === 'aberta'} variant="left">
          <span className="flex items-center gap-3"><span className="pulse-soft h-4 w-4 rounded-full bg-white" />em curso</span>
        </Show>
      </div>
      <Swap id={v.titulo} variant="up" className="mt-3 w-full justify-items-center">
        <div className="line-clamp-2 max-w-[1700px] text-center text-[64px] font-bold leading-[1.1]" style={{ fontFamily: 'var(--f-titulos)' }}>{v.titulo}</div>
      </Swap>

      <div className="mt-12 flex gap-10">
        {ORDEM.map((k) => (
          <div key={k} className="flex w-[360px] flex-col items-center rounded-3xl bg-black/25 py-6">
            <Num n={v[k]} className="digits text-[150px] font-bold leading-none" style={{ color: VOTO_COR[k] }} />
            <div className="mt-2 text-[34px] font-semibold uppercase tracking-wider">{ROTULO[k]}</div>
          </div>
        ))}
      </div>

      <div className="mt-10 flex flex-wrap justify-center gap-x-12 gap-y-5">
        {v.grupos.map((g) => (
          <div key={g.sigla} className="flex items-center gap-4">
            <span className="rounded-xl px-4 py-1 text-[32px] font-bold" style={{ background: g.cor }}>{g.sigla}</span>
            <div className="flex gap-2">{g.votos.map((x, i) => <Square key={i} v={x} size={44} dark />)}</div>
          </div>
        ))}
      </div>

      <div className="mt-auto mb-[70px] flex h-[110px] items-center">
        <Swap id={v.resultado ?? (v.nao_votou > 0 ? 'falta' : null)} variant="scale" ms={600} className="justify-items-center">
          {v.resultado ? (
            <div className="rounded-3xl bg-white px-14 py-4 text-[64px] font-bold uppercase tracking-wide" style={{ color: resultColor(v.sentido), fontFamily: 'var(--f-titulos)' }}>
              {v.resultado}
            </div>
          ) : (
            <div className="text-[32px] opacity-70">{v.nao_votou} de {v.presentes} por registar</div>
          )}
        </Swap>
      </div>
    </div>
  )
}

/** Overlay da transmissão: cartão compacto, mesmo estilo dos outros oráculos. */
export function VoteOverlay({ v }: { v: PublicVote }) {
  return (
    <div className="flex items-stretch overflow-hidden rounded-[18px] bg-white text-slate-900 shadow-[0_12px_40px_rgba(0,0,0,.35)]" data-testid="votacao-overlay">
      <div className="w-[10px]" style={{ background: 'var(--c-primaria)' }} />
      <div className="flex items-center gap-10 px-8 py-5">
        <div className="w-[480px] min-w-0">
          <div className="flex items-center gap-3 text-[20px] font-semibold uppercase tracking-wider" style={{ color: 'var(--c-primaria)' }}>
            Votação
            <Show when={v.estado === 'aberta'} variant="left"><span className="flex items-center gap-2"><span className="pulse-soft h-3 w-3 rounded-full" style={{ background: 'var(--c-primaria)' }} />em curso</span></Show>
          </div>
          <Swap id={v.titulo} variant="up"><div className="line-clamp-2 text-[32px] font-bold leading-tight" style={{ fontFamily: 'var(--f-titulos)' }}>{v.titulo}</div></Swap>
          <Show when={!!v.resultado} variant="up" className="mt-2 justify-items-start">
            <div className="inline-block whitespace-nowrap rounded-lg px-4 py-1 text-[24px] font-bold uppercase tracking-wide text-white" style={{ background: resultColor(v.sentido) }}>{v.resultado}</div>
          </Show>
        </div>
        <div className="flex gap-6">
          {ORDEM.map((k) => (
            <div key={k} className="flex w-[110px] flex-col items-center">
              <Num n={v[k]} className="digits text-[60px] font-bold leading-none" style={{ color: VOTO_COR[k] }} />
              <div className="mt-1 text-[15px] font-semibold uppercase tracking-wider text-slate-500">{ROTULO[k]}</div>
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-2">
          {v.grupos.map((g) => (
            <div key={g.sigla} className="flex items-center gap-3">
              <span className="w-[64px] rounded-md py-0.5 text-center text-[17px] font-bold text-white" style={{ background: g.cor }}>{g.sigla}</span>
              <div className="flex gap-1.5">{g.votos.map((x, i) => <Square key={i} v={x} size={22} dark={false} />)}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
