// Are&Be · Plataforma interna — ligação segura ao Brevo
// A chave do Brevo fica guardada no Supabase (segredo BREVO_API_KEY) e nunca chega ao browser.
// Ações: senders · fetch_html · prepare · test · send · sync
import { createClient } from "npm:@supabase/supabase-js@2";

const BREVO = "https://api.brevo.com/v3";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

async function brevo(path: string, opts: { method?: string; body?: unknown; allow?: number[] } = {}) {
  const key = Deno.env.get("BREVO_API_KEY");
  if (!key) throw new HttpError(500, "Falta configurar a chave do Brevo no Supabase (segredo BREVO_API_KEY).");
  const r = await fetch(BREVO + path, {
    method: opts.method || "GET",
    headers: { "api-key": key, accept: "application/json", "content-type": "application/json" },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok && !(opts.allow || []).includes(r.status)) {
    const msg = (data && (data.message || data.code)) || `erro ${r.status}`;
    throw new HttpError(502, `Brevo: ${msg}`);
  }
  return { status: r.status, data };
}

const EMAIL_RE = /^[^@ ]+@[^@ ]+[.][^@ ]+$/;
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const x = items[i++]; await fn(x); }
  });
  await Promise.all(workers);
}

function splitName(full?: string | null) {
  const parts = String(full || "").trim().split(" ").filter(Boolean);
  return { NOME: parts[0] || "", SOBRENOME: parts.slice(1).join(" ") };
}

const FOOTER = `<div style="font-family:Arial,sans-serif;font-size:12px;color:#888;text-align:center;padding:24px 16px">
Are&amp;Be, LDA · Recebeu este email porque é contacto da Are&amp;Be.<br>
<a href="{{ unsubscribe }}" style="color:#888">Cancelar subscrição</a></div>`;

async function buildHtml(n: any) {
  let html = (n.html_content || "").trim();
  if (!html && n.html_url) {
    if (!(String(n.html_url).startsWith("http://") || String(n.html_url).startsWith("https://"))) throw new HttpError(400, "O link do conteúdo tem de começar por http:// ou https://");
    const r = await fetch(n.html_url);
    if (!r.ok) throw new HttpError(400, `Não foi possível abrir o link do conteúdo (${r.status}).`);
    html = await r.text();
  }
  if (html.length < 20) throw new HttpError(400, "Falta o conteúdo do email: indica o link da newsletter ou cola o HTML.");
  if (!/unsubscribe/i.test(html)) {
    html = /<[/]body>/i.test(html) ? html.replace(/<[/]body>/i, FOOTER + "</body>") : html + FOOTER;
  }
  return html;
}

async function ensureFolder(): Promise<number> {
  const { data } = await brevo("/contacts/folders?limit=50&offset=0");
  const found = (data?.folders || []).find((f: any) => f.name === "Plataforma Are&Be");
  if (found) return found.id;
  const created = await brevo("/contacts/folders", { method: "POST", body: { name: "Plataforma Are&Be" } });
  return created.data.id;
}

