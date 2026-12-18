import { supabase } from './supabase'

export interface Media {
  id: string; assembly_id: string; session_id: string; tipo: 'video' | 'audio' | 'outro'; titulo: string | null
  nome: string; tamanho: number | null; mime: string | null; estado: 'a_enviar' | 'disponivel' | 'erro'
  descarregamentos: number; created_at: string; concluido_em: string | null
}

export const TIPO_NOME: Record<Media['tipo'], string> = { video: 'Vídeo', audio: 'Áudio', outro: 'Outro' }

/** Chama a função `cronometro-gravacoes` com a sessão do utilizador. */
export async function gravacoes<T = Record<string, unknown>>(acao: string, body: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke('cronometro-gravacoes', { body: { acao, ...body } })
  if (error) {
    // a função devolve { error } com a explicação; o supabase-js põe a resposta em error.context
    const ctx = (error as { context?: Response }).context
    const msg = ctx && typeof ctx.json === 'function' ? (await ctx.json().catch(() => null))?.error : null
    throw new Error(msg || (error.message?.includes('Failed to send') ? 'A função das gravações não está disponível.' : error.message))
  }
  if (data?.error) throw new Error(data.error)
  return data as T
}

export const fmtBytes = (n: number | null | undefined) => {
  if (!n) return '—'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0, v = n
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++ }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1).replace('.', ',')} ${u[i]}`
}

function putPart(url: string, blob: Blob, onProgress: (loaded: number) => void, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    xhr.upload.onprogress = (e) => onProgress(e.loaded)
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(`O armazenamento recusou uma parte (${xhr.status}).`))
      const etag = xhr.getResponseHeader('ETag')
      if (!etag) return reject(Object.assign(new Error('O armazenamento não deixa o browser ler o cabeçalho ETag (falta "ExposeHeaders: ETag" no CORS).'), { fatal: true }))
      resolve(etag)
    }
    xhr.onerror = () => reject(new Error('Falha de rede ou CORS ao enviar para o armazenamento.'))
    xhr.onabort = () => reject(Object.assign(new Error('Envio cancelado.'), { aborted: true }))
    signal.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(blob)
  })
}

export interface UploadProgress { enviado: number; total: number; parte: number; partes: number; velocidade: number }

/**
 * Envia um ficheiro grande por partes, diretamente do browser para o armazenamento (3 partes em paralelo,
 * cada parte tenta 4 vezes). Devolve o id da gravação.
 */
export async function enviarGravacao(
  file: File, sessionId: string, tipo: Media['tipo'], titulo: string,
  onProgress: (p: UploadProgress) => void, signal: AbortSignal,
): Promise<string> {
  const ini = await gravacoes<{ id: string; parte_bytes: number; partes: number }>('iniciar', {
    session_id: sessionId, tipo, titulo, nome: file.name, tamanho: file.size, mime: file.type,
  })
  const { id, parte_bytes: size, partes: total } = ini
  const loaded = new Map<number, number>()
  const etags: { n: number; etag: string }[] = []
  const t0 = performance.now()
  const report = () => {
    const enviado = [...loaded.values()].reduce((a, b) => a + b, 0)
    onProgress({ enviado, total: file.size, parte: etags.length, partes: total, velocidade: enviado / Math.max(0.001, (performance.now() - t0) / 1000) })
  }
  const urls = new Map<number, string>()
  const getUrl = async (n: number) => {
    if (!urls.has(n)) {
      const want = Array.from({ length: 20 }, (_, i) => n + i).filter((x) => x <= total && !urls.has(x))
      const r = await gravacoes<{ urls: Record<string, string> }>('partes', { id, numeros: want })
      for (const [k, v] of Object.entries(r.urls)) urls.set(Number(k), v)
    }
    return urls.get(n)!
  }
  let next = 1
  const worker = async () => {
    while (next <= total) {
      const n = next++
      const blob = file.slice((n - 1) * size, Math.min(file.size, n * size))
      for (let tent = 1; ; tent++) {
        try {
          if (signal.aborted) throw Object.assign(new Error('Envio cancelado.'), { aborted: true })
          const etag = await putPart(await getUrl(n), blob, (l) => { loaded.set(n, l); report() }, signal)
          loaded.set(n, blob.size)
          etags.push({ n, etag })
          report()
          break
        } catch (e) {
          const err = e as { aborted?: boolean; fatal?: boolean }
          loaded.set(n, 0)
          if (err.aborted || err.fatal || tent >= 4) throw e
          urls.delete(n) // a ligação pode ter expirado: pede outra
          await new Promise((r) => setTimeout(r, 1500 * tent))
        }
      }
    }
  }
  try {
    await Promise.all([worker(), worker(), worker()])
    await gravacoes('concluir', { id, partes: etags })
    return id
  } catch (e) {
    await gravacoes('cancelar', { id }).catch(() => {})
    throw e
  }
}

export async function descarregarGravacao(id: string) {
  const { url } = await gravacoes<{ url: string }>('descarregar', { id })
  const a = document.createElement('a')
  a.href = url
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}
