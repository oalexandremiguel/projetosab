// Leitura (só leitura) de caixas Zoho Mail para análise de oportunidades e contactos. Chamado apenas pelo servidor (chave).
// Várias caixas: cada uma é uma linha em integration_tokens (provider 'zoho_mail' = Mariana, 'zoho_mail_<nome>' = outras).
// Ações: exchange · get · sync (uma pasta) · content (um email) · sync-recent (todas as caixas e pastas, corre de hora a hora pelo pg_cron)
import { createClient } from 'npm:@supabase/supabase-js@2';
// A chave não fica no repositório. A versão publicada no Supabase tem-na como valor por omissão e a tarefa
// agendada 'mail-sync-hourly' (pg_cron) envia-a. Antes de republicar a partir daqui, criar o segredo ZM_READER_KEY
// no Supabase (Edge Functions → Secrets) com o mesmo valor, senão a sincronização de hora a hora deixa de funcionar.
const KEY = Deno.env.get('ZM_READER_KEY') || '';
const ACC = 'https://accounts.zoho.eu', API = 'https://mail.zoho.eu/api';
const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const j = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } });
const prov = (b: any) => String(b.provider || 'zoho_mail');
const boxOfProv = (p: string) => p === 'zoho_mail' ? 'mariana' : p.replace(/^zoho_mail_/, '');
const boxOf = (b: any) => String(b.mailbox || boxOfProv(prov(b)));
async function row(p: string){ const { data } = await sb.from('integration_tokens').select('*').eq('provider', p).maybeSingle(); return data; }
async function access(r: any){
  if(r.access_token && r.access_exp && new Date(r.access_exp).getTime() > Date.now() + 60000) return r.access_token as string;
  const u = `${ACC}/oauth/v2/token?refresh_token=${encodeURIComponent(r.refresh_token)}&client_id=${encodeURIComponent(r.client_id)}&client_secret=${encodeURIComponent(r.client_secret)}&grant_type=refresh_token`;
  const t = await (await fetch(u, { method: 'POST' })).json();
  if(!t.access_token) throw new Error('token: ' + JSON.stringify(t));
  await sb.from('integration_tokens').update({ access_token: t.access_token, access_exp: new Date(Date.now() + 50 * 60000).toISOString() }).eq('provider', r.provider);
  return t.access_token as string;
}
async function zget(tok: string, path: string){ const r = await fetch(API + path, { headers: { Authorization: 'Zoho-oauthtoken ' + tok } }); const t = await r.text(); try{ return JSON.parse(t); }catch(_){ return { raw: t.slice(0, 500), status: r.status }; } }
const dec = (s: string) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'");
const toRow = (m: any, box: string, folder: string, folderId: string) => ({ message_id: String(m.messageId), mailbox: box, folder, folder_id: String(folderId), thread_id: m.threadId ? String(m.threadId) : null,
  from_addr: dec(m.fromAddress), sender: dec(m.sender), to_addr: dec(m.toAddress), cc_addr: dec(m.ccAddress), subject: dec(m.subject).slice(0, 500), summary: dec(m.summary).slice(0, 1200),
  received_at: new Date(Number(m.receivedTime) || Number(m.sentDateInGMT) || Date.now()).toISOString(), has_attachment: m.hasAttachment === '1' || m.hasAttachment === true,
  is_read: m.status === '1' ? true : m.status === '0' ? false : null, synced_at: new Date().toISOString() });
// pastas que não interessam (lixo, spam, rascunhos, modelos, saída, adiados, notificações e newsletters automáticas do Zoho)
const SKIP = new Set(['Drafts', 'Templates', 'Spam', 'Trash', 'Outbox', 'Snoozed']);
const SKIP_NAMES = new Set(['Notification', 'NewsLetter']);

async function syncFolder(tok: string, acc: string, box: string, folder: string, folderId: string, cutoff: number, maxPages: number, deadline: number){
  let start = 1, n = 0, pages = 0;
  while(pages < maxPages && Date.now() < deadline){
    const res = await zget(tok, `/accounts/${acc}/messages/view?folderId=${folderId}&start=${start}&limit=200&sortBy=date&sortorder=false&includeto=true`);
    if(!Array.isArray(res?.data)) throw new Error(`zoho ${folder}: ` + JSON.stringify(res).slice(0, 200));
    const list = res.data; if(!list.length) break;
    const { error } = await sb.from('mail_index').upsert(list.map((m: any) => toRow(m, box, folder, folderId)), { onConflict: 'message_id' });
    if(error) throw new Error(error.message);
    n += list.length; start += list.length; pages++;
    const oldest = Math.min(...list.map((m: any) => Number(m.receivedTime) || Date.now()));
    if(oldest < cutoff || list.length < 200) break;
  }
  return n;
}