async function upsertContact(c: any, listId?: number) {
  const body: any = { email: c.email.toLowerCase(), updateEnabled: true, attributes: splitName(c.name) };
  if (listId) body.listIds = [listId];
  await brevo("/contacts", { method: "POST", body, allow: [204] });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (req.method !== "POST") throw new HttpError(405, "Método não permitido.");
    const auth = req.headers.get("Authorization") || "";
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const db = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: member, error: mErr } = await db.rpc("is_member");
    if (mErr || !member) throw new HttpError(401, "Sessão inválida ou conta sem acesso.");

    const body = await req.json().catch(() => ({}));
    const action = body.action;

    if (action === "senders") {
      const { data } = await brevo("/senders");
      return json({ senders: (data?.senders || []).filter((s: any) => s.active).map((s: any) => ({ id: s.id, name: s.name, email: s.email })) });
    }

    if (action === "fetch_html") {
      const link = String(body.url || "").trim();
      if (!(link.startsWith("http://") || link.startsWith("https://"))) throw new HttpError(400, "O link tem de começar por http:// ou https://");
      const r = await fetch(link, { redirect: "follow" });
      if (!r.ok) throw new HttpError(400, `Não foi possível abrir o link (${r.status}).`);
      const html = await r.text();
      if (html.length > 2_000_000) throw new HttpError(400, "A página é demasiado grande para um email.");
      return json({ html });
    }

    const nid = body.newsletter_id;
    if (!nid) throw new HttpError(400, "Falta indicar a newsletter.");
    const { data: n, error: nErr } = await db.from("newsletters").select("*").eq("id", nid).single();
    if (nErr || !n) throw new HttpError(404, "Newsletter não encontrada.");

    // Guardar os dados do formulário (assunto, remetente, conteúdo…)
    if (["prepare", "test", "send"].includes(action) && body.fields) {
      const f = body.fields;
      const upd: any = {};
      for (const k of ["subject", "preview_text", "sender_id", "reply_to", "html_url", "html_content"]) if (k in f) upd[k] = f[k] === "" ? null : f[k];
      const { data: saved, error } = await db.from("newsletters").update(upd).eq("id", nid).select().single();
      if (error) throw new HttpError(400, error.message);
      Object.assign(n, saved);
    }

    if (action === "prepare" || action === "test" || action === "send") {
      if (n.brevo_status === "enviada") throw new HttpError(400, "Esta newsletter já foi enviada pelo Brevo. Cria uma nova newsletter para um novo envio.");
      if (!n.subject) throw new HttpError(400, "Falta o assunto do email.");
      if (!n.sender_id) throw new HttpError(400, "Falta escolher o remetente.");
      const html = await buildHtml(n);

      // Destinatários: contactos "por enviar" com email válido
      const { data: contacts, error: cErr } = await db.from("newsletter_contacts").select("id,name,email,status").eq("newsletter_id", nid);
      if (cErr) throw new HttpError(400, cErr.message);
      const recipients = (contacts || []).filter((c: any) => c.status === "por_enviar" && c.email && EMAIL_RE.test(c.email));
      if (action === "send" && !recipients.length) throw new HttpError(400, 'Não há contactos «por enviar» nesta newsletter.');

      // Lista no Brevo (uma por newsletter)
      let listId = n.brevo_list_id;
      if (!listId) {
        const folderId = await ensureFolder();
        const created = await brevo("/contacts/lists", { method: "POST", body: { name: `${n.name} · plataforma`, folderId } });
        listId = created.data.id;
      }
      await pool(recipients, 6, (c: any) => upsertContact(c, listId));

      // Campanha (rascunho)
      const campaign: any = {
        name: n.name,
        subject: n.subject,
        sender: { id: Number(n.sender_id) },
        htmlContent: html,
        recipients: { listIds: [listId] },
      };
      if (n.preview_text) campaign.previewText = n.preview_text;
      // links com origem: o Brevo acrescenta utm_source/utm_medium/utm_campaign a cada link
      campaign.utmCampaign = String(n.name || "newsletter").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "newsletter";
      if (n.reply_to) campaign.replyTo = n.reply_to;
      let campaignId = n.brevo_campaign_id;
      if (campaignId) {
        await brevo(`/emailCampaigns/${campaignId}`, { method: "PUT", body: campaign, allow: [204] });
      } else {
        const created = await brevo("/emailCampaigns", { method: "POST", body: campaign });
        campaignId = created.data.id;
      }
      await db.from("newsletters").update({ brevo_list_id: listId, brevo_campaign_id: campaignId, brevo_status: n.brevo_status === "agendada" ? "agendada" : "rascunho" }).eq("id", nid);

      if (action === "prepare") return json({ ok: true, campaignId, listId, recipients: recipients.length });

      if (action === "test") {
        const emails: string[] = (body.emails || []).map((e: string) => String(e).trim().toLowerCase()).filter((e: string) => EMAIL_RE.test(e));
        if (!emails.length) throw new HttpError(400, "Indica pelo menos um email válido para o teste.");
        await pool(emails, 3, (e: string) => upsertContact({ email: e, name: "" }));
        await brevo(`/emailCampaigns/${campaignId}/sendTest`, { method: "POST", body: { emailTo: emails }, allow: [204] });
        return json({ ok: true, campaignId, tested: emails });
      }

      // Enviar agora ou agendar
      const when: string | null = body.scheduled_at || null;
      if (when) {
        await brevo(`/emailCampaigns/${campaignId}`, { method: "PUT", body: { scheduledAt: when }, allow: [204] });
      } else {
        await brevo(`/emailCampaigns/${campaignId}/sendNow`, { method: "POST", allow: [204] });
      }
      const sentDay = when ? String(when).slice(0, 10) : today();
      const ids = recipients.map((c: any) => c.id);
      for (let i = 0; i < ids.length; i += 200) {
        await db.from("newsletter_contacts").update({ status: "enviado", sent_at: sentDay, opened_at: null }).in("id", ids.slice(i, i + 200));
      }
      await db.from("newsletters").update({
        brevo_status: when ? "agendada" : "enviada", scheduled_at: when, sent_on: when ? null : new Date().toISOString(),
        send_date: sentDay,
      }).eq("id", nid);
      return json({ ok: true, campaignId, sent: ids.length, scheduled: !!when });
    }

    if (action === "sync") {
      if (!n.brevo_campaign_id) throw new HttpError(400, "Esta newsletter ainda não foi enviada pelo Brevo.");
      const { data: camp } = await brevo(`/emailCampaigns/${n.brevo_campaign_id}?statistics=globalStats&excludeHtmlContent=true`);
      const gs = camp?.statistics?.globalStats || camp?.statistics?.campaignStats?.[0] || {};
      const stats = {
        status: camp?.status, sentDate: camp?.sentDate || null,
        sent: gs.sent ?? null, delivered: gs.delivered ?? null, uniqueViews: gs.uniqueViews ?? null, viewed: gs.viewed ?? null,
        uniqueClicks: gs.uniqueClicks ?? null, hardBounces: gs.hardBounces ?? null, softBounces: gs.softBounces ?? null,
        unsubscriptions: gs.unsubscriptions ?? null, complaints: gs.complaints ?? null,
      };
      const upd: any = { brevo_stats: stats, last_sync_at: new Date().toISOString() };
      if (camp?.status === "sent") { upd.brevo_status = "enviada"; if (camp.sentDate) upd.sent_on = camp.sentDate; }
      await db.from("newsletters").update(upd).eq("id", nid);

      let changed = 0;
      if (camp?.status === "sent" && camp.sentDate) {
        const start = String(camp.sentDate).slice(0, 10);
        const end = [addDays(start, 89), today()].sort()[0];
        const oldEnough = (Date.now() - new Date(camp.sentDate).getTime()) > 2 * 864e5;
        const { data: contacts } = await db.from("newsletter_contacts").select("id,email,status,opened_at,delivery_note").eq("newsletter_id", nid).in("status", ["enviado", "nao_lido", "lido"]);
        const cid = Number(n.brevo_campaign_id);
        const updates: { id: string; patch: any }[] = [];
        await pool(contacts || [], 5, async (c: any) => {
          if (!c.email) return;
          const r = await brevo(`/contacts/${encodeURIComponent(c.email)}/campaignStats?startDate=${start}&endDate=${end}`, { allow: [404, 400] });
          if (r.status >= 400) return;
          const s = r.data || {};
          const mine = (arr: any) => (Array.isArray(arr) ? arr : []).filter((x: any) => Number(x.campaignId) === cid);
          const opened = mine(s.opened);
          const bounced = mine(s.hardBounces).length || mine(s.softBounces).length;
          const unsub = mine(s.unsubscriptions?.userUnsubscription).length;
          const patch: any = {};
          if (opened.length && c.status !== "lido") {
            patch.status = "lido";
            patch.opened_at = String(opened[0].eventTime || today()).slice(0, 10);
          } else if (!opened.length && c.status === "enviado" && oldEnough && !bounced) {
            patch.status = "nao_lido";
            patch.opened_at = today();
          }
          const note = bounced ? "Email devolvido (endereço com problema)" : unsub ? "Cancelou a subscrição" : null;
          if (note && note !== c.delivery_note) patch.delivery_note = note;
          if (Object.keys(patch).length) updates.push({ id: c.id, patch });
        });
        for (const u of updates) { await db.from("newsletter_contacts").update(u.patch).eq("id", u.id); changed++; }
      }
      return json({ ok: true, stats, changed });
    }

    throw new HttpError(400, "Ação desconhecida.");
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return json({ error: (e as Error).message || "Erro inesperado." }, status);
  }
});
