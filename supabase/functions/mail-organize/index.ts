// Are&Be · Plataforma interna — arrumação do Zoho Mail de uma pessoa da equipa (pastas e etiquetas). Nunca apaga emails.
// Chamado apenas pelo servidor (chave privada em app_secrets 'mail_draft_key'). Usa os tokens de zoho_mail_tokens (permissões v2).
// POST { key, user_email, op, ... }   (ou { key, mailbox: 'billing@areandbe.pt', op, ... } para uma caixa partilhada)
//   op=folders                                   → lista as pastas (id, nome, caminho)
//   op=labels                                    → lista as etiquetas
//   op=create_folder { name, parent_id? }        → cria uma pasta (devolve o id; se já existir com o mesmo caminho, devolve essa)
//   op=rename_folder { folder_id, name }        → muda o nome de uma pasta
//   op=create_label { name, color? }              → cria uma etiqueta (se já existir com o mesmo nome, devolve essa)
//   op=list { folder_id, start?, limit? }        → lista emails de uma pasta (id, assunto, remetente, data)
//   op=search { search, start?, limit? }         → pesquisa na caixa toda (sintaxe Zoho, ex.: entire:elis.com)
//   op=content { folder_id, id, max? }         → texto de um email (sem HTML), para ler antes de arrumar
//   op=header { folder_id, id }                 → Message-ID e References de um email (para responder na mesma conversa)
//   op=attachments { folder_id, id }            → lista os anexos de um email
//   op=save_attachment { folder_id, id, attachment_id, path, bucket? } → guarda um anexo no armazenamento da plataforma (project-files; ou contabilidade em AAAA-MM/fatura_fornecedor/)
//   op=move  { ids: [], to_folder_id }          → move emails para uma pasta
//   op=label { ids: [], label_id }               → aplica uma etiqueta
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

