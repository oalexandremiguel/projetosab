// Desativada: a importação da documentação já foi feita.
Deno.serve(() => new Response(JSON.stringify({ error: "Desativada." }), { status: 410, headers: { "Content-Type": "application/json" } }));
