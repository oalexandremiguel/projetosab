import { useEffect } from 'react'
import type { Theme } from './types'

const DEFAULT: Required<NonNullable<Theme['cores']>> = {
  primaria: '#2873B9', secundaria: '#727271', destaque: '#F39314', texto: '#1D1D1B',
  fundo: '#FFFFFF', fundo_escuro: '#0E2A47', aviso: '#F39314', excesso: '#D7263D',
  favor: '#16A34A', contra: '#DC2626', abstencao: '#D97706',
}

function ensureLink(id: string, href: string | undefined) {
  let el = document.getElementById(id) as HTMLLinkElement | null
  if (!href) {
    el?.remove()
    return
  }
  if (!el) {
    el = document.createElement('link')
    el.id = id
    el.rel = 'stylesheet'
    document.head.appendChild(el)
  }
  if (el.href !== new URL(href, location.href).href) el.href = href
}

/** Aplica o tema da assembleia como variáveis CSS — nenhuma freguesia precisa de código próprio. */
export function applyTheme(theme: Theme | null | undefined, slug?: string) {
  const c = { ...DEFAULT, ...(theme?.cores ?? {}) }
  const root = document.documentElement
  root.style.setProperty('--c-primaria', c.primaria)
  root.style.setProperty('--c-secundaria', c.secundaria)
  root.style.setProperty('--c-destaque', c.destaque)
  root.style.setProperty('--c-texto', c.texto)
  root.style.setProperty('--c-fundo', c.fundo)
  root.style.setProperty('--c-fundo-escuro', c.fundo_escuro)
  root.style.setProperty('--c-aviso', c.aviso)
  root.style.setProperty('--c-excesso', c.excesso)
  root.style.setProperty('--c-favor', c.favor)
  root.style.setProperty('--c-contra', c.contra)
  root.style.setProperty('--c-abstencao', c.abstencao)
  const fT = theme?.fontes?.titulos ?? 'Josefin Sans'
  const fB = theme?.fontes?.texto ?? fT
  root.style.setProperty('--f-titulos', `'${fT}', system-ui, sans-serif`)
  root.style.setProperty('--f-texto', `'${fB}', system-ui, sans-serif`)
  ensureLink('theme-fonts', theme?.fontes?.google)
  ensureLink('theme-css', theme?.css)
  if (slug) root.dataset.theme = slug
}

export function useTheme(theme: Theme | null | undefined, slug?: string) {
  useEffect(() => {
    applyTheme(theme, slug)
  }, [theme, slug])
}
