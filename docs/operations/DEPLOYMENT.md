# DEPLOYMENT — foundation local e limites de produção

## 1. Status e topologia atual

A foundation possui dois processos: NestJS (`apps/api`, porta 3001) e Next.js (`apps/web`, porta 3000). O browser chama somente `/api/v1` na própria origem; o servidor Next encaminha essa rota a `API_INTERNAL_URL`. PostgreSQL é a autoridade transacional.

Redis e MinIO estão no `docker-compose.yaml` como planejamento de infraestrutura, mas não são usados pelo código desta fatia. Documentos usam `STORAGE_LOCAL_DIR`; rate limit, idempotência e reconciliação usam PostgreSQL. Não há worker BullMQ: existe um timer Node para reconciliação de pagamentos. Há checkout/adaptador Mercado Pago Orders/Pix testado com mock, mas nenhuma venda ou chamada real ao PSP.

Para a homologação privada no Render free, incluindo `jp2_runtime`, TLS, segredos, MFA, smoke e limites remotos, consultar **[RENDER_HOMOLOGACAO.md](../../RENDER_HOMOLOGACAO.md)**. Aquela homologação não altera os bloqueios de produção desta foundation.

**Não usar esta foundation como operação real de produção.** O workflow administrativo real permanece bloqueado pelos guards existentes. O slice comercial só foi exercitado com provedor descartável; credenciais de teste são recusadas em `NODE_ENV=production` e o modo LIVE exige configuração e aprovações explícitas. G2–G8 permanecem pendentes.

## 2. Versões fixadas

| Componente | Versão |
|---|---|
| Node.js | >= 22.14.0; CI usa 22.14.0 |
| Corepack | 0.34.6, fixado por compatibilidade com o formato atual do pnpm |
| pnpm | 12.30.1 via Corepack |
| TypeScript | 5.9.3 |
| NestJS / Express | 12.6.3 / 5.3.0 |
| Next.js / React | 16.5.1 / 19.3.1 |
| Prisma client, CLI e adapter-pg | 6.19.3 |
| PostgreSQL local Docker | 17 |
| PostgreSQL embarcado de teste | embedded-postgres 17.12.0-beta.19 |
| Vitest | 3.2.4 |

Manter `patches/@prisma__adapter-pg@6.19.3.patch`: ele corrige a desserialização do OID 19. Remover o patch reintroduz o defeito.

## 3. Preparo único

```bash
npm install --global corepack@0.34.6
corepack enable
corepack pnpm install --frozen-lockfile
```

`corepack enable` é necessário porque o Turborepo procura o binário `pnpm` no `PATH`. O Node 22.14.0 inclui Corepack 0.31.0, que procura um `bin/pnpm.cjs` ausente no pnpm 12.30.1; por isso a versão 0.34.6 é fixada. Em CI e nos builds Render, o workflow/Blueprint executa o mesmo preparo antes de `install --frozen-lockfile`.

## 4. Ambiente descartável com um comando

Depois do preparo, este comando constrói os artefatos, cria PostgreSQL embarcado, aplica migrations, executa seed homologação e sobe API + web. Ao encerrar o processo, o banco descartável é parado e removido.

```bash
node scripts/with-embedded-postgres.mjs bash -c 'set -e; corepack pnpm build && corepack pnpm db:migrate && corepack pnpm db:seed && corepack pnpm dev'
```

Acesso local: `http://localhost:3000`; health da API: `http://localhost:3001/api/v1/health`.

O harness exporta `DATABASE_URL` administrativa, `RUNTIME_DATABASE_URL` do papel `jp2_runtime`, chave de criptografia de teste e `SEED_DEV_USERS=true`. Não reutilizar esses segredos fora do homologação. Migrations e seed devem permanecer na mesma cadeia/instância do banco; rodar seed em outro harness novo causa P2021.

### Personas homologaçãos iniciais

- `master@jp2.local` / `JP2-Master-Dev-2026!`
- `operator@jp2.local` / `JP2-Operator-Dev-2026!`
- `approver@jp2.local` / `JP2-Approver-Dev-2026!`
- `publisher@jp2.local` / `JP2-Publisher-Dev-2026!`
- `organizer-a@jp2.local` e `organizer-b@jp2.local` / `JP2-Organizer-Dev-2026!`

