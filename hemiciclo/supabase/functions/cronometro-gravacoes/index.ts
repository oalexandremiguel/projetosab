// Hemiciclo · gravações (vídeo e áudio) das sessões.
// Os ficheiros vão DIRETAMENTE do browser para o armazenamento compatível com S3 (NAS QNAP ou alternativa),
// com ligações temporárias assinadas aqui. O Supabase só guarda o registo (tabela cronometro.media).
//
// Segredos (Supabase → Edge Functions → Secrets):
//   GRAVACOES_S3_ENDPOINT   ex.: https://gravacoes.areandbe.pt   (tem de ser HTTPS e acessível da internet)
//   GRAVACOES_S3_BUCKET     ex.: hemiciclo
//   GRAVACOES_S3_REGION     ex.: us-east-1 (QuObjects/MinIO), garage (Garage), auto (Cloudflare R2)
//   GRAVACOES_S3_ACCESS_KEY / GRAVACOES_S3_SECRET_KEY
//
// Pedidos: POST JSON { acao, ... } com a sessão do utilizador (Authorization: Bearer).
//   estado                      → { configurado }                         (qualquer conta com acesso)
//   iniciar   {session_id, tipo, nome, tamanho, mime, titulo}  → { id, parte_bytes, partes }   (Are&Be)
//   partes    {id, numeros[]}   → { urls: {n: url} }                         (Are&Be)
//   concluir  {id, partes[{n, etag}]}                                        (Are&Be)
//   cancelar  {id}                                                          (Are&Be)
//   apagar    {id}                                                          (Are&Be)
//   descarregar {id}            → { url }                                   (conta da assembleia ou Are&Be)
//   teste                       → diagnóstico do armazenamento + ligações para o teste no browser (Are&Be)
//   teste_limpar {chave}                                                   (Are&Be)
import { createClient } from 'npm:@supabase/supabase-js@2'
import {
  abortMultipart, completeMultipart, createMultipart, deleteObject, headObject, presign, presignDownload, presignPart, s3fetch,
  type S3Config,
} from './s3.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const MIN_PART = 32 * 1024 * 1024 // 32 MB por parte (abaixo dos 100 MB por pedido do Cloudflare Tunnel)
const MAX_PARTS = 10000
const MAX_BYTES = 200 * 1024 ** 3 // 200 GB

function config(): S3Config | null {
  const e = (k: string) => (Deno.env.get(k) ?? '').trim()
  const cfg = {
    endpoint: e('GRAVACOES_S3_ENDPOINT').replace(/\/$/, ''), bucket: e('GRAVACOES_S3_BUCKET'),
    region: e('GRAVACOES_S3_REGION') || 'us-east-1', accessKey: e('GRAVACOES_S3_ACCESS_KEY'), secretKey: e('GRAVACOES_S3_SECRET_KEY'),
  }
  return cfg.endpoint && cfg.bucket && cfg.accessKey && cfg.secretKey ? cfg : null
}

