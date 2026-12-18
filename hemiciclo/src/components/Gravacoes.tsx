import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { descarregarGravacao, enviarGravacao, fmtBytes, gravacoes, TIPO_NOME, type Media, type UploadProgress } from '../lib/gravacoes'
import { ErrorBox, useLoad } from './ui'

const fmtData = (s: string) => new Date(s).toLocaleString('pt-PT', { timeZone: 'Europe/Lisbon', dateStyle: 'short', timeStyle: 'short' })
const fmtTempo = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.max(1, Math.round(s))} s`)

/** Aba "Gravações" da sessão: a Are&Be envia o vídeo e o áudio; as contas da assembleia descarregam. */
export function Gravacoes({ sessionId }: { sessionId: string }) {
  const { superAdmin } = useAuth()
  const list = useLoad(async () => {
    const { data, error } = await supabase.from('media').select('*').eq('session_id', sessionId).order('created_at', { ascending: false })
    if (error) throw error
    return (data ?? []) as Media[]
  }, [sessionId])
  const [estado, setEstado] = useState<{ configurado: boolean; servidor: string | null } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => { gravacoes<{ configurado: boolean; servidor: string | null }>('estado').then(setEstado).catch((e) => setErr((e as Error).message)) }, [])

  const disponiveis = (list.data ?? []).filter((m) => m.estado === 'disponivel')
  const pendentes = (list.data ?? []).filter((m) => m.estado !== 'disponivel')

  const baixar = async (m: Media) => {
    setErr(null); setBusy(m.id)
    try { await descarregarGravacao(m.id); setTimeout(() => void list.reload(), 1500) } catch (e) { setErr((e as Error).message) } finally { setBusy(null) }
  }
  const apagar = async (m: Media) => {
    if (!confirm(`Apagar "${m.titulo || m.nome}"? O ficheiro é apagado do armazenamento.`)) return
    setErr(null); setBusy(m.id)
    try { await gravacoes(m.estado === 'disponivel' ? 'apagar' : 'cancelar', { id: m.id }); await list.reload() } catch (e) { setErr((e as Error).message) } finally { setBusy(null) }
  }

  return (
    <div className="space-y-4">
      <ErrorBox error={err ?? list.error} />
      {superAdmin && estado && !estado.configurado && (
        <div className="card border-l-4 border-amber-500 text-sm">
          O armazenamento das gravações ainda não está configurado. Ver <b>Super-admin → Armazenamento das gravações</b>.
        </div>
      )}
      {superAdmin && estado?.configurado && <Envio sessionId={sessionId} onDone={() => void list.reload()} />}

      <div className="card">
        <div className="mb-3 text-lg font-bold">Gravações da sessão</div>
        {list.loading && !list.data ? <div className="text-sm text-slate-500">A carregar…</div>
          : !disponiveis.length ? <div className="text-sm text-slate-500">Ainda não há gravações desta sessão.</div>
            : (
              <ul className="divide-y divide-slate-100">
                {disponiveis.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center gap-3 py-3">
                    <span className={`rounded-md px-2 py-0.5 text-xs font-bold text-white ${m.tipo === 'video' ? 'bg-primaria' : m.tipo === 'audio' ? 'bg-emerald-600' : 'bg-slate-500'}`}>{TIPO_NOME[m.tipo]}</span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold">{m.titulo || m.nome}</div>
                      <div className="truncate text-xs text-slate-500">
                        {m.titulo ? `${m.nome} · ` : ''}{fmtBytes(m.tamanho)} · {fmtData(m.concluido_em ?? m.created_at)}
                        {superAdmin ? ` · ${m.descarregamentos} descarga${m.descarregamentos === 1 ? '' : 's'}` : ''}
                      </div>
                    </div>
                    <button className="btn-primary" disabled={busy === m.id} onClick={() => baixar(m)}>{busy === m.id ? 'A preparar…' : '↓ Descarregar'}</button>
                    {superAdmin && <button className="btn-ghost" disabled={busy === m.id} onClick={() => apagar(m)}>Apagar</button>}
                  </li>
                ))}
              </ul>
            )}
        <p className="mt-3 text-xs text-slate-500">A ligação de descarga é pessoal e vale 1 hora. Ficheiros grandes podem demorar: não feche o separador até acabar.</p>
      </div>

      {superAdmin && pendentes.length > 0 && (
        <div className="card text-sm">
          <div className="mb-2 font-bold">Envios por terminar</div>
          {pendentes.map((m) => (
            <div key={m.id} className="flex items-center gap-3 py-1">
              <span className="min-w-0 flex-1 truncate">{m.titulo || m.nome} · {fmtBytes(m.tamanho)} · {fmtData(m.created_at)}</span>
              <button className="btn-ghost" onClick={() => apagar(m)}>Descartar</button>
            </div>
          ))}
          <p className="mt-1 text-xs text-slate-500">Envios interrompidos (separador fechado, falha de rede). Descarte e volte a enviar.</p>
        </div>
      )}
    </div>
  )
}

function Envio({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [tipo, setTipo] = useState<Media['tipo']>('video')
  const [titulo, setTitulo] = useState('')
  const [prog, setProg] = useState<UploadProgress | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const ctl = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)

  // avisa antes de fechar o separador a meio de um envio
  useEffect(() => {
    if (!prog) return
    const h = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [prog])

  const escolher = (f: File | null) => {
    setFile(f); setErr(null); setOk(null)
    if (f) setTipo(f.type.startsWith('audio/') ? 'audio' : f.type.startsWith('video/') ? 'video' : 'outro')
  }
  const enviar = async () => {
    if (!file) return
    setErr(null); setOk(null)
    ctl.current = new AbortController()
    setProg({ enviado: 0, total: file.size, parte: 0, partes: 1, velocidade: 0 })
    try {
      await enviarGravacao(file, sessionId, tipo, titulo.trim(), setProg, ctl.current.signal)
      setOk(`"${titulo.trim() || file.name}" enviado e disponível para a assembleia.`)
      setFile(null); setTitulo(''); if (input.current) input.current.value = ''
      onDone()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setProg(null); ctl.current = null
    }
  }
  const pct = prog ? Math.floor((prog.enviado / Math.max(1, prog.total)) * 100) : 0
  const falta = prog && prog.velocidade > 0 ? (prog.total - prog.enviado) / prog.velocidade : null

  return (
    <div className="card space-y-3">
      <div className="text-lg font-bold">Enviar gravação</div>
      <div className="flex flex-wrap gap-2">
        <input ref={input} type="file" accept="video/*,audio/*,.mp4,.mov,.mkv,.mp3,.wav,.m4a,.aac,.flac" disabled={!!prog}
          aria-label="Ficheiro" className="input min-w-0 flex-1" onChange={(e) => escolher(e.target.files?.[0] ?? null)} />
        <select className="input w-36" value={tipo} disabled={!!prog} aria-label="Tipo" onChange={(e) => setTipo(e.target.value as Media['tipo'])}>
          <option value="video">Vídeo</option><option value="audio">Áudio</option><option value="outro">Outro</option>
        </select>
      </div>
      <input className="input" placeholder="Título (opcional), ex.: Vídeo integral da sessão" value={titulo} disabled={!!prog} onChange={(e) => setTitulo(e.target.value)} aria-label="Título" />
      {file && !prog && <div className="text-sm text-slate-600">{file.name} · {fmtBytes(file.size)}</div>}
      {prog && (
        <div>
          <div className="h-3 overflow-hidden rounded-full bg-slate-200">
            <div className="h-full rounded-full bg-primaria transition-[width] duration-300" style={{ width: `${pct}%` }} data-testid="progresso" />
          </div>
          <div className="mt-1 flex justify-between text-xs text-slate-600">
            <span>{pct}% · {fmtBytes(prog.enviado)} de {fmtBytes(prog.total)}</span>
            <span>{prog.velocidade ? `${fmtBytes(prog.velocidade)}/s` : ''}{falta != null ? ` · faltam ~${fmtTempo(falta)}` : ''}</span>
          </div>
        </div>
      )}
      <ErrorBox error={err} />
      {ok && <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{ok}</div>}
      <div className="flex gap-2">
        {prog ? <button className="btn-ghost" onClick={() => ctl.current?.abort()}>Cancelar envio</button>
          : <button className="btn-primary" disabled={!file} onClick={enviar}>↑ Enviar</button>}
      </div>
      <p className="text-xs text-slate-500">O ficheiro vai diretamente deste computador para o armazenamento da Are&amp;Be, por partes de 32 MB (as partes que falham são repetidas). Mantenha o separador aberto até ao fim.</p>
    </div>
  )
}

type Passo = { passo: string; ok: boolean; detalhe?: string }

/** Cartão do Super-admin: verifica, passo a passo, se o armazenamento (NAS ou alternativa) serve para as gravações. */
export function ArmazenamentoTeste() {
  const [passos, setPassos] = useState<Passo[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [estado, setEstado] = useState<{ configurado: boolean; servidor: string | null } | null>(null)
  useEffect(() => { gravacoes<{ configurado: boolean; servidor: string | null }>('estado').then(setEstado).catch(() => setEstado(null)) }, [])

  const testar = async () => {
    setBusy(true); setPassos([])
    const add = (p: Passo) => setPassos((l) => [...(l ?? []), p])
    try {
      const r = await gravacoes<{ passos: Passo[]; browser: { chave: string; put: string; get: string } | null }>('teste')
      r.passos.forEach(add)
      if (r.browser) {
        const conteudo = 'teste-browser-' + Date.now()
        let etag: string | null = null
        try {
          const res = await fetch(r.browser.put, { method: 'PUT', body: conteudo })
          etag = res.headers.get('ETag')
          if (!res.ok) throw new Error(`Resposta ${res.status}`)
          add({ passo: 'Enviar a partir do browser (CORS)', ok: true })
          add(etag ? { passo: 'Browser consegue ler o ETag (necessário para ficheiros grandes)', ok: true }
            : { passo: 'Browser consegue ler o ETag (necessário para ficheiros grandes)', ok: false, detalhe: 'Acrescente "ETag" aos ExposeHeaders do CORS do bucket.' })
        } catch (e) {
          add({ passo: 'Enviar a partir do browser (CORS)', ok: false, detalhe: `${(e as Error).message}. O bucket tem de aceitar PUT e GET da origem ${location.origin} (CORS).` })
        }
        try {
          const res = await fetch(r.browser.get)
          const t = await res.text()
          add(res.ok && t === conteudo ? { passo: 'Descarregar a partir do browser', ok: true } : { passo: 'Descarregar a partir do browser', ok: false, detalhe: `Resposta ${res.status}` })
        } catch (e) {
          add({ passo: 'Descarregar a partir do browser', ok: false, detalhe: (e as Error).message })
        }
        await gravacoes('teste_limpar', { chave: r.browser.chave }).catch(() => {})
      }
    } catch (e) {
      add({ passo: 'Chamar a função das gravações', ok: false, detalhe: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const todos = passos && passos.length > 0 && !busy && passos.every((p) => p.ok)

  return (
    <div className="card space-y-3 text-sm">
      <div className="text-lg font-bold text-slate-900">Armazenamento das gravações</div>
      <p className="text-slate-600">
        Vídeo e áudio das sessões ficam no armazenamento da Are&amp;Be (NAS QNAP), não no Supabase.
        {estado ? (estado.configurado ? <> Configurado: <b>{estado.servidor}</b>.</> : <> <b>Ainda por configurar</b> (segredos <code>GRAVACOES_S3_*</code> da função).</>) : null}
      </p>
      <button className="btn-primary w-full" disabled={busy || !estado?.configurado} onClick={testar}>{busy ? 'A testar…' : 'Testar armazenamento'}</button>
      {passos && (
        <ul className="space-y-1" data-testid="teste-armazenamento">
          {passos.map((p, i) => (
            <li key={i} className="flex gap-2">
              <span className={p.ok ? 'text-emerald-600' : 'text-red-600'}>{p.ok ? '✓' : '✗'}</span>
              <span><b className="font-semibold">{p.passo}</b>{p.detalhe ? <span className="block text-xs text-slate-500">{p.detalhe}</span> : null}</span>
            </li>
          ))}
        </ul>
      )}
      {todos && <div className="rounded-lg bg-emerald-50 p-2 text-emerald-800">Tudo certo: o armazenamento serve para as gravações.</div>}
    </div>
  )
}
