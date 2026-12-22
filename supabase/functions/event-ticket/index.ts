// Are&Be · Plataforma interna — email do bilhete das inscrições em eventos (v82, signup_events / signup_tickets)
// Chamado apenas pelo servidor (zm_call, a partir de signup_send), com a chave interna de app_secrets ('mail_draft_key').
// POST { key, ticket_id, kind: 'bilhete' | 'espera' | 'promovido' | 'nps', test_to? }
// kind 'nps_lembrete' (v104): lembrete único, assinado pelo Tiago David, só a quem ainda não respondeu; regista nps_remind_sent_at.
// kind 'nps' (v103): inquérito de opinião depois do evento, com texto por segmento (ausente / presente / quiz); regista nps_sent_at / nps_error.
// test_to: envia só uma pré-visualização para esse endereço, sem marcar nada no bilhete.
// Gera o QR do bilhete (PNG, com o logo Vigor ao centro, igual ao da página do bilhete), guarda-o no bucket público "catalog" (bilhetes/<token>.png) e envia o email pelo Brevo.
// Remetente hello@areandbe.pt; se o Brevo o recusar, usa alexandre.miguel@areandbe.pt. Regista email_sent_at / email_error no bilhete.
import { createClient } from "npm:@supabase/supabase-js@2";
import QRCode from "npm:qrcode@1.5.4";
import { PNG } from "npm:pngjs@7.0.0";
import { Buffer } from "node:buffer";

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

// QR com o logo Vigor ao centro (correção H; a zona do logo fica sem módulos, como em site/js/cookie.js)
let LOGO: PNG | null = null;
async function logo() { if (!LOGO) { const r = await fetch(`${SITE}/img/cookie/vigor.png`); LOGO = PNG.sync.read(Buffer.from(await r.arrayBuffer())); } return LOGO; }
async function qrPng(text: string): Promise<Uint8Array> {
  const q = QRCode.create(text, { errorCorrectionLevel: "H" }), n = q.modules.size, M = 3, C = 20, px = (n + M * 2) * C;
  const out = new PNG({ width: px, height: px }), d = out.data;
  const set = (x: number, y: number, c: number[], a = 1) => { if (x < 0 || y < 0 || x >= px || y >= px) return; const i = (y * px + x) * 4; for (let k = 0; k < 3; k++) d[i + k] = Math.round(d[i + k] * (1 - a) + c[k] * a); d[i + 3] = 255; };
  const BG = [255, 248, 239], GR = [30, 90, 60], RD = [224, 62, 45], WH = [255, 255, 255];
  const rect = (x0: number, y0: number, w: number, h: number, c: number[], r = 0) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    const dx = Math.max(x0 + r - x - .5, 0, x + .5 - (x0 + w - r)), dy = Math.max(y0 + r - y - .5, 0, y + .5 - (y0 + h - r));
    const dist = r ? Math.hypot(dx, dy) : 0; const a = r ? Math.max(0, Math.min(1, r - dist + .5)) : 1; if (a > 0) set(x, y, c, a); } };
  rect(0, 0, px, px, BG);
  const mid = n / 2, hw = n * 0.21, hh = n * 0.085;
  const fin = (r: number, k: number) => (r < 7 && k < 7) || (r < 7 && k >= n - 7) || (r >= n - 7 && k < 7);
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) {
    if (!q.modules.get(r, k) || fin(r, k)) continue;
    if (Math.abs(r + .5 - mid) < hh && Math.abs(k + .5 - mid) < hw) continue;
    rect((k + M) * C + 1, (r + M) * C + 1, C - 1, C - 1, GR, 6);
  }
  for (const [r, k] of [[0, 0], [0, n - 7], [n - 7, 0]]) { const x = (k + M) * C, y = (r + M) * C;
    rect(x, y, 7 * C, 7 * C, GR, 32); rect(x + C, y + C, 5 * C, 5 * C, BG, 22); rect(x + 2 * C, y + 2 * C, 3 * C, 3 * C, RD, 10); }
  const bw = Math.round(hw * 2 * C), bh = Math.round(hh * 2 * C), bx = Math.round(px / 2 - bw / 2), by = Math.round(px / 2 - bh / 2);
  rect(bx - 4, by - 4, bw + 8, bh + 8, WH, Math.round(bh * .3));
  const L = await logo(), lw = Math.round(bw * .84), lh = Math.round(lw * L.height / L.width), lx = Math.round(px / 2 - lw / 2), ly = Math.round(px / 2 - lh / 2);
  for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) { // reamostragem bilinear do logo
    const sx = (x + .5) * L.width / lw - .5, sy = (y + .5) * L.height / lh - .5, x0 = Math.max(0, Math.floor(sx)), y0 = Math.max(0, Math.floor(sy)), x1 = Math.min(L.width - 1, x0 + 1), y1 = Math.min(L.height - 1, y0 + 1), fx = sx - x0, fy = sy - y0;
    const px4 = (xx: number, yy: number) => (yy * L.width + xx) * 4; const c = [0, 0, 0, 0];
    for (const [xx, yy, w] of [[x0, y0, (1 - fx) * (1 - fy)], [x1, y0, fx * (1 - fy)], [x0, y1, (1 - fx) * fy], [x1, y1, fx * fy]] as number[][]) { const i = px4(xx, yy), a = L.data[i + 3] / 255 * w; for (let k = 0; k < 3; k++) c[k] += L.data[i + k] * a; c[3] += a; }
    if (c[3] > 0) set(lx + x, ly + y, [c[0] / c[3], c[1] / c[3], c[2] / c[3]], Math.min(1, c[3]));
  }
  return new Uint8Array(PNG.sync.write(out));
}