Perfis privilegiados precisam configurar/verificar TOTP na própria tela. Existem também personas `docs-*` isoladas para o E2E documental; suas senhas estão somente no seed de desenvolvimento. Nenhuma persona representa usuário ou contrato real.

O seed base não cria um catálogo comercial pronto para compra. O e2e `commerce.e2e.ts` cria evento, setor, lote, estoque, comprador e provedor descartáveis próprios; a homologação Render permanece sem vendas e com o worker de reconciliação desativado.

## 5. Alternativa com Docker Compose

```bash
docker compose up -d postgres
set -a; . ./.env.example; set +a
corepack pnpm db:migrate
corepack pnpm db:seed
corepack pnpm build
corepack pnpm dev
```

O script `infrastructure/docker/postgres/init-runtime-role.sh` cria `jp2_runtime` e o definer `NOLOGIN` `jp2_commerce_definer`, além das memberships administrativas, no primeiro volume vazio. Se o volume já existir sem esses roles/memberships, criá-los com um procedimento administrativo revisado; não usar o usuário administrador na API nem conceder o definer ao runtime.

Para encerrar: interrompa `pnpm dev` e, quando quiser apagar também os dados, `docker compose down -v` (destrói o volume local).

## 6. Variáveis

| Variável | Finalidade |
|---|---|
| `DATABASE_URL` | Somente migrations/seed/ferramentas administrativos. |
| `RUNTIME_DATABASE_URL` | Conexão da API com `jp2_runtime`; obrigatória em produção. |
| `RUNTIME_DATABASE_PASSWORD` | Segredo usado somente pelo bootstrap para derivar/validar a URL runtime; nunca pelo processo filho da API. |
| `DATABASE_SSL` | `disable` somente em testes locais descartáveis; Render/produção exige `require` ou modo verificador revisado, sem fallback plaintext. |
| `AUTH_ENCRYPTION_KEY` | Base64 de 32 bytes para campos sensíveis; rotacionar com plano de recriptografia. |
| `APP_ORIGINS` / `WEB_ORIGIN` | Origens exatas aceitas por CORS, Origin e CSRF; não usar curinga em produção. |
| `API_INTERNAL_URL` | Destino server-side do proxy Next; o browser nunca chama esse endereço diretamente. |
| `API_PORT` | Porta da API, padrão 3001. |
| `STORAGE_LOCAL_DIR` | Diretório privado dos bytes de documentos no homologação. |
| `SEED_DEV_USERS` | Somente `true` em ambiente descartável; proibido em produção. |
| `ENABLE_REAL_APPROVALS` | Manter `false`; `true` bloqueia o workflow homologação em vez de habilitar operação real. |
| `HOMOLOGACAO_MODE` / `HOMOLOGACAO_SEED` | Somente `true` na homologação dedicada; exigem conta única+MFA, seed homologação e locks de negócio. |
| `HOMOLOGACAO_MASTER_PASSWORD` / `HOMOLOGACAO_TOTP_SECRET` | Senha somente como segredo Render; seed TOTP somente transitoriamente no smoke local, nunca na Web/API ou no Git. |
| `MERCADO_PAGO_ACCESS_TOKEN` / `MERCADO_PAGO_WEBHOOK_SECRET` | Credenciais backend do provedor; somente teste autorizado até a homologação. Nunca expor na Web, no Git ou no chat. |
| `MERCADO_PAGO_SELLER_ID` / `MERCADO_PAGO_LIVE_MODE` | Seller esperado e modo da credencial; remoto `live_mode`, quando presente, é validado contra esse modo. |
| `MERCADO_PAGO_API_URL` | Override HTTP permitido somente com `NODE_ENV=test` para o mock; proibido fora de teste e nunca usar em produção. |
| `ENABLE_REAL_SALES` / `REAL_WORKFLOW_APPROVED` | Mantê-las `false`. Não autorizam venda; LIVE também exige produção, HTTPS, seller/plataforma, webhook e aceites externos. |
| `JP2K_PLATFORM_ORGANIZER_ID` | UUID do organizador próprio autorizado no piloto; divergência bloqueia venda de terceiros. |
| `ORDER_RESERVATION_MINUTES` | Reserva local e expiração Pix, inteiro de 30 a 43200 minutos; padrão 30. |
| `TICKET_CREDENTIAL_ENCRYPTION_KEY` | Base64 de 32 bytes para credenciais de ingresso; usar segredo gerenciado separado em ambiente real e plano de rotação. |
| `PAYMENT_RECONCILIATION_INTERVAL_MS` | `0` desativa o timer; caso contrário, 15000–300000 ms. A homologação Render usa `0`. |
| `TRUST_PROXY` | `true` somente atrás de proxy confiável que sanitize `X-Forwarded-For`. |
| `PRISMA_OFFLINE_STRICT` | `1` nos comandos de geração/migration offline com engines WASM. |
| `NEXT_TELEMETRY_DISABLED` | `1` em CI/build sem telemetria. |

