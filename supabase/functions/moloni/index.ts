// Are&Be · Plataforma interna — Moloni ON (faturação). Só administradores (sessão) ou o cron (chave interna em app_secrets).
// A chave do Moloni está no secret MOLONI_API_KEY (formato apik:<id>:<segredo>) e nunca sai desta função.
//
// Fase 1 (ligação e leitura, não cria nem emite nada):
//   POST { action: 'check' }   → empresa(s), séries, formas de pagamento, impostos e artigos; grava moloni_config
//                                 (empresa se só houver uma) e moloni_payment_methods.
//   POST { action: 'schema' }  → nomes das queries/mutations da API ligadas a documentos, clientes, artigos, SAF-T e PDF,
//                                 para confirmar como emitir rascunhos, exportar o SAF-T e descarregar PDFs.
//   POST { action: 'products', search? } → artigos do Moloni (para ligar às categorias em moloni_products).
//   POST { action: 'saft_export', month?: 'AAAA-MM' | months?: [...], force? } → gera e guarda o SAF-T do mês na Contabilidade mensal.
//   POST { action: 'invoice_list', month | months } → listagem de faturas (Excel) do mês a partir do SAF-T do Moloni (também corre após o saft_export).
//   POST { action: 'sync', months? } → vendas do Moloni (pelo SAF-T) para o Financeiro, sem duplicar n.º de fatura (cron diário).
//   POST { action: 'fin_from_docs', months, what? } → SAF-T (vendas, BOL num total mensal) e e-Fatura (despesas) do mês → Financeiro, sem duplicar.
//   POST { action: 'saft_meta' } → recalcula o resumo (n.º de documentos, NC, anuladas, totais) dos SAF-T já guardados.
// Fase 2 (a seguir, depois de confirmados os nomes): draft, issue, receipt, credit_note, process_queue, ocr.
import { createClient } from "npm:@supabase/supabase-js@2";
import * as XLSX from "npm:xlsx@0.18.5";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const API = "https://api.molonion.pt/v1";

async function gql(query: string, variables: Record<string, unknown> = {}) {
  const key = Deno.env.get("MOLONI_API_KEY");
  if (!key) throw new Error("Falta o secret MOLONI_API_KEY nas Edge Functions.");
  const r = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, variables }),
  });
  const txt = await r.text();
  let body: any;
  try { body = JSON.parse(txt); } catch { throw new Error(`Moloni respondeu ${r.status}: ${txt.slice(0, 300)}`); }
  if (r.status === 401) throw new Error("Chave do Moloni recusada (401). Confirma o MOLONI_API_KEY.");
  if (body.errors?.length) throw new Error("Moloni: " + body.errors.map((e: any) => e.message).join(" · "));
  return body.data;
}

// Tenta uma query; devolve { ok, data } ou { ok:false, error } sem rebentar o resto do check
async function tryGql(query: string, variables: Record<string, unknown> = {}) {
  try { return { ok: true, data: await gql(query, variables) }; }
  catch (e) { return { ok: false, error: (e as Error).message }; }
}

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

async function check() {
  const out: Record<string, unknown> = {};
  const companies = await tryGql(`query { companies { errors { field msg } data { companyId name vat } } }`);
  out.companies = companies;
  const list: any[] = (companies as any).data?.companies?.data || [];
  const { data: cfg } = await admin.from("moloni_config").select("*").eq("id", 1).maybeSingle();
  let companyId: number | null = cfg?.company_id ?? (list.length === 1 ? list[0].companyId : null);
  if (!companyId) {
    await admin.from("moloni_config").update({ last_check: new Date().toISOString(), last_error: "Escolher a empresa (há várias ou nenhuma)." }).eq("id", 1);
    return { ...out, needs_company: true };
  }
  out.company_id = companyId;
  const v = { c: companyId };
  out.paymentMethods = await tryGql(`query($c:Int!){ paymentMethods(companyId:$c){ errors { field msg } data { paymentMethodId name isDefault } } }`, v);
  out.taxes = await tryGql(`query($c:Int!){ taxes(companyId:$c){ errors { field msg } data { taxId name type value isDefault } } }`, v);
  out.documentTypes = await tryGql(`query { documentTypes(options:{defaultLanguageId:1}){ data { documentTypeId apiCode saftDocCode title } } }`);
  out.documentSets = await tryGql(`query($c:Int!){ documentSets(companyId:$c){ errors { field msg } data { documentSetId name isDefault } } }`, v);
  out.products = await tryGql(`query($c:Int!){ products(companyId:$c){ errors { field msg } data { productId name reference type price } } }`, v);

  const pms: any[] = (out.paymentMethods as any).data?.paymentMethods?.data || [];
  if (pms.length) {
    await admin.from("moloni_payment_methods").upsert(
      pms.map((p) => ({ moloni_payment_method_id: p.paymentMethodId, name: p.name, active: true, synced_at: new Date().toISOString() })),
      { onConflict: "moloni_payment_method_id" },
    );
  }
  const errors = Object.entries(out).filter(([, x]: any) => x && x.ok === false).map(([k, x]: any) => `${k}: ${x.error}`);
  await admin.from("moloni_config").update({
    company_id: companyId,
    connected_at: cfg?.connected_at ?? new Date().toISOString(),
    last_check: new Date().toISOString(),
    last_error: errors.length ? errors.join(" | ").slice(0, 1000) : null,
  }).eq("id", 1);
  return out;
}

