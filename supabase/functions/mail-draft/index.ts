// Are&Be · Plataforma interna — rascunho de resposta no Zoho Mail de uma pessoa da equipa (sem enviar)
// Chamado apenas pelo servidor: a chave está na tabela privada app_secrets ('mail_draft_key'), sem acesso pelo browser. Usa os tokens de zoho_mail_tokens (ZohoMail.messages.CREATE).
// POST { key, user_email, to, cc?, subject, html, in_reply_to?, ref_header?, replace_draft_id?, drafts_folder_id?, delete_only?, update_draft_id?, attachments? } → cria o rascunho em "Rascunhos", na conversa certa
// attachments?: [{ folder_id, message_id, attachment_id, name }] → anexa ficheiros de um email que já está na caixa da mesma pessoa (descarrega e volta a carregar no Zoho)
//               [{ site_path: 'material/...', name }] → anexa um ficheiro publicado no site da plataforma
//               [{ storage_path: 'anexos/...', name }] → anexa um ficheiro do armazenamento da plataforma (bucket catalog, pasta anexos/)
// replace_draft_id: apaga um rascunho anterior da mesma pessoa (só dentro da pasta Rascunhos), depois de criado o novo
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
    let rj: any = {};
    if (!b.delete_only) {
    const msg: Record<string, unknown> = { fromAddress: t.email, toAddress: String(b.to || ""), subject: String(b.subject || ""), content: String(b.html || ""), mailFormat: "html", mode: "draft" };
    if (b.cc) msg.ccAddress = String(b.cc);
    if (b.in_reply_to) msg.inReplyTo = String(b.in_reply_to);
    if (b.ref_header) msg.refHeader = String(b.ref_header);
    if (Array.isArray(b.attachments) && b.attachments.length) {
      const api = `${t.api_domain || "https://mail.zoho.eu"}/api/accounts/${t.account_id}`, H = { Authorization: `Zoho-oauthtoken ${access}` }, out: unknown[] = [];
      for (const a of b.attachments.slice(0, 10)) {
        let bytes: Uint8Array;
        if (a.site_path) {
          // ficheiro publicado no site da plataforma (só a pasta /material/)
          const sp = String(a.site_path);
          if (!/^material\/[\w\-. ()%]+(\/[\w\-. ()%]+)*$/.test(sp) || sp.includes("..")) return json({ error: "anexo inválido" }, 400);
          const d = await fetch(`https://projetosab.areandbe.pt/${sp}`);
          if (!d.ok) return json({ error: `anexo não encontrado: ${sp} (${d.status})` }, 400);
          bytes = new Uint8Array(await d.arrayBuffer());
        } else if (a.storage_path) {
          // ficheiro preparado pela equipa no armazenamento da plataforma (só a pasta catalog/anexos/)
          const sp = String(a.storage_path);
          if (!/^anexos\/[\w\-. ()]+(\/[\w\-. ()]+)*$/.test(sp) || sp.includes("..")) return json({ error: "anexo inválido" }, 400);
          const { data: f, error: fe } = await admin.storage.from("catalog").download(sp);
          if (fe || !f) return json({ error: `anexo não encontrado: ${sp}` }, 400);
          bytes = new Uint8Array(await f.arrayBuffer());
        } else {
          if (![a.folder_id, a.message_id, a.attachment_id].every((x: unknown) => /^\d+$/.test(String(x || "")))) return json({ error: "anexo inválido" }, 400);
          const d = await fetch(`${api}/folders/${a.folder_id}/messages/${a.message_id}/attachments/${a.attachment_id}`, { headers: H });
          if (!d.ok) return json({ error: `Zoho anexo ${d.status}: ${(await d.text()).slice(0, 200)}` }, 400);
          bytes = new Uint8Array(await d.arrayBuffer());
        }
        const name = String(a.name || "anexo").replace(/[\\/:*?"<>|]/g, "_").slice(0, 150);
        const u = await fetch(`${api}/messages/attachments?fileName=${encodeURIComponent(name)}`, { method: "POST", headers: { ...H, "Content-Type": "application/octet-stream" }, body: bytes });
        const uj = await u.json().catch(() => ({}));
        const info = Array.isArray(uj?.data) ? uj.data[0] : uj?.data;
        if (!u.ok || !info?.storeName) return json({ error: `Zoho carregar anexo ${u.status}: ${JSON.stringify(uj).slice(0, 200)}` }, 400);
        out.push({ storeName: info.storeName, attachmentPath: info.attachmentPath, attachmentName: info.attachmentName || name });
      }
      msg.attachments = out;
    }
    // update_draft_id: tenta gravar por cima do rascunho existente (sem criar outro)
    const url = `${t.api_domain || "https://mail.zoho.eu"}/api/accounts/${t.account_id}/messages` + (b.update_draft_id ? `/${encodeURIComponent(String(b.update_draft_id))}` : "");
    const r = await fetch(url, { method: b.update_draft_id ? "PUT" : "POST", headers: { Authorization: `Zoho-oauthtoken ${access}`, "Content-Type": "application/json" }, body: JSON.stringify(msg) });
    rj = await r.json().catch(() => ({}));
    if (!r.ok) return json({ error: `Zoho ${r.status}: ${JSON.stringify(rj).slice(0, 300)}` }, 400);
    }
    // Substituir um rascunho anterior (só se estiver na pasta Rascunhos): o novo fica criado primeiro, o antigo sai depois
    let replaced: unknown = null;
    if (b.replace_draft_id) {
      const api = `${t.api_domain || "https://mail.zoho.eu"}/api/accounts/${t.account_id}`, H = { Authorization: `Zoho-oauthtoken ${access}` };
      const fj = await (await fetch(`${api}/folders`, { headers: H })).json().catch(() => ({}));
      const drafts = (Array.isArray(fj?.data) ? fj.data : []).find((f: any) => f.folderType === "Drafts" || f.path === "/Drafts");
      // sem permissão para listar pastas: aceita o id da pasta Rascunhos indicado pelo servidor (fica sempre restrito a essa pasta)
      const fid = drafts?.folderId || b.drafts_folder_id;
      if (fid) {
        const d = await fetch(`${api}/folders/${fid}/messages/${encodeURIComponent(String(b.replace_draft_id))}`, { method: "DELETE", headers: H });
        replaced = d.ok ? "ok" : `Zoho ${d.status}: ${(await d.text()).slice(0, 200)}`;
      } else replaced = "sem pasta Rascunhos: " + JSON.stringify(fj).slice(0, 200);
    }
    return json({ ok: true, data: rj?.data || null, replaced });
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
