// Are&Be · Envios comerciais — medição de aberturas e cliques
// GET /t/o/<código>.gif            → imagem invisível (1x1); regista a abertura
// GET /t/c/<código>/<link base64url> → regista o clique e reencaminha para o link (só links que estão no texto do envio)
// (formato antigo ?k=&t=&u= continua a funcionar; o novo não tem "?" para o Netlify não o colar ao link de destino)
// Chamado através de projetosab.areandbe.pt/t (Netlify reencaminha para esta função). Sem sessão.
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const GIF = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"), (c) => c.charCodeAt(0));
const HOME = "https://areandbe.pt";
// antivírus e pré-visualizações que abrem links/imagens sozinhos (ex.: Microsoft Safe Links nas câmaras)
const BOT = /(bot\b|bot\/|crawl|spider|preview|scan|safelinks|safe-links|barracuda|mimecast|proofpoint|fortinet|forcepoint|symantec|trendmicro|sophos|cisco|curl|wget|python|go-http|java\/|okhttp|headless|phantom|slurp|facebookexternalhit|linkexpander|validator)/i;
const SOON_MS = 60_000; // abrir menos de 1 minuto depois do envio é quase sempre um filtro automático
// os antivírus das empresas (ex.: Microsoft Defender) abrem todos os links 2 a 4 minutos depois de o email chegar,
// com um navegador "normal": cliques nos primeiros 5 minutos, ou vários links diferentes em segundos, não contam
const SOON_CLICK_MS = 300_000, BURST_MS = 20_000;

const gif = () => new Response(GIF, { headers: { "Content-Type": "image/gif", "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", Pragma: "no-cache" } });
const go = (to: string) => new Response(null, { status: 302, headers: { Location: to, "Cache-Control": "no-store" } });

Deno.serve(async (req) => {
  const url = new URL(req.url);
  let k = url.searchParams.get("k"), t = url.searchParams.get("t") || "", u = url.searchParams.get("u") || "";
  const seg = url.pathname.split("/").filter(Boolean);
  const at = seg.indexOf("outreach-track");
  if (at >= 0 && seg.length > at + 2) {
    k = seg[at + 1]; t = seg[at + 2].replace(/\.gif$/i, "");
    if (k === "c" && seg[at + 3]) { try { u = new TextDecoder().decode(Uint8Array.from(atob(seg[at + 3].replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0))); } catch { u = ""; } }
  }
  const ua = (req.headers.get("user-agent") || "").slice(0, 300);
  let dest = HOME;
  try {
    if (!/^[0-9a-f-]{36}$/i.test(t)) return k === "c" ? go(HOME) : gif();
    const { data: r } = await admin.from("outreach_recipients").select("id,campaign_id,sent_at,followup_sent_at,opened_at,open_count,clicked_at,click_count").eq("track_token", t).maybeSingle();
    if (!r) return k === "c" ? go(HOME) : gif();
    if (k === "c") {
      // só reencaminha para links que estão no texto do envio (ou do follow-up): nada de reencaminhamentos abertos
      const { data: c } = await admin.from("outreach_campaigns").select("body,followup_body").eq("id", r.campaign_id).maybeSingle();
      let ok = false;
      try { const x = new URL(u); ok = /^https?:$/.test(x.protocol) && (`${c?.body || ""}\n${c?.followup_body || ""}`.includes(u) || x.hostname.endsWith("areandbe.pt")); } catch { ok = false; }
      if (ok) dest = u;
    }
    const last = Math.max(r.sent_at ? Date.parse(r.sent_at) : 0, r.followup_sent_at ? Date.parse(r.followup_sent_at) : 0);
    let suspect = BOT.test(ua) || !ua || (last > 0 && Date.now() - last < (k === "c" ? SOON_CLICK_MS : SOON_MS));
    if (!suspect && k === "c") {
      const { data: near } = await admin.from("outreach_events").select("id,url,suspect").eq("recipient_id", r.id).eq("kind", "click").gte("at", new Date(Date.now() - BURST_MS).toISOString());
      const other = (near || []).filter((e: any) => e.url !== dest);
      if (other.length) {
        suspect = true;
        // o clique anterior da mesma rajada também era do antivírus: deixa de contar
        const was = other.filter((e: any) => !e.suspect);
        if (was.length) {
          await admin.from("outreach_events").update({ suspect: true }).in("id", was.map((e: any) => e.id));
          const n = Math.max(0, (r.click_count || 0) - was.length);
          await admin.from("outreach_recipients").update({ click_count: n, clicked_at: n ? r.clicked_at : null }).eq("id", r.id);
        }
      }
    }
    const now = new Date().toISOString();
    await admin.from("outreach_events").insert({ recipient_id: r.id, campaign_id: r.campaign_id, kind: k === "c" ? "click" : "open", url: k === "c" ? dest.slice(0, 1000) : null, user_agent: ua, suspect });
    if (!suspect) {
      const patch: Record<string, unknown> = { opened_at: r.opened_at || now, open_count: (r.open_count || 0) + (k === "c" ? 0 : 1) };
      if (k === "c") { patch.clicked_at = r.clicked_at || now; patch.click_count = (r.click_count || 0) + 1; if (!r.opened_at) patch.open_count = (r.open_count || 0) + 1; }
      await admin.from("outreach_recipients").update(patch).eq("id", r.id);
    }
  } catch (_) { /* nunca falha para quem abre o email */ }
  return k === "c" ? go(dest) : gif();
});
