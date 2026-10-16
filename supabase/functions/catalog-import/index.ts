// Importação pontual concluída — função desativada.
Deno.serve(() => new Response(JSON.stringify({ error: "Desativada." }), { status: 410, headers: { "Content-Type": "application/json" } }));
