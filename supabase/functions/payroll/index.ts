// Are&Be · Plataforma interna — Colaboradores: lê o texto dos recibos de vencimento (PDF) guardados no bucket 'contabilidade'.
// Só administradores (sessão) ou chamadas internas (chave em app_secrets).
//   POST { action: 'read', path }  → linhas de cada página (texto@x), para diagnóstico.
//   POST { action: 'parse', path } → um recibo por página: mês, colaborador e valores (formato CentralGest e genérico).
import { createClient } from "npm:@supabase/supabase-js@2";
import { getDocumentProxy } from "npm:unpdf@0.12.1";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

async function isAllowed(req: Request, body: any) {
  if (body?.key) {
    const { data } = await admin.from("app_secrets").select("value").eq("name", "moloni_internal_key").maybeSingle();
    return !!data?.value && data.value === body.key;
  }
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return false;
  const { data: u } = await admin.auth.getUser(jwt);
  if (!u?.user) return false;
  const { data: p } = await admin.from("profiles").select("role,status").eq("id", u.user.id).maybeSingle();
  return p?.role === "admin" && p?.status === "ativo";
}


type It = { x: number; s: string };
async function pageItems(path: string) {
  if (!/^colaboradores\//.test(path)) throw new Error("Só recibos de colaboradores.");
  const dl = await admin.storage.from("contabilidade").download(path);
  if (dl.error || !dl.data) throw new Error("Não consegui abrir o ficheiro.");
  const pdf = await getDocumentProxy(new Uint8Array(await dl.data.arrayBuffer()));
  const out: It[][][] = [];
  for (let p = 1; p <= Math.min(pdf.numPages, 12); p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    const rows: { y: number; items: It[] }[] = [];
    for (const it of tc.items as any[]) {
      if (!it.str?.trim()) continue;
      const y = Math.round(it.transform[5]), x = Math.round(it.transform[4]);
      let r = rows.find((r) => Math.abs(r.y - y) <= 2); if (!r) { r = { y, items: [] }; rows.push(r); }
      r.items.push({ x, s: it.str.trim() });
    }
    out.push(rows.sort((a, b) => b.y - a.y).map((r) => r.items.sort((a, b) => a.x - b.x)));
  }
  return out;
}
const norm = (s: string) => String(s || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
const AMT = /^-?\d{1,3}(?:\.\d{3})*,\d{2}$|^-?\d+,\d{2}$/;
const amt = (s: string) => AMT.test(s) ? parseFloat(s.replace(/\./g, "").replace(",", ".")) : null;
const SS_EMPLOYER = 23.75;
function parsePage(lines0: It[][], people: string[]) {
  // recibo em duplicado lado a lado (original | duplicado): fica só a metade esquerda
  // (o 2.º "Nome:" da mesma linha marca onde começa o duplicado)
  const twoNames = lines0.find((l) => l.filter((i) => /^nome:?$/i.test(i.s)).length >= 2);
  const cut = twoNames ? twoNames.filter((i) => /^nome:?$/i.test(i.s))[1].x - 5 : Infinity;
  const lines = lines0.map((l) => l.filter((i) => i.x < cut)).filter((l) => l.length);
  const r: any = { gross: 0, extra: 0, meal: 0, childcare: 0, ss_employee: 0, irs: 0, net: 0, ss_employer: 0, ss_base: 0, person: "", month: "", other: [] as string[] };
  // cabeçalho da tabela de abonos/descontos: posições das colunas
  const hdr = lines.find((l) => l.some((i) => /^abono$/i.test(i.s)) && l.some((i) => /^desconto$/i.test(i.s)));
  const xAb = hdr?.find((i) => /^abono$/i.test(i.s))?.x ?? null, xDe = hdr?.find((i) => /^desconto$/i.test(i.s))?.x ?? null;
  const col = (x: number) => xAb == null || xDe == null ? null : Math.abs(x - xAb) <= Math.abs(x - xDe) ? "ab" : (x < xDe + 45 ? "de" : "inc");
  // valor por baixo de um título (ex.: "Irs Retido" / "Total Liquido"): a célula mais próxima em x na linha seguinte
  const under = (re: RegExp) => { const i = lines.findIndex((l) => l.some((c) => re.test(norm(c.s)))); if (i < 0 || !lines[i + 1]) return null;
    const h = lines[i].find((c) => re.test(norm(c.s)))!; const v = lines[i + 1].filter((c) => amt(c.s) != null).sort((a, b) => Math.abs(a.x - h.x) - Math.abs(b.x - h.x))[0]; return v ? amt(v.s) : null; };
  for (const l of lines) {
    const t = norm(l.map((i) => i.s).join(" "));
    if (/^nome:?$/.test(norm(l[0].s)) && l[1]) r.person = l[1].s.replace(/^\d+\s*-\s*/, "").trim();
    const per = l.findIndex((i) => /^periodo:?$/.test(norm(i.s)));
    if (per >= 0) { const d = l.slice(per + 1).map((i) => i.s).join(" ").match(/(\d{2})-(\d{2})-(20\d{2})/); if (d) r.month = `${d[3]}-${d[2]}`; }
    if (!hdr || l === hdr) continue;
    const nums = l.filter((i) => amt(i.s) != null);
    if (!nums.length || amt(l[0].s) != null) continue;
    const ab = nums.filter((i) => col(i.x) === "ab").map((i) => amt(i.s)!).pop() ?? 0;
    const de = nums.filter((i) => col(i.x) === "de").map((i) => amt(i.s)!)[0] ?? 0;
    const inc = nums.filter((i) => col(i.x) === "inc").map((i) => amt(i.s)!).pop() ?? 0;
    if (/^total/.test(t)) continue;
    if (/seguranca social|\btsu\b/.test(t)) { r.ss_employee += de; r.ss_base += inc; continue; }
    if (/\birs\b/.test(t) && de) { r.irs += de; continue; }
    if (!ab) continue;
    if (/vencimento|ordenado|remuneracao base|salario/.test(t)) r.gross += ab;
    else if (/refeicao|alimentacao/.test(t)) r.meal += ab;
    else if (/natal|ferias/.test(t)) r.extra += ab;
    else if (/infancia|creche/.test(t)) r.childcare += ab;
    else { r.gross += ab; r.other.push(l[0].s); }
  }
  r.irs = r.irs || under(/^irs retido$/) || 0;
  r.net = under(/^total a pagar$/) ?? under(/^total liquido$/) ?? 0;
  const base = r.ss_base || (r.gross + r.extra);
  r.ss_employer = Math.round(base * SS_EMPLOYER) / 100;
  // nome do recibo → nome usado na plataforma (perfil), pelo primeiro nome e mais uma palavra
  const pn = norm(r.person).split(/\s+/);
  r.person = people.find((p) => { const w = norm(p).split(/\s+/); return w[0] === pn[0] && w.slice(1).every((x) => pn.includes(x)); }) || r.person;
  r.ok = !!(r.month && r.person && (r.gross || r.extra));
  return r;
}
async function parse(path: string) {
  const { data: prof } = await admin.from("profiles").select("full_name").eq("status", "ativo");
  const people = (prof || []).map((p: any) => p.full_name).filter(Boolean);
  return (await pageItems(path)).map((pg) => parsePage(pg, people)).filter((r) => r.person || r.gross);
}

async function pages(path: string) {
  if (!/^colaboradores\//.test(path)) throw new Error("Só recibos de colaboradores.");
  const dl = await admin.storage.from("contabilidade").download(path);
  if (dl.error || !dl.data) throw new Error("Não consegui abrir o ficheiro.");
  const pdf = await getDocumentProxy(new Uint8Array(await dl.data.arrayBuffer()));
  const out: string[][] = [];
  for (let p = 1; p <= Math.min(pdf.numPages, 12); p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    const rows: { y: number; items: { x: number; s: string }[] }[] = [];
    for (const it of tc.items as any[]) {
      if (!it.str?.trim()) continue;
      const y = Math.round(it.transform[5]), x = Math.round(it.transform[4]);
      let r = rows.find((r) => Math.abs(r.y - y) <= 2); if (!r) { r = { y, items: [] }; rows.push(r); }
      r.items.push({ x, s: it.str });
    }
    out.push(rows.sort((a, b) => b.y - a.y).map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => `${i.s}@${i.x}`).join(" | ")));
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: any = {}; try { body = await req.json(); } catch { /* */ }
  if (!(await isAllowed(req, body))) return json({ error: "Sem permissão." }, 403);
  try {
    if (body.action === "parse") return json({ ok: true, slips: await parse(String(body.path || "")) });
    if (body.action === "read") return json({ ok: true, pages: await pages(String(body.path || "")) });
    return json({ error: "Ação desconhecida." }, 400);
  } catch (e) { return json({ error: (e as Error).message }, 500); }
});
