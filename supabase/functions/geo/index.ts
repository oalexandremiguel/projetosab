// Are&Be · Plataforma interna — localização das salas (ICP 4) e das datas da tour, para "salas próximas"
// Usa o Photon (pesquisa sobre dados do OpenStreetMap; o Nominatim recusa pedidos vindos do Supabase). Cada sítio só é procurado uma vez (fica guardado).
// POST com cabeçalho x-tenders-secret (agendamento diário) ou com sessão de membro { action: "fill" }
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-tenders-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const UA = "AreAndBe-Plataforma/1.0 (https://projetosab.areandbe.pt; hello@areandbe.pt)";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Portugal continental, Madeira e Açores
const inPT = (lat: number, lon: number) => lat > 29.5 && lat < 42.3 && lon > -31.6 && lon < -6.0;

let last = 0;
let lastErr = "";
async function photon(q: string, placeOnly = false) {
  const tags = placeOnly ? "&osm_tag=place:city&osm_tag=place:town&osm_tag=place:village" : "";
  const u = `https://photon.komoot.io/api/?limit=5&lang=default&bbox=-31.6,29.5,-6.0,42.3${tags}&q=${encodeURIComponent(q)}`;
  const r = await fetch(u, { headers: { "User-Agent": UA } });
  if (!r.ok) { lastErr = `photon ${r.status}`; return null; }
  const j = await r.json().catch(() => null);
  const f = (j?.features || []).find((x: any) => x?.properties?.countrycode === "PT");
  if (!f) return null;
  const [lon, lat] = f.geometry.coordinates, p = f.properties;
  return { lat: Number(lat), lon: Number(lon), label: [p.name, p.city || p.county, p.state].filter(Boolean).join(", ") };
}
async function search(q: string, placeOnly = false) {
  let g: any = null;
  const wait = 400 - (Date.now() - last); if (wait > 0) await sleep(wait);
  last = Date.now();
  try { g = await photon(q.replace(/, Portugal$/, ""), placeOnly); } catch (e) { lastErr = "photon " + String(e).slice(0, 80); }
  return g && inPT(g.lat, g.lon) ? { ...g, label: g.label.slice(0, 200) } : null;
}
// "cm-ovar.pt" / "mun-guarda.pt" / "cm-santacombadao.pt" → nome do concelho para pesquisar
const townOf = (domains: string[]) => {
  for (const d of domains) { const m = /^(?:cm|mun|municipio)-([a-z]+)\./.exec(d); if (m) return m[1]; }
  return null;
};

async function fill(limit = 60) {
  const log: string[] = [];
  let n = 0, ok = 0;
  // datas da tour (cidade)
  const { data: shows } = await admin.from("tour_shows").select("id,city,venue").is("lat", null).gte("show_date", new Date(Date.now() - 864e5).toISOString().slice(0, 10)).limit(20);
  for (const s of shows || []) {
    if (!s.city) continue;
    // só a cidade, e só lugares (cidade/vila/aldeia): pesquisar o nome da sala dava sítios errados
    const g = await search(s.city, true);
    n++; if (g) { ok++; await admin.from("tour_shows").update({ lat: g.lat, lon: g.lon }).eq("id", s.id); } else log.push(`tour: ${s.city} não encontrado`);
  }
  // salas (ICP 4) ainda por localizar
  const { data: cl } = await admin.from("clients").select("id,name").eq("icp", "icp4").is("geo_at", null).limit(limit);
  for (const c of cl || []) {
    const { data: cts } = await admin.from("client_contacts").select("email").eq("client_id", c.id);
    const doms = (cts || []).map((x: any) => String(x.email || "").toLowerCase().split("@")[1]).filter(Boolean);
    const name = String(c.name).replace(/\s+/g, " ").trim();
    // nomes curtos ou genéricos ("Cae", "Estudio") dão resultados errados: aí só procuramos pelo concelho do email
    const generic = !/\s/.test(name) && name.length < 9;
    let g = generic ? null : await search(`${name}, Portugal`);
    const town = townOf(doms);
    if (!g && town) g = await search(town, true);
    n++;
    await admin.from("clients").update(g ? { lat: g.lat, lon: g.lon, geo_label: g.label, geo_at: new Date().toISOString() } : { geo_at: new Date().toISOString(), geo_label: null }).eq("id", c.id);
    if (g) ok++; else log.push(`sala: ${name} não encontrada`);
  }
  return { searched: n, found: ok, log, lastErr };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: any = {}; try { body = await req.json(); } catch { /* vazio */ }
  const secret = req.headers.get("x-tenders-secret");
  if (secret) {
    const { data: s } = await admin.from("tender_sync").select("hook_secret").eq("id", 1).single();
    if (!s || secret !== String(s.hook_secret)) return json({ error: "no" }, 403);
    if (body.probe) return json({ g: await search(String(body.probe)), lastErr });
    return json(await fill(Number(body.limit) || 60));
  }
  const { data: u } = await admin.auth.getUser((req.headers.get("authorization") || "").replace("Bearer ", ""));
  if (!u?.user) return json({ error: "Sessão inválida." }, 401);
  const { data: prof } = await admin.from("profiles").select("status").eq("id", u.user.id).maybeSingle();
  if (prof?.status !== "ativo") return json({ error: "Sem acesso." }, 403);
  if (body.action === "fill") return json(await fill(Number(body.limit) || 40));
  return json({ error: "Ação desconhecida." }, 400);
});
