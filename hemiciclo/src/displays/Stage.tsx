import { useEffect, useState, type ReactNode } from 'react'

/** Palco fixo de 1920×1080 escalado para caber na janela (sala, overlay, pré-visualizações). */
export function Stage({ children, fit = 'contain', className = '' }: { children: ReactNode; fit?: 'contain' | 'width'; className?: string }) {
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  useEffect(() => {
    const calc = () => {
      const w = window.innerWidth
      const h = window.innerHeight
      const s = fit === 'width' ? w / 1920 : Math.min(w / 1920, h / 1080)
      setScale(s)
      setOffset({ x: (w - 1920 * s) / 2, y: fit === 'width' ? 0 : (h - 1080 * s) / 2 })
    }
    calc()
    window.addEventListener('resize', calc)
    return () => window.removeEventListener('resize', calc)
  }, [fit])
  return (
    <div className={`stage ${className}`} style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}>
      {children}
    </div>
  )
}

/** Escala um palco 1920×1080 para dentro de uma caixa (pré-visualização na Mesa/Operador). */
export function MiniStage({ children, width }: { children: ReactNode; width: number }) {
  const s = width / 1920
  return (
    <div style={{ width, height: 1080 * s, position: 'relative', overflow: 'hidden' }}>
      <div style={{ width: 1920, height: 1080, transform: `scale(${s})`, transformOrigin: '0 0', position: 'absolute' }}>{children}</div>
    </div>
  )
}