async function schema() {
  const d = await gql(`query { __schema { queryType { fields { name args { name } } } mutationType { fields { name args { name } } } } }`);
  const re = /invoice|receipt|credit|document|saft|pdf|customer|product|payment|company|companies|close|email|mail/i;
  const pick = (fs: any[]) => fs.filter((f) => re.test(f.name)).map((f) => `${f.name}(${f.args.map((a: any) => a.name).join(", ")})`);
  return { queries: pick(d.__schema.queryType.fields), mutations: pick(d.__schema.mutationType?.fields || []) };
}

// SAF-T (PT) do mês: o Moloni gera o ficheiro (generateSAFTXML) e deixa uma notificação "SAF-T(PT) XML is ready"
// com o caminho em extraParams.fullPath; pedimos um token (getSAFTXMLToken) e descarregamos logo de mediaapi.moloni.org.
// A notificação não diz o período, por isso confirmamos pelo cabeçalho do XML (StartDate). Reaproveita ficheiros
// gerados nas últimas 48 h. Fica no bucket 'contabilidade' e em accounting_docs (kind 'saft', source 'moloni'). Não repete.
const saftCache = new Map<string, { bin: Uint8Array; start: string | null; end: string | null; product: string | null; company: string | null }>();
async function saftNotes() {
  const d = await gql(`query { notifications(options:{ pagination:{ page:1, qty:30 } }) { errors { field msg } data { notificationId title extraParams createdAt } } }`);
  const n = d?.notifications; const arr: any[] = Array.isArray(n) ? n.flatMap((x: any) => x?.data || []) : (n?.data || []);
  return arr.filter((x) => /SAF-?T/i.test(String(x.title))).map((x) => {
    let fp = ""; try { fp = JSON.parse(x.extraParams || "{}").fullPath || ""; } catch { /* */ }
    return { id: x.notificationId as number, fullPath: fp, at: String(x.createdAt) };
  }).filter((x) => x.fullPath);
}
async function saftFetch(c: number, fullPath: string) {
  if (saftCache.has(fullPath)) return saftCache.get(fullPath)!;
  const t = await gql(`query($c:Int!,$p:String!){ getSAFTXMLToken(companyId:$c, path:$p){ errors { field msg } data { token } } }`, { c, p: fullPath });
  const tk = t?.getSAFTXMLToken?.data; if (!tk?.token) throw new Error("Moloni não deu o token do SAF-T: " + JSON.stringify(t?.getSAFTXMLToken?.errors || []));
  const r = await fetch(`https://mediaapi.moloni.org${fullPath}?jwt=${encodeURIComponent(tk.token)}`);
  if (!r.ok) throw new Error(`Não consegui descarregar o SAF-T (${r.status}).`);
  const bin = new Uint8Array(await r.arrayBuffer());
  const head = new TextDecoder("windows-1252").decode(bin.slice(0, 20000));
  const gx = (k: string) => (head.match(new RegExp(`<(?:\\w+:)?${k}>([^<]*)<`)) || [])[1] || null;
  const out = { bin, start: gx("StartDate"), end: gx("EndDate"), product: gx("ProductID"), company: gx("CompanyName") };
  saftCache.set(fullPath, out); return out;
}
function saftSummary(bin: Uint8Array) {
  const txt = new TextDecoder("windows-1252").decode(bin);
  const inv = txt.split(/<(?:\w+:)?Invoice>/).slice(1);
  const by: Record<string, number> = {}; let nc = 0, anul = 0, net = 0, gross = 0; const nums: string[] = [];
  for (const b of inv) {
    const g = (k: string) => (b.match(new RegExp(`<(?:\\w+:)?${k}>([^<]*)<`)) || [])[1] || "";
    const type = g("InvoiceType"), st = g("InvoiceStatus") || "N", n = Number(g("NetTotal")) || 0, gr = Number(g("GrossTotal")) || 0;
    by[type] = (by[type] || 0) + 1; nums.push(g("InvoiceNo"));
    if (st === "A") { anul++; continue; }
    const sg = type === "NC" ? -1 : 1; net += sg * n; gross += sg * gr; if (type === "NC") nc++;
  }
  return { n_docs: inv.length, by_type: by, nc, anuladas: anul, net: Math.round(net * 100) / 100, gross: Math.round(gross * 100) / 100, numbers: nums.slice(0, 200) };
}
// Listagem de faturas do mês (Excel) a partir do SAF-T do Moloni já guardado: n.º, tipo, data, cliente, NIF, base, IVA,
// retenção, total e estado. As anuladas aparecem marcadas e não somam; as notas de crédito somam a negativo.
const MESES_PT = ["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"];
async function invoiceList(month: string) {
  const { data: src } = await admin.from("accounting_docs").select("path").eq("month", month).eq("kind", "saft").eq("source", "moloni").order("created_at", { ascending: false }).limit(1);
  if (!src?.length) throw new Error(`Não há SAF-T do Moloni de ${month}. Exporta primeiro o SAF-T.`);
  const dl = await admin.storage.from("contabilidade").download(src[0].path);
  if (dl.error || !dl.data) throw new Error("Não consegui abrir o SAF-T guardado.");
  const txt = new TextDecoder("windows-1252").decode(new Uint8Array(await dl.data.arrayBuffer()));
  const g = (b: string, k: string) => (b.match(new RegExp(`<(?:\\w+:)?${k}>([^<]*)<`)) || [])[1] || "";
  const unx = (v: string) => v.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  const cust: Record<string, { name: string; nif: string }> = {};
  for (const b of txt.split(/<(?:\w+:)?Customer>/).slice(1)) cust[g(b, "CustomerID")] = { name: unx(g(b, "CompanyName")), nif: g(b, "CustomerTaxID") };
  const rows: any[] = [];
  let tB = 0, tI = 0, tR = 0, tT = 0, nOk = 0, nA = 0;
  for (const b of txt.split(/<(?:\w+:)?Invoice>/).slice(1)) {
    const type = g(b, "InvoiceType"), st = g(b, "InvoiceStatus") || "N", c = cust[g(b, "CustomerID")] || { name: "", nif: "" };
    const tot = b.slice(b.search(/<(?:\w+:)?DocumentTotals>/));
    const base = Number(g(tot, "NetTotal")) || 0, iva = Number(g(tot, "TaxPayable")) || 0, total = Number(g(tot, "GrossTotal")) || 0;
    const ret = (b.match(/<(?:\w+:)?WithholdingTaxAmount>([^<]*)</g) || []).reduce((s2, x) => s2 + (Number(x.replace(/<[^>]*>/g, "")) || 0), 0);
    const anul = st === "A", sg = type === "NC" ? -1 : 1;
    if (anul) nA++; else { nOk++; tB += sg * base; tI += sg * iva; tR += sg * ret; tT += sg * total; }
    rows.push([g(b, "InvoiceNo"), type, g(b, "InvoiceDate"), c.name, c.nif, sg * base, sg * iva, sg * ret, sg * total, anul ? "Anulada" : "Normal"]);
  }
  rows.sort((a, b) => String(a[2]).localeCompare(String(b[2])) || String(a[0]).localeCompare(String(b[0]), "pt", { numeric: true }));
  const [y, m] = month.split("-").map(Number);
  const title = `Listagem de faturas · ${MESES_PT[m - 1]} ${y} · Are&Be, LDA (Moloni ON)`;
  const aoa: any[][] = [[title], [], ["N.º", "Tipo", "Data", "Cliente", "NIF", "Base (s/ IVA)", "IVA", "Retenção", "Total", "Estado"], ...rows, [],
    ["Total (sem anuladas)", "", "", `${nOk} documento${nOk === 1 ? "" : "s"}${nA ? ` · ${nA} anulada${nA === 1 ? "" : "s"}` : ""}`, "", tB, tI, tR, tT, ""]];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = [{ wch: 16 }, { wch: 6 }, { wch: 11 }, { wch: 38 }, { wch: 12 }, { wch: 14 }, { wch: 12 }, { wch: 11 }, { wch: 14 }, { wch: 10 }];
  const fmt = '#,##0.00 "€"';
  for (let r = 3; r < aoa.length; r++) for (const col of ["F", "G", "H", "I"]) { const cell = ws[`${col}${r + 1}`]; if (cell && typeof cell.v === "number") cell.z = fmt; }
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, `${MESES_PT[m - 1]} ${y}`);
  const bin = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
  const name = `Moloni ON - Listagem de faturas ${month}.xlsx`;
  const { data: old } = await admin.from("accounting_docs").select("id,path").eq("month", month).eq("kind", "listagem").eq("source", "moloni");
  for (const o of old || []) { await admin.storage.from("contabilidade").remove([o.path]); await admin.from("accounting_docs").delete().eq("id", o.id); }
  const path = `${month}/listagem/${Date.now()}-${name}`;
  const up = await admin.storage.from("contabilidade").upload(path, bin, { contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  if (up.error) throw new Error(up.error.message);
  const summary = { docs: nOk, anuladas: nA, base: Math.round(tB * 100) / 100, iva: Math.round(tI * 100) / 100, retencao: Math.round(tR * 100) / 100, total: Math.round(tT * 100) / 100 };
  const { data: doc, error } = await admin.from("accounting_docs").insert({ month, kind: "listagem", name, path, size: bin.length, source: "moloni", attach: true, meta: { summary } }).select("id,name,size").single();
  if (error) throw new Error(error.message);
  return { ok: true, month, doc, summary };
}
// Hora de Lisboa → UTC (o Moloni lê as datas em hora de Portugal; no horário de verão 23:59Z já é o dia seguinte)
function lisbonUTC(day: string, h: number, mi: number, se: number) {
  const guess = new Date(`${day}T${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}:${String(se).padStart(2, "0")}.000Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(guess).map((x) => [x.type, x.value]));
  const asLocal = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return new Date(guess.getTime() - (asLocal - guess.getTime())).toISOString(); // tira o desvio de Lisboa (0 h ou 1 h)
}
async function saftGet(c: number, month: string, maxAgeH = 48) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const wanted = (f: any) => f.start?.slice(0, 7) === month && f.end?.slice(0, 7) === month;
  const pick = async (notes: { fullPath: string }[]) => { for (const x of notes) { const f = await saftFetch(c, x.fullPath); if (wanted(f)) return f; } return null; };

  const all = await saftNotes();
  const recent = all.filter((x) => Date.now() - new Date(x.at).getTime() < maxAgeH * 3600e3);
  let f = await pick(recent);
  if (!f) {
    const before = new Set(all.map((x) => x.id));
    const g = await gql(`mutation($c:Int!,$o:SAFTOptions!){ generateSAFTXML(companyId:$c, options:$o){ data errors { field msg } } }`,
      { c, o: { dateStart: lisbonUTC(`${month}-01`, 0, 0, 0), dateEnd: lisbonUTC(`${month}-${String(last).padStart(2, "0")}`, 23, 59, 59) } });
    const ge = g?.generateSAFTXML?.errors; if (ge?.length) throw new Error("Moloni (SAF-T): " + ge.map((e: any) => e.msg || e.field).join(" · "));
    for (let i = 0; i < 20 && !f; i++) {
      await new Promise((r) => setTimeout(r, i < 3 ? 2000 : 4000));
      f = await pick((await saftNotes()).filter((x) => !before.has(x.id)));
    }
  }
  if (!f) throw new Error(`O Moloni ainda não acabou de gerar o SAF-T de ${month}. Tenta outra vez daqui a 1 minuto.`);
  return f;
}
// Faturas de um SAF-T (texto): n.º, série, tipo, data, cliente, NIF, base, IVA, retenção, total, estado
function saftInvoices(txt: string) {
  const g = (b: string, k: string) => (b.match(new RegExp(`<(?:\\w+:)?${k}>([^<]*)<`)) || [])[1] || "";
  const unx = (v: string) => v.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  const cust: Record<string, { name: string; nif: string }> = {};
  for (const b of txt.split(/<(?:\w+:)?Customer>/).slice(1)) cust[g(b, "CustomerID")] = { name: unx(g(b, "CompanyName")), nif: g(b, "CustomerTaxID") };
  return txt.split(/<(?:\w+:)?Invoice>/).slice(1).map((b) => {
    const tot = b.slice(b.search(/<(?:\w+:)?DocumentTotals>/));
    const no = g(b, "InvoiceNo"), type = g(b, "InvoiceType"), c = cust[g(b, "CustomerID")] || { name: "", nif: "" };
    const number = no.replace(/^\S+\s+/, "");                       // "FT 26AV/20" → "26AV/20"
    const series = (number.split("/")[0] || "").replace(/^\d{2}/, ""); // "26AV" → "AV"
    const ret = (b.match(/<(?:\w+:)?WithholdingTaxAmount>([^<]*)</g) || []).reduce((s2, x) => s2 + (Number(x.replace(/<[^>]*>/g, "")) || 0), 0);
    return { no, number, set: number.split("/")[0] || "", series, type, date: g(b, "InvoiceDate"), status: g(b, "InvoiceStatus") || "N",
      name: c.name, nif: c.nif, net: Number(g(tot, "NetTotal")) || 0, vat: Number(g(tot, "TaxPayable")) || 0, gross: Number(g(tot, "GrossTotal")) || 0, ret };
  });
}
const TYPE_PT: Record<string, string> = { FT: "Fatura", FR: "Fatura-recibo", FS: "Fatura simplificada", NC: "Nota de crédito", ND: "Nota de débito" };
// Vendas do Moloni → Financeiro (fin_entries), sem duplicar: uma fatura que já lá esteja (mesmo n.º) não volta a entrar.
// Mês corrente entra como 'moloni' (ainda aberto); meses terminados ficam como 'importacao', como as importações feitas à mão.
// Faturas anuladas no Moloni: as que foram criadas por esta sincronização ficam a zero (com nota); as outras só levam nota.
const SYNC_FILE = "Moloni ON (sincronização automática)";
async function syncSales(months: string[]) {
  const { data: cfg } = await admin.from("moloni_config").select("company_id").eq("id", 1).maybeSingle();
  const c = cfg?.company_id; if (!c) throw new Error("Corre primeiro o check.");
  const { data: lines } = await admin.from("moloni_lines").select("business_line,document_set_name");
  const catOf = (set: string) => (lines || []).find((l: any) => l.document_set_name === set)?.business_line || null;
  const cur = new Date().toISOString().slice(0, 7);
  const out: any[] = [];
  for (const month of months) {
    const f = await saftGet(c, month, month >= cur ? 1 : 48); // mês corrente: SAF-T fresco (no máximo 1 h)
    const inv = saftInvoices(new TextDecoder("windows-1252").decode(f.bin)).filter((x) => x.date.startsWith(month));
    const { data: have } = await admin.from("fin_entries").select("id,invoice_number,source,import_file,notes,amount_net").eq("kind", "venda").in("invoice_number", inv.map((x) => x.number).concat(["__"]));
    const byNo = new Map((have || []).map((e: any) => [e.invoice_number, e]));
    const src = month < cur ? "importacao" : "moloni";
    const batch = crypto.randomUUID();
    const rows: any[] = []; let anul = 0;
    for (const x of inv) {
      const e: any = byNo.get(x.number);
      if (x.status === "A") {
        if (e && !/ANULADA no Moloni/.test(e.notes || "")) {
          const ours = e.import_file === SYNC_FILE;
          await admin.from("fin_entries").update({ notes: `${e.notes ? e.notes + " · " : ""}ANULADA no Moloni`, ...(ours ? { amount_net: 0, vat_amount: 0, withholding_amount: 0, total: 0 } : {}) }).eq("id", e.id);
          anul++;
        }
        continue;
      }
      if (e) continue;
      const sg = x.type === "NC" ? -1 : 1;
      rows.push({ kind: "venda", entry_date: x.date, description: `${TYPE_PT[x.type] || x.type} ${x.number}${x.name ? " · " + x.name : ""}`.slice(0, 500),
        party: x.name || null, category: catOf(x.set), amount_net: sg * x.net, vat_rate: x.net ? Math.round(x.vat / x.net * 10000) / 100 : 0,
        vat_amount: sg * x.vat, withholding_amount: sg * x.ret, total: sg * x.gross, invoice_number: x.number,
        notes: `Série ${x.series} · Moloni${x.nif ? " · NIF " + x.nif : ""}`, source: src, paid: ["FR", "FS"].includes(x.type),
        import_batch: batch, import_file: SYNC_FILE });
    }
    if (rows.length) { const { error } = await admin.from("fin_entries").insert(rows); if (error) throw new Error(error.message); }
    // mês já terminado: o que esta sincronização meteu como 'moloni' passa a 'importacao' (fecha o mês como as importações à mão)
    if (month < cur) await admin.from("fin_entries").update({ source: "importacao" }).eq("kind", "venda").eq("source", "moloni").eq("import_file", SYNC_FILE).gte("entry_date", `${month}-01`).lt("entry_date", new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 1)).toISOString().slice(0, 10));
    out.push({ month, in_moloni: inv.filter((x) => x.status !== "A").length, added: rows.length, already: inv.filter((x) => x.status !== "A").length - rows.length, anuladas_marcadas: anul, source: src });
  }
  return out;
}

// ── Documentos da Contabilidade mensal → Financeiro (para carregar cada ficheiro uma só vez) ─────────────────────────
// Vendas: cada SAF-T do mês (Moloni ON, Moloni antigo, Centralgest…) entra fatura a fatura, sem repetir o n.º já lançado
// nesse mês; notas de crédito a negativo, anuladas de fora. A BOL entra numa linha por mês ("Série BOL"), atualizada se
// o SAF-T for carregado outra vez. Despesas: as faturas do e-Fatura (conferência "recebidas") que ainda não estão no
// Financeiro entram com a categoria do mesmo fornecedor (pelo NIF) ou por palavras-chave; anuladas, a zero ou sem base
// (export de outro ecrã do e-Fatura) ficam de fora.
const monthEnd = (month: string) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 1)).toISOString().slice(0, 10);
const lastDay = (month: string) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).toISOString().slice(0, 10);
async function finFromSaft(month: string) {
  const { data: docs } = await admin.from("accounting_docs").select("id,name,path").eq("month", month).eq("kind", "saft");
  const { data: lines } = await admin.from("moloni_lines").select("business_line,document_set_name");
  const catOf = (set: string) => (lines || []).find((l: any) => l.document_set_name === set)?.business_line || null;
  const { data: have } = await admin.from("fin_entries").select("id,invoice_number").eq("kind", "venda").gte("entry_date", `${month}-01`).lt("entry_date", monthEnd(month));
  const haveNo = new Map((have || []).filter((e: any) => e.invoice_number).map((e: any) => [e.invoice_number, e.id]));
  const batch = crypto.randomUUID(), rows: any[] = [];
  const bol = { net: 0, vat: 0, gross: 0, ret: 0, n: 0, nc: 0 }; let hasBol = false; const progs: string[] = [];
  for (const d of docs || []) {
    const dl = await admin.storage.from("contabilidade").download(d.path); if (dl.error || !dl.data) continue;
    const txt = new TextDecoder("windows-1252").decode(new Uint8Array(await dl.data.arrayBuffer()));
    const prod = (txt.match(/<(?:\w+:)?ProductID>([^<]*)</) || [])[1] || "";
    const prog = /BilheteiraOnline/i.test(prod) ? "BOL" : /MoloniON/i.test(prod) ? "Moloni ON" : /Moloni/i.test(prod) ? "Moloni" : /CentralGest/i.test(prod) ? "Centralgest" : (prod.split("/")[0] || "SAF-T");
    const inv = saftInvoices(txt).filter((x) => x.date.startsWith(month) && x.status !== "A");
    if (prog === "BOL") {
      hasBol = true;
      for (const x of inv) { const sg = x.type === "NC" ? -1 : 1; bol.net += sg * x.net; bol.vat += sg * x.vat; bol.gross += sg * x.gross; bol.ret += sg * x.ret; bol.n++; if (x.type === "NC") bol.nc++; }
      continue;
    }
    if (!progs.includes(prog)) progs.push(prog);
    for (const x of inv) {
      if (haveNo.has(x.number)) continue; haveNo.set(x.number, "novo");
      const sg = x.type === "NC" ? -1 : 1;
      rows.push({ kind: "venda", entry_date: x.date, description: `${TYPE_PT[x.type] || x.type} ${x.number}${x.name ? " · " + x.name : ""}`.slice(0, 500),
        party: x.name || null, category: prog === "Moloni ON" ? catOf(x.set) : null, amount_net: sg * x.net, vat_rate: x.net ? Math.round(x.vat / x.net * 10000) / 100 : 0,
        vat_amount: sg * x.vat, withholding_amount: sg * x.ret, total: sg * x.gross, invoice_number: x.number,
        notes: `Série ${x.set || "—"} · ${prog} (SAF-T)${x.nif ? " · NIF " + x.nif : ""}`, source: "importacao", paid: ["FR", "FS"].includes(x.type),
        import_batch: batch, import_file: `SAF-T ${prog} ${month}` });
    }
  }
  if (rows.length) { const { error } = await admin.from("fin_entries").insert(rows); if (error) throw new Error(error.message); }
  let bolOut: any = null;
  if (hasBol) {
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const [y, m] = month.split("-").map(Number), key = `BOL ${month}`;
    const rec = { kind: "venda", entry_date: lastDay(month), description: `Vendas BOL · ${MESES_PT[m - 1]} ${y} (${bol.n} documentos${bol.nc ? `, ${bol.nc} notas de crédito descontadas` : ""})`,
      party: "BOL · Bilheteira Online", category: null, amount_net: r2(bol.net), vat_rate: bol.net ? Math.round(bol.vat / bol.net * 10000) / 100 : 0, vat_amount: r2(bol.vat),
      withholding_amount: r2(bol.ret), total: r2(bol.gross), invoice_number: key, notes: "Série BOL · SAF-T da Bilheteira Online (total do mês)", source: "importacao", paid: true,
      import_file: `SAF-T BOL ${month}` };
    const id = haveNo.get(key);
    if (id && id !== "novo") { const { error } = await admin.from("fin_entries").update(rec).eq("id", id); if (error) throw new Error(error.message); }
    else { const { error } = await admin.from("fin_entries").insert({ ...rec, import_batch: batch }); if (error) throw new Error(error.message); }
    bolOut = { docs: bol.n, nc: bol.nc, net: r2(bol.net) };
  }
  return { month, programs: progs, added: rows.length, added_net: Math.round(rows.reduce((t, r) => t + r.amount_net, 0) * 100) / 100, bol: bolOut };
}
const EXP_RULES: [RegExp, string][] = [
  [/atlante|via verde|brisa|ascendi|galp|repsol|bp portugal|petrogal|prio |cepsa|portag/i, "Combustível, portagens e carregamentos"],
  [/leasys|europcar|valpi|hertz|sixt|avis|rent.?a.?car|guerin/i, "Viaturas e deslocações"],
  [/seguros|fidelidade|generali|allianz|tranquilidade|ageas|zurich/i, "Seguros"],
  [/hotel|hoteleir|alojamento|residencial|hostel|pousada|booking/i, "Alojamento"],
  [/restaura|padaria|pastelaria|caf[eé]|snack|bk portugal|mcdonald|telepizza|ibersol|pizza|cervejaria|tasca/i, "Restauração"],
  [/cr[eé]dito agr[ií]cola m[uú]tuo|caixa de cr[eé]dito/i, "Bancos e comissões"],
  [/\bmeo\b|nos comunica|vodafone|nowo|digi portugal/i, "Telecomunicações e internet"],
  [/etnaga|amen|google|microsoft|adobe|zoho|moloni|informa d|canva|dropbox/i, "Software e subscrições"],
  [/ticket restaurant|edenred/i, "Salários e honorários"],
  [/worten|fnac|ikea|leroy|bricomarch|\baki\b|thomann|castanheira/i, "Equipamento"],
  [/bizay|meta platforms|facebook|vistaprint/i, "Marketing e publicidade"],
];
async function finFromEfatura(month: string) {
  const { data: row } = await admin.from("accounting_months").select("check_result").eq("month", month).maybeSingle();
  const rec = row?.check_result?.recebidas; if (!rec) return { month, added: 0, skipped: 0, reason: "sem conferência de recebidas" };
  const { data: hist } = await admin.from("fin_entries").select("notes,category,invoice_number,entry_date,amount_net").eq("kind", "despesa").not("category", "is", null);
  const byNif: Record<string, Record<string, number>> = {};
  for (const e of hist || []) { const n = (String(e.notes || "").match(/NIF (\d{9})/) || [])[1]; if (!n) continue; (byNif[n] ||= {})[e.category] = (byNif[n][e.category] || 0) + 1; }
  const catFor = (nif: string, name: string) => { const h = byNif[nif]; if (h) return Object.entries(h).sort((a, b) => b[1] - a[1])[0][0]; return (EXP_RULES.find(([re]) => re.test(name)) || [])[1] || null; };
  const normNo = (v: string) => String(v || "").toUpperCase().replace(/\s+/g, "");
  const have = new Set((hist || []).concat(((await admin.from("fin_entries").select("invoice_number,notes").eq("kind", "despesa").gte("entry_date", `${month}-01`).lt("entry_date", monthEnd(month))).data) || [] as any)
    .filter((e: any) => e.invoice_number).map((e: any) => `${normNo(e.invoice_number)}|${(String(e.notes || "").match(/NIF (\d{9})/) || [])[1] || ""}`));
  const batch = crypto.randomUUID(), rows: any[] = [], keep: any[] = []; let skipped = 0;
  for (const x of rec.only_efatura || []) {
    const no = String(x.no || "").split(" / ")[0].trim(), who = String(x.who || ""), nif = (who.match(/^(\d{9})/) || [])[1] || "", name = who.replace(/^\d{9}\s*-\s*/, "").trim();
    const total = Number(x.total) || 0, base = x.base == null ? null : Number(x.base);
    if (/anulad/i.test(String(x.sit || "")) || !total || base == null || !x.date || !String(x.date).startsWith(month)) { skipped++; keep.push(x); continue; }
    if (have.has(`${normNo(no)}|${nif}`)) continue; have.add(`${normNo(no)}|${nif}`);
    const sg = /^NC\b/i.test(no) ? -1 : 1, b = Math.abs(base), t = Math.abs(total), v = Math.round((t - b) * 100) / 100;
    rows.push({ kind: "despesa", entry_date: x.date, description: `${no}${name ? " · " + name : ""}`.slice(0, 500), party: name || null, category: catFor(nif, name),
      amount_net: sg * b, vat_rate: b ? Math.round(v / b * 10000) / 100 : 0, vat_amount: sg * v, withholding_amount: 0, total: sg * t, invoice_number: no,
      notes: `e-Fatura (AT)${nif ? " · NIF " + nif : ""}`, source: "importacao", import_batch: batch, import_file: `e-Fatura ${month} (conferência)` });
  }
  if (rows.length) { const { error } = await admin.from("fin_entries").insert(rows); if (error) throw new Error(error.message); }
  // a conferência passa a mostrar só o que ficou por lançar
  await admin.from("accounting_months").update({ check_result: { ...row!.check_result, recebidas: { ...rec, only_efatura: keep, n_ours: (Number(rec.n_ours) || 0) + rows.length, launched: (Number(rec.launched) || 0) + rows.length } } }).eq("month", month);
  return { month, added: rows.length, added_net: Math.round(rows.reduce((t, r) => t + r.amount_net, 0) * 100) / 100, skipped, uncategorized: rows.filter((r) => !r.category).length };
}
async function saftExport(month: string, force = false) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("Mês inválido (AAAA-MM).");
  const { data: cfg } = await admin.from("moloni_config").select("company_id").eq("id", 1).maybeSingle();
  const c = cfg?.company_id; if (!c) throw new Error("Corre primeiro o check.");
  await admin.from("accounting_months").upsert({ month }, { onConflict: "month", ignoreDuplicates: true });
  if (!force) {
    const { data: have } = await admin.from("accounting_docs").select("id,name").eq("month", month).eq("kind", "saft").eq("source", "moloni").limit(1);
    if (have?.length) return { ok: true, month, already: have[0].name };
  }
  const f = await saftGet(c, month);
  const name = `Moloni ON - SAF-T ${month}.xml`;
  const path = `${month}/saft/${Date.now()}-${name}`;
  const up = await admin.storage.from("contabilidade").upload(path, f.bin, { contentType: "application/xml" });
  if (up.error) throw new Error(up.error.message);
  const meta = { start: f.start, end: f.end, product: f.product, company: f.company, summary: saftSummary(f.bin) };
  const { data: doc, error } = await admin.from("accounting_docs").insert({ month, kind: "saft", name, path, size: f.bin.length, source: "moloni", attach: true, meta }).select("id,name,size").single();
  if (error) throw new Error(error.message);
  return { ok: true, month, doc, period: `${f.start} a ${f.end}`, summary: meta.summary };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: any = {};
  try { body = await req.json(); } catch { /* vazio */ }
  if (!(await isAllowed(req, body))) return json({ error: "Sem permissão." }, 403);
  try {
    switch (body.action) {
      case "check": return json(await check());
      case "schema": return json(await schema());
      case "products": {
        const { data: cfg } = await admin.from("moloni_config").select("company_id").eq("id", 1).maybeSingle();
        if (!cfg?.company_id) return json({ error: "Corre primeiro o check." }, 400);
        return json(await gql(`query($c:Int!){ products(companyId:$c){ errors { field msg } data { productId name reference type price } } }`, { c: cfg.company_id }));
      }
      case "saft_export": {
        const months: string[] = Array.isArray(body.months) ? body.months : [body.month || (() => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })()];
        const out = [];
        for (const m of months) { const r = await saftExport(String(m), !!body.force); let list: any = null; try { list = await invoiceList(String(m)); } catch (e) { list = { error: (e as Error).message }; } out.push({ ...r, list }); }
        await admin.from("moloni_config").update({ last_error: null, last_check: new Date().toISOString() }).eq("id", 1);
        return json({ ok: true, results: out });
      }
      case "invoice_list": { // listagem de faturas (Excel) do mês, a partir do SAF-T do Moloni guardado
        const months: string[] = Array.isArray(body.months) ? body.months : [String(body.month || "")];
        const out = [];
        for (const m of months) out.push(await invoiceList(String(m)));
        return json({ ok: true, results: out });
      }
      case "saft_meta": { // recalcula o resumo dos SAF-T do Moloni já guardados (só leitura no Moloni)
        const { data: docs } = await admin.from("accounting_docs").select("id,month,path,meta").eq("kind", "saft").eq("source", "moloni");
        const out = [];
        for (const d of docs || []) {
          const dl = await admin.storage.from("contabilidade").download(d.path); if (dl.error || !dl.data) continue;
          const summary = saftSummary(new Uint8Array(await dl.data.arrayBuffer()));
          await admin.from("accounting_docs").update({ meta: { ...(d.meta || {}), summary } }).eq("id", d.id);
          out.push({ month: d.month, ...summary, numbers: undefined });
        }
        return json({ ok: true, results: out });
      }
      case "notifications": // diagnóstico (só leitura): últimas notificações do Moloni
        return json(await gql(`query { me { data { userId name } errors { field msg } } notifications(options:{ pagination:{ page:1, qty:10 } }) { errors { field msg } data { notificationId path title titleParams extraParams type createdAt company { companyId } } } }`));
      case "sync": { // vendas do Moloni → Financeiro: mês corrente e, até dia 15, também o anterior (ou months: [...])
        const d = new Date(), cur = d.toISOString().slice(0, 7);
        const p = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
        const months: string[] = Array.isArray(body.months) ? body.months.map(String) : (d.getUTCDate() <= 15 ? [p, cur] : [cur]);
        const out = await syncSales(months);
        await admin.from("moloni_config").update({ last_error: null, last_check: new Date().toISOString() }).eq("id", 1);
        return json({ ok: true, results: out });
      }
      case "fin_from_docs": { // SAF-T e e-Fatura da Contabilidade mensal → Financeiro (months: [...], what: 'vendas' | 'despesas' | ambos)
        const months: string[] = (Array.isArray(body.months) ? body.months : [body.month]).map(String).filter((m: string) => /^\d{4}-\d{2}$/.test(m));
        const out: any[] = [];
        for (const m of months) out.push({ month: m, vendas: body.what === "despesas" ? null : await finFromSaft(m), despesas: body.what === "vendas" ? null : await finFromEfatura(m) });
        return json({ ok: true, results: out });
      }
      case "process_queue":
        // Fase 2: ainda não implementado. Fica registado para não falhar em silêncio quando o cron correr.
        await admin.from("moloni_config").update({ last_error: `Ação '${body.action}' ainda não implementada (fase 2).`, last_check: new Date().toISOString() }).eq("id", 1);
        return json({ ok: false, pending: body.action });
      default: return json({ error: "Ação desconhecida." }, 400);
    }
  } catch (e) {
    await admin.from("moloni_config").update({ last_error: (e as Error).message.slice(0, 1000), last_check: new Date().toISOString() }).eq("id", 1);
    return json({ error: (e as Error).message }, 500);
  }
});
