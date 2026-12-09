// Are&Be · Plataforma interna — email do bilhete das inscrições em eventos (v82, signup_events / signup_tickets)
// Chamado apenas pelo servidor (zm_call, a partir de signup_send), com a chave interna de app_secrets ('mail_draft_key').
// POST { key, ticket_id, kind: 'bilhete' | 'espera' | 'promovido' }
// Gera o QR do bilhete (PNG), guarda-o no bucket público "catalog" (bilhetes/<token>.png) e envia o email pelo Brevo.
// Remetente hello@areandbe.pt; se o Brevo o recusar, usa alexandre.miguel@areandbe.pt. Regista email_sent_at / email_error no bilhete.
import { createClient } from "npm:@supabase/supabase-js@2";
import QRCode from "npm:qrcode@1.5.4";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const SITE = "https://projetosab.areandbe.pt";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const first = (n: string) => esc(String(n || "").trim().split(/\s+/)[0]);
const when = (iso: string) => {
  const d = new Date(iso);
  const day = d.toLocaleDateString("pt-PT", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Lisbon" });
  const h = d.toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Lisbon" }).replace(":", "h");
  return `${day} · ${h}`;
};

Deno.serve(async (req) => {
  let b: any = {}; try { b = await req.json(); } catch { /* vazio */ }
  const { data: k } = await admin.from("app_secrets").select("value").eq("name", "mail_draft_key").maybeSingle();
  if (!k?.value || b.key !== k.value) return json({ error: "no" }, 403);
  const { data: t } = await admin.from("signup_tickets").select("*, ev:signup_events(*)").eq("id", b.ticket_id).maybeSingle();
  if (!t) return json({ error: "bilhete não encontrado" }, 404);
  const fail = async (m: string, s = 400) => { await admin.from("signup_tickets").update({ email_error: m.slice(0, 300) }).eq("id", t.id); return json({ error: m }, s); };
  const key = Deno.env.get("BREVO_API_KEY");
  if (!key) return fail("Falta a chave do Brevo.", 500);
  try {
    const e = t.ev, kind = t.status === "espera" ? "espera" : (b.kind === "promovido" ? "promovido" : "bilhete");
    const ticketUrl = `${SITE}/bilhete.html?t=${t.token}`, quizUrl = `${SITE}/quiz.html?t=${t.token}`;
    let qrUrl = "";
    if (kind !== "espera") {
      const png: Uint8Array = await QRCode.toBuffer(t.code, { type: "png", errorCorrectionLevel: "M", margin: 2, width: 480, color: { dark: "#1E5A3CFF", light: "#FFF8EFFF" } });
      const path = `bilhetes/${t.token}.png`;
      const up = await admin.storage.from("catalog").upload(path, png, { contentType: "image/png", upsert: true });
      if (up.error) throw new Error("QR: " + up.error.message);
      qrUrl = admin.storage.from("catalog").getPublicUrl(path).data.publicUrl;
    }
    const P = (s: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#16241C">${s}</p>`;
    const btn = (href: string, label: string, bg: string) => `<a href="${esc(href)}" style="display:inline-block;background:${bg};color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:999px;font-family:Arial,Helvetica,sans-serif;font-size:15px;margin:4px 6px 4px 0">${label}</a>`;
    let subject = "", intro = "", core = "";
    const info = `<b>${esc(e.title)}</b><br>${esc(when(e.starts_at))}<br>${esc(e.place || "")}${e.address ? `<br>${esc(e.address)}` : ""}`;
    if (kind === "espera") {
      subject = `Estás na lista de espera · ${e.title}`;
      intro = P(`Olá ${first(t.name)},`) + P(`A lotação da <b>${esc(e.title)}</b> está esgotada, mas ficaste na lista de espera. Se se libertar um lugar, enviamos-te o bilhete por email, automaticamente.`);
      core = P(info) + btn(ticketUrl, "Ver o meu lugar na lista", "#1E5A3C");
    } else {
      subject = kind === "promovido" ? `Libertou-se um lugar: o teu bilhete · ${e.title}` : `O teu bilhete · ${e.title}`;
      intro = P(`Olá ${first(t.name)},`) + P(kind === "promovido" ? "Boas notícias: libertou-se um lugar e a tua inscrição passou da lista de espera para confirmada." : "A tua inscrição está confirmada. Mostra este QR à porta (no telemóvel ou impresso).");
      core = `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:520px;background:#65B587;border-radius:18px;margin:6px 0 18px"><tr>
        <td style="padding:22px 22px 18px;color:#ffffff;font-family:Arial,Helvetica,sans-serif">
          <div style="font-size:12px;letter-spacing:3px;color:#F4B6C8;font-weight:bold">${esc((e.subtitle || "").toUpperCase())}</div>
          <div style="font-size:24px;font-weight:bold;margin:4px 0 10px">${esc(t.name)}</div>
          <div style="font-size:14px;line-height:1.5">${info}</div>
        </td></tr><tr><td align="center" style="background:#FFF8EF;border-radius:0 0 18px 18px;padding:18px">
          <img src="${esc(qrUrl)}" width="220" height="220" alt="QR do bilhete ${esc(t.code)}" style="display:block;width:220px;height:220px;border:0">
          <div style="font-family:Courier New,monospace;font-weight:bold;color:#1E5A3C;letter-spacing:3px;font-size:16px;margin-top:8px">${esc(t.code)}</div>
        </td></tr></table>`
        + P("No evento há um <b>Quiz de Natal</b>: depois do check-in à porta, o Quiz abre no teu telemóvel.")
        + btn(ticketUrl, "Abrir o bilhete", "#E03E2D") + btn(quizUrl, "Quiz de Natal", "#1E5A3C")
        + `<div style="height:12px"></div>` + P(`Não podes ir? Cancela no <a href="${esc(ticketUrl)}" style="color:#1E5A3C">link do bilhete</a> para libertar o lugar para outra pessoa.`);
    }
    const html = `<div style="background:#FFF8EF;padding:24px 12px;font-family:Arial,Helvetica,sans-serif"><div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:20px;overflow:hidden">
      <div style="background:#65B587;padding:20px 24px;text-align:center"><img src="${SITE}/img/cookie/logo-vigor.png" alt="Latteria Vigor" height="44" style="height:44px;vertical-align:middle"><span style="color:#fff;font-size:22px;margin:0 14px;vertical-align:middle">×</span><img src="${SITE}/img/cookie/logo-funky.png" alt="Funky Chunky" height="48" style="height:48px;vertical-align:middle"></div>
      <div style="padding:24px">${intro}${core}${P('Dúvidas: <a href="mailto:hello@areandbe.pt" style="color:#1E5A3C">hello@areandbe.pt</a>')}</div>
      <div style="background:#1E5A3C;color:#DDEBE1;font-size:12px;padding:14px 24px">Cookie Sessions · uma produção Are&amp;Be para a Latteria Vigor × Funky Chunky</div></div></div>`;
    const send = (sender: { email: string; name: string }) => fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST", headers: { "api-key": key, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ sender, replyTo: { email: "hello@areandbe.pt", name: "Are&Be" }, to: [{ email: t.email, name: String(t.name).slice(0, 120) }], subject, htmlContent: html, tags: ["inscricao-evento", e.slug] }),
    });
    let r = await send({ email: "hello@areandbe.pt", name: "Cookie Sessions · Latteria Vigor" });
    let txt = await r.text();
    if (!r.ok && /sender/i.test(txt)) { r = await send({ email: "alexandre.miguel@areandbe.pt", name: "Cookie Sessions · Latteria Vigor" }); txt = await r.text(); }
    if (!r.ok) return fail(`Brevo ${r.status}: ${txt.slice(0, 250)}`);
    await admin.from("signup_tickets").update({ email_sent_at: new Date().toISOString(), email_error: null }).eq("id", t.id);
    return json({ ok: true });
  } catch (err) { return fail(String((err as Error).message || err), 500); }
});
