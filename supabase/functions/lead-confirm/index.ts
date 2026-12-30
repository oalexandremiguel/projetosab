// Are&Be · Plataforma interna — email automático de confirmação aos pedidos da landing do Auditório Bombeiros Pinhal Novo
// Chamado apenas pelo servidor (zm_call, a partir de submit_venue_lead / venue_request), com a chave interna de app_secrets ('mail_draft_key').
// Envia pelo Brevo (segredo BREVO_API_KEY) com remetente e resposta para o Alexandre Miguel, e junta a assinatura dele (profiles.mail_signature).
// POST { key, deal?: 'aluguer' (pedido de data para um evento, ou data de aluguer: textos sem artista nem bilheteira), kind: 'reuniao' | 'data' | 'decisao' | 'avaliacao' | 'opiniao', to, name, company?, event_type?, room?, when?, artist?, title?, date?, agenda?, decision?, link? }
// decisao: o espaço aprovou/recusou o pedido de data (para o artista) · avaliacao: lembrete ao espaço no dia seguinte ao espetáculo · opiniao: pedido de opinião a quem organizou (só o formulário; o Google aparece no fim)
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
    const rent = b.deal === "aluguer";
    if (rent && b.kind === "decisao") {
      const ok = b.decision === "aprovado", quando = b.date ? longDate(String(b.date)) : "";
      subject = ok ? "A sala está confirmada · Auditório Bombeiros Pinhal Novo" : "O vosso pedido de sala · Auditório Bombeiros Pinhal Novo";
      body = P(`Olá ${first(b.name)},`) + (ok
        ? P(`Boas notícias: o vosso pedido de sala${b.room ? ` (${esc(b.room)})` : ""}${quando ? ` para <b>${esc(quando)}</b>` : ""} foi aprovado pelo Auditório Bombeiros Pinhal Novo.`) + P("Vamos entrar em contacto nos próximos dias para tratar dos detalhes do vosso evento.")
        : P(`Obrigado pelo vosso pedido de sala${quando ? ` para ${esc(quando)}` : ""}. Desta vez não nos é possível receber o evento nesta data.`) + P("Se tiverem outra data em mente, respondam a este email e vemos as alternativas convosco."))
        + P("Até breve,");
    } else if (rent && b.kind === "data") {
      subject = "Recebemos o vosso pedido de data para um evento · Auditório Bombeiros Pinhal Novo";
      const det = rows([["Empresa ou entidade", b.company], ["Tipo de evento", b.event_type], ["Sala", b.room], ["Data pretendida", b.date ? longDate(String(b.date)) : ""]]);
      body = P(`Olá ${first(b.name)},`) + P("Recebemos o vosso pedido de data no Auditório Bombeiros Pinhal Novo. Vamos analisá-lo e entramos em contacto em até 2 dias úteis com a disponibilidade e as condições.")
        + (det ? P(det) : "") + P("Obrigado pelo interesse e até breve,");
    } else if (b.kind === "decisao") {
      const ok = b.decision === "aprovado", quando = b.date ? longDate(String(b.date)) : "";
      const nome = esc([b.artist, b.title].filter(Boolean).join(" · ") || "o vosso espetáculo");
      subject = ok ? "O vosso espetáculo foi aprovado · Auditório Bombeiros Pinhal Novo" : "O vosso pedido de data · Auditório Bombeiros Pinhal Novo";
      body = P(`Olá ${first(b.name)},`) + (ok
        ? P(`Boas notícias: <b>${nome}</b>${quando ? ` a <b>${esc(quando)}</b>` : ""}${b.room ? ` no ${esc(b.room)}` : ""} foi aprovado pelo Auditório Bombeiros Pinhal Novo.`) + P("Vamos entrar em contacto nos próximos dias para tratar da marcação, da bilheteira e da divulgação.")
        : P(`Obrigado pelo vosso pedido para <b>${nome}</b>${quando ? ` a ${esc(quando)}` : ""}. Desta vez não nos é possível receber o espetáculo nesta data.`) + P("Se tiverem outra data em mente, respondam a este email e vemos as alternativas convosco."))
        + P("Até breve,");
    } else if (b.kind === "avaliacao") {
      const quando = b.date ? longDate(String(b.date)) : "";
      subject = `Como correu? · ${String(b.title || "Espetáculo").slice(0, 80)}`;
      body = P(`Olá ${first(b.name)},`) + P(`Obrigado por receberem <b>${esc(b.title || "o espetáculo")}</b>${quando ? ` (${esc(quando)})` : ""}. Gostávamos muito de saber como correu do vosso lado: horários, estado da sala, público, comunicação e a nossa equipa.`)
        + (b.link ? P(`São 2 minutos: <a href="${esc(b.link)}" style="color:#00285A;font-weight:bold">deixar a avaliação</a>.`) + P("O link é o mesmo para toda a equipa: cada pessoa pode responder.") : "") + P("Obrigado,");
    } else if (b.kind === "opiniao") {
      const quando = b.date ? longDate(String(b.date)) : "";
      subject = `Como correu? · ${String(b.title || "O vosso espetáculo").slice(0, 80)}`;
      body = P(`Olá ${first(b.name)},`) + P(`Obrigado por terem escolhido o Auditório Bombeiros Pinhal Novo para <b>${esc(b.title || "o vosso espetáculo")}</b>${quando ? ` (${esc(quando)})` : ""}. Gostávamos muito de saber como correu do vosso lado.`)
        + (b.link ? P(`São 2 minutos: <a href="${esc(b.link)}" style="color:#00285A;font-weight:bold">dar a vossa opinião</a>.`) + P("O link é o mesmo para toda a equipa: cada pessoa pode responder.") : "") + P("Obrigado e até à próxima,");
    } else if (b.kind === "data") {
      subject = "Recebemos o vosso pedido de data · Auditório Bombeiros Pinhal Novo";
      const det = rows([["Artista / banda", b.artist], ["Espetáculo", b.title], ["Sala", b.room], ["Data pretendida", b.date ? longDate(String(b.date)) : ""]]);
      body = P(`Olá ${first(b.name)},`) + P("Recebemos o vosso pedido de data no Auditório Bombeiros Pinhal Novo. Vamos analisá-lo e entramos em contacto em até 2 dias úteis com a disponibilidade e as condições.")
        + (det ? P(det) : "") + P("Obrigado pelo interesse e até breve,");
    } else {
      subject = "Recebemos o vosso pedido · Auditório Bombeiros Pinhal Novo";
      const det = rows([["Empresa", b.company], ["Tipo de evento", b.event_type], ["Sala de interesse", b.room], ["Data ou mês previsto", b.when]]);
      body = P(`Olá ${first(b.name)},`) + P("Recebemos o vosso pedido, entramos em contacto em até 2 dias úteis para marcar a reunião.")
        + (det ? P(det) : "")
        + (b.agenda ? P(`Se preferirem, podem já escolher o dia e a hora na nossa agenda: <a href="${esc(b.agenda)}" style="color:#00285A;font-weight:bold">marcar reunião</a>.`) : "")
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
