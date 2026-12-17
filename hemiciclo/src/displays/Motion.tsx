import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'

/**
 * Transições dos ecrãs públicos: nada entra ou sai em corte seco.
 *
 * <Swap id=…> mostra o conteúdo com a chave `id`. Quando a chave muda, o conteúdo antigo sai (fade/slide) enquanto
 * o novo entra no mesmo sítio (as duas camadas ficam sobrepostas numa grelha 1×1). Com `id` nulo, o conteúdo sai
 * e não entra nada. O conteúdo atual é sempre o mais recente (ex.: os segundos do cronómetro); o que está a sair
 * fica congelado no último estado.
 */
export type Variant = 'fade' | 'up' | 'down' | 'left' | 'right' | 'scale'

const ENTER: Record<Variant, string> = {
  fade: 'none', up: 'translateY(40px)', down: 'translateY(-40px)', left: 'translateX(-60px)', right: 'translateX(60px)', scale: 'scale(0.94)',
}
const EXIT: Record<Variant, string> = {
  fade: 'none', up: 'translateY(-28px)', down: 'translateY(28px)', left: 'translateX(60px)', right: 'translateX(-60px)', scale: 'scale(1.04)',
}
const EASE = 'cubic-bezier(.2,.8,.2,1)'

type Layer = { key: string; id: string; st: 'enter' | 'in' | 'exit'; node: ReactNode }
let seq = 0

export function Swap({
  id, children, variant = 'fade', ms = 550, className = '', style, layerStyle,
}: {
  id: string | null | false | undefined
  children?: ReactNode
  variant?: Variant
  ms?: number
  className?: string
  style?: CSSProperties
  layerStyle?: CSSProperties
}) {
  const cur = id || null
  const nodes = useRef(new Map<string, ReactNode>())
  if (cur) nodes.current.set(cur, children)
  const [layers, setLayers] = useState<Layer[]>(() => (cur ? [{ key: `${cur}#${++seq}`, id: cur, st: 'enter', node: null }] : []))

  // a chave mudou: o que está mostrado sai, o novo entra
  useLayoutEffect(() => {
    setLayers((prev) => {
      const live = prev.find((l) => l.st !== 'exit')
      if ((live?.id ?? null) === cur) return prev
      const next: Layer[] = prev.map((l) => (l.st === 'exit' ? l : { ...l, st: 'exit', node: nodes.current.get(l.id) ?? l.node }))
      if (cur) next.push({ key: `${cur}#${++seq}`, id: cur, st: 'enter', node: null })
      return next
    })
  }, [cur])

  // entrada: espera dois frames para o browser desenhar o estado inicial e só depois anima
  useEffect(() => {
    if (!layers.some((l) => l.st === 'enter')) return
    let r2 = 0
    const r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => setLayers((p) => p.map((l) => (l.st === 'enter' ? { ...l, st: 'in' } : l))))
    })
    return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2) }
  }, [layers])

  // saída: retira as camadas depois da animação
  useEffect(() => {
    if (!layers.some((l) => l.st === 'exit')) return
    const t = setTimeout(() => setLayers((p) => p.filter((l) => l.st !== 'exit')), ms + 50)
    return () => clearTimeout(t)
  }, [layers, ms])

  if (!layers.length) return null
  return (
    <div className={`grid ${className}`} style={style}>
      {layers.map((l) => {
        const live = l.st !== 'exit' && l.id === cur
        return (
          <div
            key={l.key}
            aria-hidden={l.st === 'exit' || undefined}
            style={{
              gridArea: '1 / 1',
              minWidth: 0,
              opacity: l.st === 'in' ? 1 : 0,
              transform: l.st === 'in' ? 'none' : l.st === 'enter' ? ENTER[variant] : EXIT[variant],
              transition: `opacity ${ms}ms ease, transform ${ms}ms ${EASE}`,
              pointerEvents: l.st === 'exit' ? 'none' : undefined,
              ...layerStyle,
            }}
          >
            {live ? children : l.node}
          </div>
        )
      })}
    </div>
  )
}

/** Atalho: mostra/esconde com animação. */
export function Show({ when, children, ...rest }: { when: unknown; children?: ReactNode } & Omit<Parameters<typeof Swap>[0], 'id' | 'children'>) {
  return <Swap id={when ? 'on' : null} {...rest}>{children}</Swap>
}