async function accessToken(t: any, shared = false) {
  if (t.access_token && t.access_expires && new Date(t.access_expires).getTime() > Date.now() + 60000) return t.access_token as string;
  const { data: c } = await admin.from("zoho_config").select("mail_client_id,mail_client_secret").eq("id", 1).single();
  const r = await fetch(`${t.accounts_server || "https://accounts.zoho.eu"}/oauth/v2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: c!.mail_client_id, client_secret: c!.mail_client_secret, refresh_token: t.refresh_token }) });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error("Zoho: " + JSON.stringify(j).slice(0, 200));
  const upd = { access_token: j.access_token, access_expires: new Date(Date.now() + (Number(j.expires_in) || 3600) * 1000).toISOString() };
  if (shared) await admin.from("zoho_shared_tokens").update(upd).eq("address", t.address);
  else await admin.from("zoho_mail_tokens").update(upd).eq("user_id", t.user_id);
  return j.access_token as string;
}

Deno.serve(async (req) => {
  let b: any = {}; try { b = await req.json(); } catch { /* vazio */ }
  const { data: k } = await admin.from("app_secrets").select("value").eq("name", "mail_draft_key").maybeSingle();
  if (!k?.value || b.key !== k.value) return json({ error: "no" }, 403);
  try {
    // caixa partilhada (ex.: billing@areandbe.pt), ligada em zoho_shared_tokens: mailbox no pedido em vez de user_email
    let t: any = null, shared = false;
    if (b.mailbox) {
      const { data: st } = await admin.from("zoho_shared_tokens").select("*").ilike("address", String(b.mailbox)).maybeSingle();
      if (!st?.refresh_token || !st.account_id) return json({ error: "Caixa partilhada não ligada" }, 400);
      t = st; shared = true;
    } else {
      const { data: p } = await admin.from("profiles").select("id").ilike("email", String(b.user_email || "")).maybeSingle();
      if (!p) return json({ error: "pessoa não encontrada" }, 404);
      const { data: tt } = await admin.from("zoho_mail_tokens").select("*").eq("user_id", p.id).maybeSingle();
      if (!tt?.refresh_token || !tt.account_id) return json({ error: "Zoho Mail não ligado" }, 400);
      if ((tt.scopes_v || 1) < 2) return json({ error: "Falta voltar a ligar o Zoho com as permissões de arrumação." }, 400);
      t = tt;
    }
    const access = await accessToken(t, shared);
    const api = `${t.api_domain || "https://mail.zoho.eu"}/api/accounts/${t.account_id}`;
    const H = { Authorization: `Zoho-oauthtoken ${access}`, "Content-Type": "application/json" };
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(api + path, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`Zoho ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
      return j?.data;
    };
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).filter((x: string) => /^\d+$/.test(x)).slice(0, 500);
    switch (b.op) {
      case "folders": {
        const d = await call("GET", "/folders");
        return json({ ok: true, data: (d || []).map((f: any) => ({ id: f.folderId, name: f.folderName, path: f.path, type: f.folderType, parent: f.parentFolderId || null })) });
      }
      case "labels": {
        const d = await call("GET", "/labels");
        return json({ ok: true, data: (d || []).map((l: any) => ({ id: l.labelId, name: l.displayName, color: l.color })) });
      }
      case "create_folder": {
        const name = String(b.name || "").trim();
        if (!name || name.length > 60) return json({ error: "nome inválido" }, 400);
        const all = await call("GET", "/folders");
        const parent = b.parent_id ? (all || []).find((f: any) => String(f.folderId) === String(b.parent_id)) : null;
        const path = (parent ? parent.path : "") + "/" + name;
        const ex = (all || []).find((f: any) => String(f.path).toLowerCase() === path.toLowerCase());
        if (ex) return json({ ok: true, data: { id: ex.folderId, path: ex.path, existed: true } });
        const d = await call("POST", "/folders", { folderName: name, ...(parent ? { parentFolderId: String(parent.folderId) } : {}) });
        return json({ ok: true, data: { id: d?.folderId, path: d?.path || path, existed: false } });
      }
      case "rename_folder": {
        const name = String(b.name || "").trim();
        if (!name || name.length > 60 || !/^\d+$/.test(String(b.folder_id || ""))) return json({ error: "faltam pasta ou nome" }, 400);
        await call("PUT", `/folders/${b.folder_id}`, { mode: "rename", folderName: name });
        return json({ ok: true, data: { id: String(b.folder_id), name } });
      }
      case "create_label": {
        const name = String(b.name || "").trim();
        if (!name || name.length > 40) return json({ error: "nome inválido" }, 400);
        const all = await call("GET", "/labels");
        const ex = (all || []).find((l: any) => String(l.displayName).toLowerCase() === name.toLowerCase());
        if (ex) return json({ ok: true, data: { id: ex.labelId, name: ex.displayName, existed: true } });
        const color = /^#[0-9a-fA-F]{6}$/.test(String(b.color || "")) ? String(b.color) : "#FCCB00";
        const d = await call("POST", "/labels", { displayName: name, color });
        return json({ ok: true, data: { id: d?.labelId, name, existed: false } });
      }
      case "list": {
        const q = new URLSearchParams({ folderId: String(b.folder_id || ""), start: String(Number(b.start) || 1), limit: String(Math.min(Number(b.limit) || 200, 200)) });
        const d = await call("GET", `/messages/view?${q}`);
        return json({ ok: true, data: (d || []).map((m: any) => ({ id: m.messageId, from: m.fromAddress, sender: m.sender, subject: m.subject, t: m.receivedTime, folder: m.folderId })) });
      }
      case "search": {
        const key = String(b.search || "").trim();
        if (!key || key.length > 200) return json({ error: "pesquisa inválida" }, 400);
        const q = new URLSearchParams({ searchKey: key, start: String(Number(b.start) || 1), limit: String(Math.min(Number(b.limit) || 200, 200)), includeto: "true" });
        const d = await call("GET", `/messages/search?${q}`);
        return json({ ok: true, data: (d || []).map((m: any) => ({ id: m.messageId, folder: m.folderId, from: m.fromAddress, sender: m.sender, to: m.toAddress, cc: m.ccAddress, subject: m.subject, t: m.receivedTime })) });
      }
      case "content": {
        if (!/^\d+$/.test(String(b.folder_id || "")) || !/^\d+$/.test(String(b.id || ""))) return json({ error: "faltam pasta ou id" }, 400);
        const d = await call("GET", `/folders/${b.folder_id}/messages/${b.id}/content`);
        const txt = String(d?.content || "").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
        const links = [...new Set([...String(d?.content || "").matchAll(/href=["']([^"']+)["']/gi)].map((m) => m[1].replace(/&amp;/g, "&")))].slice(0, 40);
        return json({ ok: true, data: { id: String(b.id), text: txt.slice(0, Math.min(Number(b.max) || 1500, 4000)), links } });
      }
      case "header": {
        if (!/^\d+$/.test(String(b.folder_id || "")) || !/^\d+$/.test(String(b.id || ""))) return json({ error: "faltam pasta ou id" }, 400);
        const d = await call("GET", `/folders/${b.folder_id}/messages/${b.id}/header`);
        const raw = String(d?.headerContent || "").replace(/\r?\n[ \t]+/g, " ");
        const get = (n: string) => (raw.match(new RegExp(`^${n}:\\s*(.*)$`, "im")) || [])[1]?.trim() || null;
        return json({ ok: true, data: { message_id: get("Message-ID"), references: get("References"), in_reply_to: get("In-Reply-To"), cc: get("Cc"), from: get("From"), to: get("To"), date: get("Date") } });
      }
      case "attachments": {
        if (!/^\d+$/.test(String(b.folder_id || "")) || !/^\d+$/.test(String(b.id || ""))) return json({ error: "faltam pasta ou id" }, 400);
        const d = await call("GET", `/folders/${b.folder_id}/messages/${b.id}/attachmentinfo`);
        return json({ ok: true, data: (d?.attachments || []).map((a: any) => ({ id: String(a.attachmentId), name: a.attachmentName, size: a.attachmentSize })) });
      }
      case "save_attachment": {
        // descarrega um anexo do Zoho e guarda-o no armazenamento da plataforma (bucket project-files), num caminho permitido
        const path = String(b.path || "");
        if (!/^\d+$/.test(String(b.folder_id || "")) || !/^\d+$/.test(String(b.id || "")) || !/^\d+$/.test(String(b.attachment_id || ""))) return json({ error: "faltam pasta, id ou anexo" }, 400);
        const bucket = b.bucket === "contabilidade" ? "contabilidade" : "project-files";
        const okPath = bucket === "contabilidade" ? /^\d{4}-\d{2}\/fatura_fornecedor\/[\w\-.À-ÿ]+$/.test(path) : /^(tour|finance|projects?)\/[\w\-./À-ÿ]+$/.test(path);
        if (!okPath || path.includes("..")) return json({ error: "caminho inválido" }, 400);
        const r = await fetch(`${api}/folders/${b.folder_id}/messages/${b.id}/attachments/${b.attachment_id}`, { headers: { Authorization: `Zoho-oauthtoken ${access}` } });
        if (!r.ok) return json({ error: `Zoho ${r.status}` }, 502);
        const buf = new Uint8Array(await r.arrayBuffer());
        const mime = r.headers.get("content-type")?.split(";")[0] || "application/octet-stream";
        const up = await admin.storage.from(bucket).upload(path, buf, { contentType: mime, upsert: false });
        if (up.error) return json({ error: up.error.message }, 500);
        return json({ ok: true, data: { path, size: buf.length, mime } });
      }
      case "move": {
        if (!ids.length || !/^\d+$/.test(String(b.to_folder_id || ""))) return json({ error: "faltam ids ou pasta" }, 400);
        await call("PUT", "/updatemessage", { mode: "moveMessage", messageId: ids, destfolderId: String(b.to_folder_id) });
        return json({ ok: true, moved: ids.length });
      }
      case "label": {
        if (!ids.length || !/^\d+$/.test(String(b.label_id || ""))) return json({ error: "faltam ids ou etiqueta" }, 400);
        await call("PUT", "/updatemessage", { mode: "applyLabel", messageId: ids, labelId: [String(b.label_id)] });
        return json({ ok: true, labeled: ids.length });
      }
      default: return json({ error: "op desconhecida" }, 400);
    }
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
