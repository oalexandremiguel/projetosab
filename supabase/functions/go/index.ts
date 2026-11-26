import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const FALLBACK = "https://www.bol.pt/";
const BOT_RE = /bot|crawl|spider|facebookexternalhit|facebot|preview|slurp|whatsapp|telegram|linkedin|embedly|curl|wget|python|headless/i;

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean);
  const slug = (url.searchParams.get("l") || parts[parts.length - 1] || "").toLowerCase();

  const { data } = await supabase
    .from("short_links")
    .select("target")
    .eq("slug", slug)
    .maybeSingle();

  if (!data) {
    return Response.redirect(FALLBACK, 302);
  }

  const ua = req.headers.get("user-agent") || "";
  // .then() força a execução do pedido (o builder do Supabase só corre quando é "awaited")
  const insert = supabase.from("short_link_clicks").insert({
    slug,
    is_bot: BOT_RE.test(ua),
    referer: req.headers.get("referer"),
    user_agent: ua.slice(0, 400),
    country: req.headers.get("cf-ipcountry"),
  }).then(({ error }) => { if (error) console.error("click log", error.message); });
  // não atrasar o redirecionamento por causa do registo
  // @ts-ignore EdgeRuntime existe no runtime do Supabase
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(insert); else await insert;

  return new Response(null, {
    status: 302,
    headers: { Location: data.target, "Cache-Control": "no-store" },
  });
});