## 7. Migrations e recovery

As cinco migrations são incrementais e **forward-only**; não existem scripts `down`. Antes de qualquer ambiente compartilhado: backup, revisão do SQL, janela de mudanças e forward-fix documentado. A migration `20261218000200_public_event_reading` é aditiva e restringe a leitura anônima a eventos publicados e venues relacionadas.

A migration `20261219000100_pix_commerce` exige `jp2_runtime` e `jp2_commerce_definer` provisionados anteriormente, com `GRANT jp2_runtime TO jp2_commerce_definer` e membership do administrador no definer. Ela cria o schema dedicado, functions com owner `NOLOGIN` e `search_path=pg_catalog,public,pg_temp`, RLS, locks, triggers e grants por coluna. A guarda falha fechado se atributos ou memberships estiverem ausentes; o harness Render comprova a aplicação com owner `NOSUPERUSER NOCREATEROLE`, mas isso não comprova o provisionamento remoto.

Comando em banco descartável:

```bash
node scripts/with-embedded-postgres.mjs bash -c 'set -e; corepack pnpm db:migrate && corepack pnpm db:seed && corepack pnpm --filter @jp2/database test:integration'
```

Backup/restauração de produção, RPO, RTO, retenção e monitoramento ainda são pendências de G7; nenhum valor foi presumido.

## 8. Verificação e CI

```bash
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:5432/postgres'
export PRISMA_OFFLINE_STRICT=1 NEXT_TELEMETRY_DISABLED=1
corepack pnpm permissions:check
corepack pnpm docs:validate
corepack pnpm render:validate
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm build
corepack pnpm test
corepack pnpm test:integration
corepack pnpm test:render
```

A URL acima é somente um placeholder para `prisma generate`; testes de banco criam sua própria instância embarcada. `.github/workflows/ci.yml` executa a mesma sequência em Node 22 com lockfile congelado.

## 9. Produção: bloqueios que precisam ser resolvidos

- Definir domínio/origens, cloud, segredos, TLS, proxy e política de cookies `Secure`.
- Substituir storage local por serviço privado durável e definir backup consistente de bytes e metadados.
- Configurar runtime/definer sem privilégios administrativos indevidos e revisar owners, memberships, policies RLS e grants.
- Validar no simulador/sandbox oficial Orders/Pix, BRL, `live_mode`, busca, estados e webhook; nenhum mock substitui essa evidência.
- Definir observabilidade, alertas, retenção de logs/auditoria, RPO/RTO e teste de restauração.
- Obter aceites G2–G8 aplicáveis, incluindo jurídico, fiscal, operacional, financeiro e da conta Mercado Pago, antes de habilitar qualquer fluxo real.
- Não copiar `.env.example`, senhas do seed ou chave de teste para produção.

## 10. Homologaçãonstração Render free — escopo separado

O [guia Render](../../RENDER_HOMOLOGACAO.md) prepara somente uma homologação privada por controle de aplicação, com Web/API públicas, proxy same-origin, PostgreSQL privado, conta homologação+MFA e dados de negócio somente leitura. Ele documenta spin-down, filesystem efêmero, storage, cota e expiração do PostgreSQL free.

Essa homologação não reduz `NODE_ENV`, não afrouxa guards/RLS e não representa aceite de produção, banco compartilhado ou operação real. O provisionamento remoto, a rede do build, os privilégios do owner e o smoke público permanecem portas de verificação separadas.