Deno.serve(async (req) => {
  let b: any = {}; try { b = await req.json(); } catch { /* vazio */ }
  const { data: k } = await admin.from("app_secrets").select("value").eq("name", "mail_draft_key").maybeSingle();
  if (!k?.value || b.key !== k.value) return json({ error: "no" }, 403);
  // pré-visualização do QR (só com a chave interna): { preview: "texto" } → PNG em base64, sem enviar nada
  if (b.preview) { const png = await qrPng(String(b.preview).slice(0, 200)); let bin = ""; for (const x of png) bin += String.fromCharCode(x); return json({ ok: true, png: btoa(bin) }); }
  const { data: t } = await admin.from("signup_tickets").select("*, ev:signup_events(*)").eq("id", b.ticket_id).maybeSingle();
  if (!t) return json({ error: "bilhete não encontrado" }, 404);
  const isRem = b.kind === "nps_lembrete", isNps = b.kind === "nps" || isRem, test = typeof b.test_to === "string" && /^[^@\s]+@[^@\s]+$/.test(b.test_to) ? b.test_to : "";
  const fail = async (m: string, s = 400) => { if (!test) await admin.from("signup_tickets").update(isNps ? { nps_error: m.slice(0, 300) } : { email_error: m.slice(0, 300) }).eq("id", t.id); return json({ error: m }, s); };
  const key = Deno.env.get("BREVO_API_KEY");
  if (!key) return fail("Falta a chave do Brevo.", 500);
  if (isNps) {
    try {
      const e = t.ev, seg = (test && ["ausente", "presente", "quiz"].includes(b.segment) ? b.segment : "") || t.nps_segment || "presente", url = test ? `${SITE}/opiniao.html?demo=${seg}` : `${SITE}/opiniao.html?t=${t.token}`;
      const P = (x: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#16241C">${x}</p>`;
      const close = e.nps_close_at ? new Date(e.nps_close_at).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "numeric", month: "long" }) : "";
      const offer = e.nps_offer ? `<div style="margin:0 0 16px;padding:12px 14px;border-radius:12px;background:#FFF1CC;color:#16241C;font-size:15px;line-height:1.5"><b>Quem responder${close ? ` até ${close}` : ""}:</b> ${esc(e.nps_offer)}</div>` : "";
      const subject = isRem ? (seg === "ausente" ? `Tiago David: o que te faria vir ao próximo episódio?` : `Tiago David: 30 segundos para o próximo episódio?`)
        : seg === "ausente" ? `Tivemos pena de não te ver · ${e.title}` : `Como correu a tua tarde? · ${e.title}`;
      const intro = isRem
        ? P(`Olá ${first(t.name)},`) + P(seg === "ausente"
          ? `Sou o Tiago David. Tivemos pena de não te ver na <b>${esc(e.title)}</b>. Diz-me em 30 segundos o que te faria vir ao próximo episódio: basta tocar num número aqui em baixo.`
          : `Sou o Tiago David. Obrigado por teres estado connosco na <b>${esc(e.title)}</b>! Estamos a preparar o próximo episódio e queria mesmo saber o que achaste. São 30 segundos: basta tocar num número aqui em baixo.`) + offer
        : seg === "ausente"
        ? P(`Olá ${first(t.name)},`) + P(`Hoje estreámos a <b>${esc(e.title)}</b> na Latteria Vigor e tivemos pena de não te ver por lá. Ajudas-nos com um minuto? Queremos perceber o que te impediu de vir e o que te faria vir ao próximo episódio.`)
        : P(`Olá ${first(t.name)},`) + P(`Obrigado por teres vindo à <b>${esc(e.title)}</b>!${seg === "quiz" ? " E parabéns por teres jogado o Quiz de Natal até ao fim." : ""} Estamos a preparar os próximos episódios e a tua opinião conta: são só 4 ou 5 perguntas, menos de um minuto.`);
      const cell = (n: number) => { const bg = n <= 6 ? "#FBE3DF" : n <= 8 ? "#FFF1CC" : "#DDF1E3";
        return `<td style="padding:2px"><a href="${esc(url)}&amp;n=${n}" style="display:block;width:38px;line-height:38px;text-align:center;border-radius:10px;background:${bg};color:#1E5A3C;font-weight:bold;font-size:16px;text-decoration:none;font-family:Arial,Helvetica,sans-serif">${n}</a></td>`; };
      const scale = `<p style="margin:6px 0 8px;font-size:15px;font-weight:bold;color:#1E5A3C">De 0 a 10, quanto recomendarias os eventos da Latteria Vigor a um amigo?</p>
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 4px"><tr>${[0, 1, 2, 3, 4, 5].map(cell).join("")}</tr></table>
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 6px"><tr>${[6, 7, 8, 9, 10].map(cell).join("")}</tr></table>
        <p style="margin:0 0 18px;font-size:12px;color:#5B6B62">0 = nada provável · 10 = muito provável. Toca num número para continuar.</p>`;
      const btn = `<a href="${esc(url)}" style="display:inline-block;background:#E03E2D;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:999px;font-family:Arial,Helvetica,sans-serif;font-size:15px">Responder ao inquérito</a>`;
      const html = `<div style="background:#FFF8EF;padding:24px 12px;font-family:Arial,Helvetica,sans-serif"><div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:20px;overflow:hidden">
        <div style="background:#65B587;padding:20px 24px;text-align:center"><img src="${SITE}/img/cookie/logo-vigor.png" alt="Latteria Vigor" height="44" style="height:44px;vertical-align:middle"><span style="color:#fff;font-size:22px;margin:0 14px;vertical-align:middle">×</span><img src="${SITE}/img/cookie/logo-funky.png" alt="Funky Chunky" height="48" style="height:48px;vertical-align:middle"></div>
        <div style="padding:24px">${intro}${isRem ? "" : offer}${scale}${btn}<div style="height:18px"></div>${isRem ? P(`Obrigado e bom Natal!<br><b>Tiago David</b>${close ? `<br><span style="color:#5B6B62;font-size:13px">O inquérito fecha a ${close}.</span>` : ""}`) : P('Obrigado! Equipa Latteria Vigor × Funky Chunky')}</div>
        <div style="background:#1E5A3C;color:#DDEBE1;font-size:12px;padding:14px 24px">Recebes este email porque te inscreveste na ${esc(e.title)}. ${isRem ? "Este é o único lembrete sobre o inquérito deste" : "É um envio único sobre este"} evento. Dúvidas: hello@areandbe.pt</div></div></div>`;
      const send = (sender: { email: string; name: string }) => fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST", headers: { "api-key": key, accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ sender, replyTo: { email: "hello@areandbe.pt", name: "Are&Be" }, to: [{ email: test || t.email, name: String(t.name).slice(0, 120) }], subject: (test ? "[Teste] " : "") + subject, htmlContent: html, tags: [isRem ? "nps-lembrete" : "nps-evento", e.slug] }),
      });
      const from = isRem ? "Tiago David · Vigor Ep.1" : "Vigor Ep.1 · Latteria Vigor";
      let r = await send({ email: "hello@areandbe.pt", name: from });
      let txt = await r.text();
      if (!r.ok && /sender/i.test(txt)) { r = await send({ email: "alexandre.miguel@areandbe.pt", name: from }); txt = await r.text(); }
      if (!r.ok) return fail(`Brevo ${r.status}: ${txt.slice(0, 250)}`);
      if (!test) await admin.from("signup_tickets").update(isRem ? { nps_remind_sent_at: new Date().toISOString(), nps_error: null } : { nps_sent_at: new Date().toISOString(), nps_error: null }).eq("id", t.id);
      return json({ ok: true, test: !!test });
    } catch (err) { return fail(String((err as Error).message || err), 500); }
  }
  try {
    const e = t.ev, kind = t.status === "espera" ? "espera" : (b.kind === "promovido" ? "promovido" : "bilhete");
    const ticketUrl = `${SITE}/bilhete.html?t=${t.token}`, quizUrl = `${SITE}/quiz.html?t=${t.token}`;
    let qrUrl = "";
    if (kind !== "espera") {
      const png = await qrPng(t.code);
      const path = `bilhetes/${t.token}.png`;
      const up = await admin.storage.from("catalog").upload(path, png, { contentType: "image/png", upsert: true });
      if (up.error) throw new Error("QR: " + up.error.message);
      // ?v= muda a cada envio: os clientes de email (Gmail, Outlook) guardam as imagens pelo endereço e mostrariam o QR antigo
      qrUrl = admin.storage.from("catalog").getPublicUrl(path).data.publicUrl + `?v=${Date.now()}`;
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
      <div style="background:#1E5A3C;color:#DDEBE1;font-size:12px;padding:14px 24px">Vigor Ep.1 | A Latte for Christmas · uma produção Are&amp;Be para a Latteria Vigor × Funky Chunky</div></div></div>`;
    const send = (sender: { email: string; name: string }) => fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST", headers: { "api-key": key, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ sender, replyTo: { email: "hello@areandbe.pt", name: "Are&Be" }, to: [{ email: t.email, name: String(t.name).slice(0, 120) }], subject, htmlContent: html, tags: ["inscricao-evento", e.slug] }),
    });
    let r = await send({ email: "hello@areandbe.pt", name: "Vigor Ep.1 · Latteria Vigor" });
    let txt = await r.text();
    if (!r.ok && /sender/i.test(txt)) { r = await send({ email: "alexandre.miguel@areandbe.pt", name: "Vigor Ep.1 · Latteria Vigor" }); txt = await r.text(); }
    if (!r.ok) return fail(`Brevo ${r.status}: ${txt.slice(0, 250)}`);
    await admin.from("signup_tickets").update({ email_sent_at: new Date().toISOString(), email_error: null }).eq("id", t.id);
    return json({ ok: true });
  } catch (err) { return fail(String((err as Error).message || err), 500); }
});
