// Cliente S3 mínimo (AWS Signature Version 4), sem dependências: corre no Deno (Supabase) e no Node (testes).
// Serve para qualquer armazenamento compatível com S3: QNAP QuObjects, MinIO/Garage num NAS, Cloudflare R2, Backblaze B2…
// Usa sempre endereços "path-style": <endpoint>/<bucket>/<chave>.

export interface S3Config {
  endpoint: string // ex.: https://gravacoes.areandbe.pt  ou  https://<conta>.r2.cloudflarestorage.com
  bucket: string
  region: string // QuObjects/MinIO/Garage: o que estiver configurado (muitas vezes us-east-1 ou garage); R2: auto
  accessKey: string
  secretKey: string
}

const enc = new TextEncoder()
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
const sha256 = async (s: string | Uint8Array) => hex(await crypto.subtle.digest('SHA-256', typeof s === 'string' ? enc.encode(s) : s))
async function hmac(key: ArrayBuffer | Uint8Array, s: string) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', k, enc.encode(s))
}
/** Codificação RFC 3986 que o S3 espera (só letras, números e -_.~ ficam como estão). */
export const uriEncode = (s: string, keepSlash = false) =>
  [...enc.encode(s)].map((b) => {
    const c = String.fromCharCode(b)
    if (/[A-Za-z0-9\-_.~]/.test(c) || (keepSlash && c === '/')) return c
    return '%' + b.toString(16).toUpperCase().padStart(2, '0')
  }).join('')

const amzDate = (d: Date) => d.toISOString().replace(/[:-]|\.\d{3}/g, '')

function canonicalQuery(q: Record<string, string>) {
  return Object.keys(q).sort().map((k) => `${uriEncode(k)}=${uriEncode(q[k])}`).join('&')
}

async function signingKey(secret: string, date: string, region: string) {
  const kDate = await hmac(enc.encode('AWS4' + secret), date)
  const kRegion = await hmac(kDate, region)
  const kService = await hmac(kRegion, 's3')
  return hmac(kService, 'aws4_request')
}

export function objectPath(cfg: S3Config, key: string) {
  const base = new URL(cfg.endpoint)
  const prefix = base.pathname.replace(/\/$/, '')
  return `${prefix}/${uriEncode(cfg.bucket)}/${uriEncode(key, true)}`
}

/** Ligação pré-assinada (o browser usa-a diretamente, sem ver as chaves). */
export async function presign(
  cfg: S3Config, method: string, key: string,
  opts: { query?: Record<string, string>; expires?: number; now?: Date; path?: string } = {},
): Promise<string> {
  const now = opts.now ?? new Date()
  const ts = amzDate(now), date = ts.slice(0, 8)
  const scope = `${date}/${cfg.region}/s3/aws4_request`
  const url = new URL(cfg.endpoint)
  const path = opts.path ?? objectPath(cfg, key)
  const q: Record<string, string> = {
    ...(opts.query ?? {}),
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${cfg.accessKey}/${scope}`,
    'X-Amz-Date': ts,
    'X-Amz-Expires': String(opts.expires ?? 3600),
    'X-Amz-SignedHeaders': 'host',
  }
  const canonical = [method, path, canonicalQuery(q), `host:${url.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', ts, scope, await sha256(canonical)].join('\n')
  const sig = hex(await hmac(await signingKey(cfg.secretKey, date, cfg.region), toSign))
  return `${url.protocol}//${url.host}${path}?${canonicalQuery(q)}&X-Amz-Signature=${sig}`
}

/** Pedido assinado feito pelo servidor (criar/concluir envio por partes, apagar, testar). */
export async function s3fetch(
  cfg: S3Config, method: string, key: string,
  opts: { query?: Record<string, string>; body?: string | Uint8Array; headers?: Record<string, string>; now?: Date; path?: string } = {},
): Promise<Response> {
  const now = opts.now ?? new Date()
  const ts = amzDate(now), date = ts.slice(0, 8)
  const scope = `${date}/${cfg.region}/s3/aws4_request`
  const url = new URL(cfg.endpoint)
  const path = opts.path ?? objectPath(cfg, key)
  const body = opts.body ?? ''
  const payloadHash = await sha256(body)
  const headers: Record<string, string> = { ...(opts.headers ?? {}), host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': ts }
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort()
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]))
  const canonical = [method, path, canonicalQuery(opts.query ?? {}), names.map((n) => `${n}:${lower[n]}\n`).join(''), names.join(';'), payloadHash].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', ts, scope, await sha256(canonical)].join('\n')
  const sig = hex(await hmac(await signingKey(cfg.secretKey, date, cfg.region), toSign))
  const qs = canonicalQuery(opts.query ?? {})
  const send = { ...headers }
  delete send.host
  send.authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}`
  return fetch(`${url.protocol}//${url.host}${path}${qs ? '?' + qs : ''}`, { method, headers: send, body: method === 'GET' || method === 'HEAD' ? undefined : body })
}

