// Are&Be · Plataforma interna — rascunho de resposta no Zoho Mail de uma pessoa da equipa (sem enviar)
// Chamado apenas pelo servidor: a chave está na tabela privada app_secrets ('mail_draft_key'), sem acesso pelo browser. Usa os tokens de zoho_mail_tokens (ZohoMail.messages.CREATE).
// POST { key, user_email, to, cc?, subject, html, in_reply_to?, ref_header? } → cria o rascunho em "Rascunhos", na conversa certa
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

async function accessToken(t: any) {
  if (t.access_token && t.access_expires && new Date(t.access_expires).getTime() > Date.now() + 60000) return t.access_token as string;
  const { data: c } = await admin.from("zoho_config").select("mail_client_id,mail_client_secret").eq("id", 1).single();
  const r = await fetch(`${t.accounts_server || "https://accounts.zoho.eu"}/oauth/v2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: c!.mail_client_id, client_secret: c!.mail_client_secret, refresh_token: t.refresh_token }) });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error("Zoho: " + JSON.stringify(j).slice(0, 200));
  await admin.from("zoho_mail_tokens").update({ access_token: j.access_token, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString() }).eq("user_id", t.user_id);
  return j.access_token as string;
}

Deno.serve(async (req) => {
  let b: any = {}; try { b = await req.json(); } catch { /* vazio */ }
  const { data: k } = await admin.from("app_secrets").select("value").eq("name", "mail_draft_key").maybeSingle();
  if (!k?.value || b.key !== k.value) return json({ error: "no" }, 403);
  try {
    const { data: p } = await admin.from("profiles").select("id").ilike("email", String(b.user_email || "")).maybeSingle();
    if (!p) return json({ error: "pessoa não encontrada" }, 404);
    const { data: t } = await admin.from("zoho_mail_tokens").select("*").eq("user_id", p.id).maybeSingle();
    if (!t?.refresh_token || !t.account_id) return json({ error: "Zoho Mail não ligado" }, 400);
    const access = await accessToken(t);
    const msg: Record<string, unknown> = { fromAddress: t.email, toAddress: String(b.to || ""), subject: String(b.subject || ""), content: String(b.html || ""), mailFormat: "html", mode: "draft" };
    if (b.cc) msg.ccAddress = String(b.cc);
    if (b.in_reply_to) msg.inReplyTo = String(b.in_reply_to);
    if (b.ref_header) msg.refHeader = String(b.ref_header);
    const r = await fetch(`${t.api_domain || "https://mail.zoho.eu"}/api/accounts/${t.account_id}/messages`, { method: "POST", headers: { Authorization: `Zoho-oauthtoken ${access}`, "Content-Type": "application/json" }, body: JSON.stringify(msg) });
    const rj = await r.json().catch(() => ({}));
    if (!r.ok) return json({ error: `Zoho ${r.status}: ${JSON.stringify(rj).slice(0, 300)}` }, 400);
    return json({ ok: true, data: rj?.data || null });
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