async function syncRecent(budgetMs: number){
  const deadline = Date.now() + budgetMs, out: any[] = [];
  const { data: provs } = await sb.from('integration_tokens').select('*').like('provider', 'zoho_mail%');
  for(const r of provs || []){
    const box = boxOfProv(r.provider); let n = 0, done = 0;
    try{
      const tok = await access(r);
      const accs = Array.isArray(r.account) ? r.account : [r.account];
      const acc = String(accs[0]?.accountId || ''); if(!acc) throw new Error('sem accountId');
      const fres = await zget(tok, `/accounts/${acc}/folders`);
      if(!Array.isArray(fres?.data)) throw new Error('pastas: ' + JSON.stringify(fres).slice(0, 200));
      // nomes de pasta já usados na plataforma (para não mudar os rótulos existentes)
      const { data: known } = await sb.rpc('mail_folder_labels', { p_mailbox: box });
      const label = new Map((known || []).map((k: any) => [String(k.folder_id), k.folder]));
      const { data: last } = await sb.rpc('mail_folder_last', { p_mailbox: box });
      const lastAt = new Map((last || []).map((k: any) => [String(k.folder_id), new Date(k.last_at).getTime()]));
      const folders = fres.data.filter((f: any) => !SKIP.has(f.folderType) && !SKIP_NAMES.has(f.folderName))
        .map((f: any) => ({ id: String(f.folderId), name: label.get(String(f.folderId)) || String(f.path || f.folderName).replace(/^\/(Inbox\/)?/, ''), main: ['Inbox', 'Sent'].includes(f.folderName) && (f.path === '/Inbox' || f.path === '/Sent') }));
      // Inbox e Enviados primeiro, em todas as corridas; as outras pastas rodam (começa num ponto diferente a cada hora)
      const main = folders.filter((f: any) => f.main), rest = folders.filter((f: any) => !f.main);
      const off = rest.length ? (new Date().getUTCHours() * 7) % rest.length : 0;
      const order = [...main, ...rest.slice(off), ...rest.slice(0, off)];
      for(const f of order){
        if(Date.now() > deadline) break;
        // vai até 1 dia antes do último email guardado dessa pasta (mín. 3 dias atrás) para apanhar novos e refrescar "lido"
        const prev = lastAt.get(f.id) ?? 0;
        const cutoff = Math.min(prev ? prev - 86400000 : Date.now() - 14 * 86400000, Date.now() - 3 * 86400000);
        n += await syncFolder(tok, acc, box, f.name, f.id, cutoff, f.main ? 10 : 3, deadline); done++;
      }
      await sb.from('mail_sync_state').upsert({ mailbox: box, last_run: new Date().toISOString(), last_n: n, folders_done: done, last_error: null });
      out.push({ box, n, folders: done, of: order.length });
    }catch(e){
      await sb.from('mail_sync_state').upsert({ mailbox: box, last_run: new Date().toISOString(), last_n: n, folders_done: done, last_error: String(e).slice(0, 500) });
      out.push({ box, error: String(e) });
    }
  }
  return out;
}

Deno.serve(async (req) => {
  let b: any = {}; try{ b = await req.json(); }catch(_){}
  if(!KEY || b.key !== KEY) return j({ error: 'no' }, 403);
  try{
    if(b.action === 'sync-recent') return j({ ok: true, boxes: await syncRecent(Number(b.budget_ms) || 110000) });
    const p = prov(b);
    if(b.action === 'exchange'){
      // credenciais podem vir no pedido (nova caixa) ou já estar guardadas
      let r: any = await row(p);
      const cid = b.client_id || r?.client_id, sec = b.client_secret || r?.client_secret;
      if(!cid || !sec) return j({ error: 'faltam client_id/client_secret' }, 400);
      const u = `${ACC}/oauth/v2/token?code=${encodeURIComponent(b.code)}&client_id=${encodeURIComponent(cid)}&client_secret=${encodeURIComponent(sec)}&grant_type=authorization_code`;
      const t = await (await fetch(u, { method: 'POST' })).json();
      if(!t.refresh_token) return j({ error: t }, 400);
      const acc = await zget(t.access_token, '/accounts');
      const { error } = await sb.from('integration_tokens').upsert({ provider: p, client_id: cid, client_secret: sec, refresh_token: t.refresh_token, account: acc?.data || acc, access_token: t.access_token, access_exp: new Date(Date.now() + 50 * 60000).toISOString(), updated_at: new Date().toISOString() }, { onConflict: 'provider' });
      if(error) return j({ error: error.message }, 500);
      return j({ ok: true, accounts: (acc?.data || []).map((a: any) => ({ accountId: a.accountId, email: a.primaryEmailAddress || a.mailboxAddress, name: a.displayName })) });
    }
    const r = await row(p); if(!r) return j({ error: 'caixa não ligada: ' + p }, 404);
    const tok = await access(r);
    if(b.action === 'get') return j(await zget(tok, b.path));
    if(b.action === 'sync'){
      const n = await syncFolder(tok, b.account, boxOf(b), b.folder, String(b.folderId), Number(b.since) || 0, b.pages || 5, Date.now() + 120000);
      return j({ ok: true, n });
    }
    if(b.action === 'content'){
      const res = await zget(tok, `/accounts/${b.account}/folders/${b.folderId}/messages/${b.messageId}/content`);
      return j(res);
    }
    return j({ error: 'action' }, 400);
  }catch(e){ return j({ error: String(e) }, 500); }
});
