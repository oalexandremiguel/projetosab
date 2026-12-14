/** Endereço onde o Hemiciclo está publicado (ex.: /hemiciclo/), definido em vite.config.ts. */
export const BASE = import.meta.env.BASE_URL

/** Caminho de um ficheiro do próprio Hemiciclo (logótipos dos temas guardados como "/themes/..."). */
export const asset = (u?: string | null) =>
  u && u.startsWith('/') && !u.startsWith(BASE) ? BASE.replace(/\/$/, '') + u : (u ?? undefined)

/** Endereço completo de uma página do Hemiciclo, para copiar e partilhar (ex.: links da sala e do overlay). */
export const fullUrl = (path: string) => location.origin + BASE.replace(/\/$/, '') + path
