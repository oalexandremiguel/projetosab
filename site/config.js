/* =====================================================================
   Are&Be · Plataforma interna — configuração
   Preenche os dois primeiros campos com os dados do teu projeto Supabase:
   Supabase → Project Settings → API (ou "Data API" / "API Keys").
   ===================================================================== */
window.ARE_BE_CONFIG = {
  // Projeto Supabase "Projetos Are&Be"
  SUPABASE_URL: "https://frnpnrfmcifsicvggkoz.supabase.co",

  // Chave pública (anon). NUNCA coloques aqui a chave "service_role" / "secret".
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZybnBucmZtY2lmc2ljdmdna296Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE1NDk3NzMsImV4cCI6MjEwNzEyNTc3M30.oO5hhLtW35HohJhX1mZLLoAnKrAYoqDGhzacDnMAcFI",

  // Dados da empresa usados no email de pedido de fatura aos fornecedores
  EMPRESA: {
    nome: "Are&Be, LDA",
    nif: "",       // ex.: "5XX XXX XXX"
    morada: "",    // morada fiscal para a fatura
    email_faturas: "billing@areandbe.pt"
  }
};