const safeName = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'ficheiro'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Método não suportado.' }, 405)
  const url = Deno.env.get('SUPABASE_URL')!
  const authz = req.headers.get('Authorization') ?? ''
  const user = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authz } }, db: { schema: 'cronometro' }, auth: { persistSession: false },
  })
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { db: { schema: 'cronometro' }, auth: { persistSession: false } })

  try {
    const { data: u } = await user.auth.getUser()
    if (!u?.user) return json({ error: 'Sessão expirada. Volte a entrar.' }, 401)
    const body = await req.json().catch(() => ({})) as Record<string, any>
    const acao = String(body.acao ?? '')
    const cfg = config()
    if (acao === 'estado') return json({ configurado: !!cfg, servidor: cfg ? new URL(cfg.endpoint).host : null })

    const { data: isAdmin } = await user.rpc('is_super_admin')
    const soAdmin = () => { if (!isAdmin) throw Object.assign(new Error('Só a Are&Be pode enviar ou apagar gravações.'), { status: 403 }) }
    if (!cfg) return json({ error: 'O armazenamento das gravações ainda não está configurado (Super-admin → Armazenamento).' }, 503)

    const media = async (id: string) => {
      if (!UUID.test(id)) throw Object.assign(new Error('Gravação inválida.'), { status: 400 })
      const { data, error } = await admin.from('media').select('*').eq('id', id).maybeSingle()
      if (error) throw error
      if (!data) throw Object.assign(new Error('Gravação não encontrada.'), { status: 404 })
      return data as Record<string, any>
    }

    switch (acao) {
      case 'iniciar': {
        soAdmin()
        const sessionId = String(body.session_id ?? '')
        if (!UUID.test(sessionId)) return json({ error: 'Sessão inválida.' }, 400)
        const tipo = ['video', 'audio', 'outro'].includes(body.tipo) ? body.tipo : 'outro'
        const nome = String(body.nome ?? '').slice(0, 200) || 'gravacao'
        const tamanho = Number(body.tamanho)
        if (!Number.isFinite(tamanho) || tamanho <= 0 || tamanho > MAX_BYTES) return json({ error: 'Tamanho do ficheiro inválido (máximo 200 GB).' }, 400)
        const { data: s } = await admin.from('sessions').select('id, assembly_id, data, assemblies(slug)').eq('id', sessionId).maybeSingle()
        if (!s) return json({ error: 'Sessão não encontrada.' }, 404)
        const id = crypto.randomUUID()
        const slug = (s as any).assemblies?.slug ?? 'assembleia'
        const chave = `${slug}/${(s as any).data ?? 'sessao'}_${sessionId.slice(0, 8)}/${tipo}/${id.slice(0, 8)}-${safeName(nome)}`
        const mime = String(body.mime ?? '') || 'application/octet-stream'
        const uploadId = await createMultipart(cfg, chave, mime)
        const parte = Math.max(MIN_PART, Math.ceil(tamanho / MAX_PARTS / (1024 * 1024)) * 1024 * 1024)
        const { error } = await admin.from('media').insert({
          id, assembly_id: s.assembly_id, session_id: sessionId, tipo, titulo: String(body.titulo ?? '').slice(0, 200) || null,
          nome, chave, tamanho, mime, estado: 'a_enviar', upload_id: uploadId, criado_por: u.user.id,
        })
        if (error) { await abortMultipart(cfg, chave, uploadId).catch(() => {}); throw error }
        return json({ id, parte_bytes: parte, partes: Math.ceil(tamanho / parte) })
      }
      case 'partes': {
        soAdmin()
        const m = await media(String(body.id))
        if (m.estado !== 'a_enviar' || !m.upload_id) return json({ error: 'Este envio já terminou.' }, 409)
        const nums = (Array.isArray(body.numeros) ? body.numeros : []).map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_PARTS).slice(0, 50)
        const urls: Record<number, string> = {}
        for (const n of nums) urls[n] = await presignPart(cfg, m.chave, m.upload_id, n, 3 * 3600)
        return json({ urls })
      }
      case 'concluir': {
        soAdmin()
        const m = await media(String(body.id))
        if (m.estado === 'disponivel') return json({ ok: true })
        const partes = (Array.isArray(body.partes) ? body.partes : []).map((p: any) => ({ n: Number(p.n), etag: String(p.etag ?? '') }))
        if (!partes.length || partes.some((p: any) => !p.n || !p.etag)) return json({ error: 'Faltam partes do ficheiro.' }, 400)
        await completeMultipart(cfg, m.chave, m.upload_id, partes)
        const h = await headObject(cfg, m.chave)
        await admin.from('media').update({ estado: 'disponivel', upload_id: null, concluido_em: new Date().toISOString(), tamanho: h?.size || m.tamanho }).eq('id', m.id)
        return json({ ok: true })
      }
      case 'cancelar': {
        soAdmin()
        const m = await media(String(body.id))
        if (m.upload_id) await abortMultipart(cfg, m.chave, m.upload_id).catch(() => {})
        if (m.estado !== 'disponivel') await admin.from('media').delete().eq('id', m.id)
        return json({ ok: true })
      }
      case 'apagar': {
        soAdmin()
        const m = await media(String(body.id))
        if (m.upload_id) await abortMultipart(cfg, m.chave, m.upload_id).catch(() => {})
        await deleteObject(cfg, m.chave)
        await admin.from('media').delete().eq('id', m.id)
        return json({ ok: true })
      }
      case 'descarregar': {
        // a leitura com a sessão do utilizador aplica o RLS: só vê o que a sua assembleia pode ver
        const id = String(body.id ?? '')
        if (!UUID.test(id)) return json({ error: 'Gravação inválida.' }, 400)
        const { data: m } = await user.from('media').select('id, chave, nome, estado, descarregamentos').eq('id', id).maybeSingle()
        if (!m || m.estado !== 'disponivel') return json({ error: 'Gravação não disponível.' }, 404)
        await admin.from('media').update({ descarregamentos: (m.descarregamentos ?? 0) + 1 }).eq('id', m.id)
        return json({ url: await presignDownload(cfg, m.chave, m.nome, 3600) })
      }
      case 'teste': {
        soAdmin()
        const passos: { passo: string; ok: boolean; detalhe?: string }[] = []
        const chave = `_teste/${crypto.randomUUID()}.txt`
        const conteudo = `Teste do Hemiciclo ${new Date().toISOString()}`
        const passo = async (nome: string, fn: () => Promise<string | void>) => {
          try { passos.push({ passo: nome, ok: true, detalhe: (await fn()) || undefined }) } catch (e) { passos.push({ passo: nome, ok: false, detalhe: (e as Error).message }); return false }
          return true
        }
        const host = new URL(cfg.endpoint).host
        const ligado = await passo(`Ligar ao armazenamento (${host})`, async () => {
          const r = await s3fetch(cfg, 'HEAD', '', { path: new URL(cfg.endpoint).pathname.replace(/\/$/, '') + '/' + encodeURIComponent(cfg.bucket) })
          await r.body?.cancel()
          if (r.status === 404) throw new Error(`O bucket "${cfg.bucket}" não existe.`)
          if (r.status === 403) throw new Error('Chave de acesso recusada (403). Confirme a chave, o segredo e a região.')
          if (!r.ok) throw new Error(`Resposta ${r.status}`)
        })
        if (ligado) {
          await passo('Escrever um ficheiro de teste (servidor)', async () => {
            const r = await s3fetch(cfg, 'PUT', chave, { body: conteudo, headers: { 'content-type': 'text/plain' } })
            if (!r.ok) throw new Error(`Resposta ${r.status}: ${(await r.text()).slice(0, 200)}`)
            await r.body?.cancel()
          })
          await passo('Ler o ficheiro de teste (servidor)', async () => {
            const r = await s3fetch(cfg, 'GET', chave)
            const t = await r.text()
            if (!r.ok || t !== conteudo) throw new Error(`Resposta ${r.status}`)
          })
          await passo('Envio por partes (servidor)', async () => {
            const k = `_teste/${crypto.randomUUID()}-mp.bin`
            const up = await createMultipart(cfg, k, 'application/octet-stream')
            await abortMultipart(cfg, k, up)
          })
          await passo('Apagar o ficheiro de teste (servidor)', () => deleteObject(cfg, chave))
        }
        // ligações para o browser testar CORS (envio, ETag visível e descarga)
        const chaveBrowser = `_teste/${crypto.randomUUID()}-browser.txt`
        return json({
          passos, servidor: host,
          browser: ligado ? {
            chave: chaveBrowser,
            put: await presign(cfg, 'PUT', chaveBrowser, { expires: 600 }),
            get: await presign(cfg, 'GET', chaveBrowser, { expires: 600 }),
          } : null,
        })
      }
      case 'teste_limpar': {
        soAdmin()
        const k = String(body.chave ?? '')
        if (!k.startsWith('_teste/')) return json({ error: 'Chave inválida.' }, 400)
        await deleteObject(cfg, k)
        return json({ ok: true })
      }
      default:
        return json({ error: 'Ação desconhecida.' }, 400)
    }
  } catch (e) {
    const status = (e as { status?: number }).status ?? 500
    console.error('[cronometro-gravacoes]', e)
    return json({ error: (e as Error).message || 'Erro inesperado.' }, status)
  }
})
