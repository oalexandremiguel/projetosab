# Gravações das sessões no NAS QNAP

Cada sessão tem o separador **Gravações**: a Are&Be envia o vídeo e o áudio, e as contas da assembleia descarregam-nos.
Os ficheiros **não passam pelo Supabase**. Vão diretamente do browser para o NAS, por partes de 32 MB.
O Supabase só guarda o registo (nome, tamanho, sessão) e a função `cronometro-gravacoes` assina ligações temporárias.
Envio: ligações válidas 3 horas. Descarga: ligação pessoal válida 1 hora.

## O que o NAS tem de ter

O sistema fala com qualquer armazenamento **compatível com S3**. No QNAP isso faz-se com a app **QuObjects** (App Center, oficial da QNAP).

1. **QuObjects instalado**, com um bucket `hemiciclo` e uma chave de acesso (Access Key + Secret Key) só para este bucket.
2. **Endereço HTTPS público** para o serviço S3 do QuObjects (não para o painel do QTS):
   - opção recomendada: **Cloudflare Tunnel** (container `cloudflared` no Container Station) com um nome como `gravacoes.areandbe.pt` a apontar para a porta S3 do QuObjects. Não abre portas no router. O túnel aceita no máximo 100 MB por pedido; as partes têm 32 MB, por isso está dentro do limite;
   - alternativa: reencaminhar a porta S3 no router com certificado (myQNAPcloud ou domínio próprio).
   - **Nunca** expor a interface de administração do QTS à internet.
3. **CORS no bucket** (sem isto o browser não consegue enviar):
   ```xml
   <CORSConfiguration>
     <CORSRule>
       <AllowedOrigin>https://projetosab.areandbe.pt</AllowedOrigin>
       <AllowedMethod>PUT</AllowedMethod>
       <AllowedMethod>GET</AllowedMethod>
       <AllowedMethod>HEAD</AllowedMethod>
       <AllowedHeader>*</AllowedHeader>
       <ExposeHeader>ETag</ExposeHeader>
       <MaxAgeSeconds>3600</MaxAgeSeconds>
     </CORSRule>
   </CORSConfiguration>
   ```
   O `ExposeHeader ETag` é obrigatório: sem ele os ficheiros grandes não se conseguem juntar no fim.
   Se o QuObjects não tiver ecrã para o CORS, aplica-se com `aws s3api put-bucket-cors --endpoint-url https://gravacoes.areandbe.pt --bucket hemiciclo --cors-configuration file://cors.json`.

## Ligar ao Hemiciclo

No Supabase (projeto "Projetos Are&Be") → Edge Functions → Secrets, criar:

| Segredo | Exemplo |
|---|---|
| `GRAVACOES_S3_ENDPOINT` | `https://gravacoes.areandbe.pt` |
| `GRAVACOES_S3_BUCKET` | `hemiciclo` |
| `GRAVACOES_S3_REGION` | a região configurada no QuObjects (muitas vezes `us-east-1`) |
| `GRAVACOES_S3_ACCESS_KEY` | chave de acesso |
| `GRAVACOES_S3_SECRET_KEY` | segredo |

Depois, no Hemiciclo: **Super-admin → Armazenamento das gravações → Testar armazenamento**.
O teste verifica, um a um: ligação e chave, escrever, ler, envio por partes, apagar, e no próprio browser
o envio (CORS), a leitura do ETag e a descarga. Cada passo que falha diz porquê.

## Limites a ter em conta

- **Velocidade de descarga dos clientes = velocidade de upload da internet do escritório.** Um vídeo de 10 GB com 100 Mbit/s de upload demora cerca de 15 minutos.
- O NAS tem de estar ligado e acessível sempre que um cliente quiser descarregar.
- Os NAS QNAP já foram alvo de ransomware: manter o QTS atualizado, só expor o serviço S3 (de preferência pelo túnel), chave própria só para o bucket.
- Cópia de segurança do bucket noutro disco ou na nuvem (HBS 3).

## Se o QNAP não servir

O código é o mesmo, mudam só os segredos:

- **Cloudflare R2** (recomendado como plano B): 10 GB grátis, depois cerca de 0,015 USD por GB/mês, **sem custos de descarga**. Endpoint `https://<conta>.r2.cloudflarestorage.com`, região `auto`, CORS igual ao de cima.
- **Backblaze B2**: barato, mas cobra descargas acima de 3× o armazenado.
- **Garage** em container no Container Station (S3 open-source leve), se o QuObjects não tiver CORS. O MinIO deixou de distribuir binários gratuitos, por isso não é recomendado.
