// Are&Be · Plataforma interna — email automático de confirmação aos pedidos da landing do Auditório Bombeiros Pinhal Novo
// Chamado apenas pelo servidor (zm_call, a partir de submit_venue_lead / venue_request), com a chave interna de app_secrets ('mail_draft_key').
// Envia pelo Brevo (segredo BREVO_API_KEY) com remetente e resposta para o Alexandre Miguel, e junta a assinatura dele (profiles.mail_signature).
// POST { key, kind: 'reuniao' | 'data', to, name, company?, event_type?, room?, when?, artist?, title?, date?, agenda? }
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const SENDER = { email: "alexandre.miguel@areandbe.pt", name: "Alexandre Miguel · Auditório Bombeiros Pinhal Novo" };
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const first = (n: string) => esc(String(n || "").trim().split(/\s+/)[0]);
const longDate = (d: string) => { try { return new Date(d + "T12:00:00Z").toLocaleDateString("pt-PT", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Lisbon" }); } catch { return d; } };

Deno.serve(async (req) => {
  let b: any = {}; try { b = await req.json(); } catch { /* vazio */ }
  const { data: k } = await admin.from("app_secrets").select("value").eq("name", "mail_draft_key").maybeSingle();
  if (!k?.value || b.key !== k.value) return json({ error: "no" }, 403);
  const to = String(b.to || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return json({ error: "email inválido" }, 400);
  const key = Deno.env.get("BREVO_API_KEY");
  if (!key) return json({ error: "Falta a chave do Brevo." }, 500);
  try {
    const { data: me } = await admin.from("profiles").select("mail_signature").ilike("email", SENDER.email).maybeSingle();
    const P = (t: string) => `<p style="margin:0 0 12px">${t}</p>`;
    const rows = (L: [string, unknown][]) => L.filter(([, v]) => v).map(([l, v]) => `${esc(l)}: <b>${esc(v)}</b>`).join("<br>");
    let subject = "", body = "";
    if (b.kind === "data") {
      subject = "Recebemos o seu pedido de data · Auditório Bombeiros Pinhal Novo";
      const det = rows([["Artista / banda", b.artist], ["Espetáculo", b.title], ["Sala", b.room], ["Data pretendida", b.date ? longDate(String(b.date)) : ""]]);
      body = P(`Olá ${first(b.name)},`) + P("Recebemos o seu pedido de data no Auditório Bombeiros Pinhal Novo. Vamos analisá-lo e entramos em contacto em até 2 dias úteis com a disponibilidade e as condições.")
        + (det ? P(det) : "") + P("Obrigado pelo interesse e até breve,");
    } else {
      subject = "Recebemos o seu pedido · Auditório Bombeiros Pinhal Novo";
      const det = rows([["Empresa", b.company], ["Tipo de evento", b.event_type], ["Sala de interesse", b.room], ["Data ou mês previsto", b.when]]);
      body = P(`Olá ${first(b.name)},`) + P("Recebemos o seu pedido, entramos em contacto em até 2 dias úteis para marcar a reunião.")
        + (det ? P(det) : "")
        + (b.agenda ? P(`Se preferir, pode já escolher o dia e a hora na nossa agenda: <a href="${esc(b.agenda)}" style="color:#00285A;font-weight:bold">marcar reunião</a>.`) : "")
        + P("Até breve,");
    }
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:10pt;line-height:1.5;color:#000000">${body}</div>${me?.mail_signature || "<p style=\"font-family:Arial,sans-serif;font-size:10pt;color:#000\">Alexandre Miguel<br>Are&amp;Be</p>"}`;
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST", headers: { "api-key": key, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ sender: SENDER, replyTo: { email: SENDER.email, name: "Alexandre Miguel" }, to: [{ email: to, name: String(b.name || "").slice(0, 120) || undefined }], subject, htmlContent: html, tags: ["landing-auditorio"] }),
    });
    const t = await r.text();
    if (!r.ok) return json({ error: `Brevo ${r.status}: ${t.slice(0, 300)}` }, 400);
    return json({ ok: true, brevo: t.slice(0, 200) });
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