const tag = (xml: string, t: string) => xml.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1] ?? null

async function check(r: Response, what: string) {
  const text = await r.text()
  // o S3 pode responder 200 com <Error> no CompleteMultipartUpload
  if (!r.ok || /<Error>/.test(text)) {
    const code = tag(text, 'Code') ?? String(r.status)
    const msg = tag(text, 'Message') ?? text.slice(0, 200)
    throw new Error(`${what}: ${code} ${msg}`.trim())
  }
  return text
}

export async function createMultipart(cfg: S3Config, key: string, mime: string) {
  const r = await s3fetch(cfg, 'POST', key, { query: { uploads: '' }, headers: { 'content-type': mime || 'application/octet-stream' } })
  const id = tag(await check(r, 'Iniciar envio'), 'UploadId')
  if (!id) throw new Error('Iniciar envio: o armazenamento não devolveu UploadId')
  return id
}

export function presignPart(cfg: S3Config, key: string, uploadId: string, part: number, expires = 3600) {
  return presign(cfg, 'PUT', key, { query: { partNumber: String(part), uploadId }, expires })
}

export async function completeMultipart(cfg: S3Config, key: string, uploadId: string, parts: { n: number; etag: string }[]) {
  const xml = '<CompleteMultipartUpload>' + [...parts].sort((a, b) => a.n - b.n)
    .map((p) => `<Part><PartNumber>${p.n}</PartNumber><ETag>"${p.etag.replace(/"/g, '')}"</ETag></Part>`).join('') + '</CompleteMultipartUpload>'
  const r = await s3fetch(cfg, 'POST', key, { query: { uploadId }, body: xml, headers: { 'content-type': 'application/xml' } })
  await check(r, 'Concluir envio')
}

export async function abortMultipart(cfg: S3Config, key: string, uploadId: string) {
  const r = await s3fetch(cfg, 'DELETE', key, { query: { uploadId } })
  if (!r.ok && r.status !== 404) await check(r, 'Cancelar envio')
  else await r.body?.cancel()
}

export async function deleteObject(cfg: S3Config, key: string) {
  const r = await s3fetch(cfg, 'DELETE', key)
  if (!r.ok && r.status !== 404) await check(r, 'Apagar')
  else await r.body?.cancel()
}

export async function headObject(cfg: S3Config, key: string) {
  const r = await s3fetch(cfg, 'HEAD', key)
  await r.body?.cancel()
  return r.ok ? { size: Number(r.headers.get('content-length') ?? 0) } : null
}

/** Ligação de descarga com o nome do ficheiro (sem acentos: o filename* em UTF-8 faz alguns Chromium ignorarem o nome). */
export function presignDownload(cfg: S3Config, key: string, filename: string, expires = 3600) {
  const ascii = filename.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '') || 'gravacao'
  return presign(cfg, 'GET', key, {
    expires,
    query: { 'response-content-disposition': `attachment; filename="${ascii}"` },
  })
}
