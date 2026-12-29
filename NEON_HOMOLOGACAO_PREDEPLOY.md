# Pré-implantação — Homologação Neon independente (leitura/análise)

Data: 2026-12-18 · Branch: `arena/1f183844-jp2-ticket-eventos` (commit `70231c1`) · **Nada foi executado** — este documento é preparação/análise. Nenhuma DDL, migration, seed, mudança no Neon, no Render ou em produção foi executada.

## 0. Estado confirmado

| Item | Evidência |
|---|---|
| Repositório limpo | `git status --short` — sem saída (árvore limpa) |
| Branch | `arena/1f183844-jp2-ticket-eventos` (commit `70231c1`) |
| `render.yaml` | Blueprint da homologação (serviços `jp2-homologacao-api` e `jp2-homologacao-web`, branch `arena/1f183844-jp2-ticket-eventos`, plano free, `autoDeployTrigger: "off"`) |
| Verificado ao vivo | **Nenhuma** ponto de conectividade Neon comprovado — sandbox não alcança `.neon.tech` e o painel Neon não é acessível daqui; a única evidência de TLS/identidade é offline (`test:render` 17/17) |
| Merge/push/PR/deploy | **Nenhum** realizado |

## 1. Inventário de migrations

**Quantidade exata: 8 migrations** (confirmado por `ls -d .../migrations/2* | wc -l`), mais `migration_lock.toml`.

| # | Diretório | Título/evidência | Dependências de role |
|---|---|---|---|
| 1 | `20261218000000_initial` | Schema public, RLS/policies/triggers, GRANT a `jp2_runtime` (`migration.sql:741-749`) | **`jp2_runtime`** |
| 2 | `20261218000100_phase1_controls` | Documentação/evidências/idempotency/auth rate-limit (`migration.sql:252-256`) | **`jp2_runtime`** |
| 3 | `20261218000200_public_event_reading` | Policies públicas de events/venues (`public_event_select`, `public_venue_select`) | **`jp2_runtime`** |
| 4 | `20261218000300_homologacao_runtime_hardening` | `homologacao_runtime_state` + hard-guard de `jp2_runtime` (`Roles` check) | **`jp2_runtime`** (atributo-validado) |
| 5 | `20261219000100_pix_commerce` | Schema `jp2_commerce` + 2 functions + orders/payments/tickets + GRANTs/policies | **`jp2_runtime`** **`jp2_commerce_definer`** (hard-guard, atributo e membership) |
| 6 | `20261222000001_organizer_self_publish` | `jp2_guard_event_transition` (trigger self-service) | `jp2_runtime` (schema-created) |
| 7 | `20261222130000_coupons` | `coupons` table + lock/reserva atómicos | `jp2_runtime` |
| 8 | `20261223000000_finance_ledger` | `ledger_entries` (append-only) + `refunds` (`migration.sql:60-83,86`) | **`jp2_runtime`** |

### Ordem
Cronológica e consistente (diretórios prefixados por timestamp):
`20261218000000` → `...00100` → `...00200` → `...00300` → `20261219000100` → `20261222000001` → `20261222130000` → `20261223000000`. O diretório já ordena cronologicamente; `prisma migrate deploy` segue a ordem cronológica.

### Divergência de contagem
A auditoria anterior declarou "7 migrations" e enumerou 8 itens (a lista numerada chegou a `finance_ledger`). **A verdade é 8**: a lista de 8 inclui `20261218000200_public_event_reading`, que ficou fora da conta anterior do "7". Nenhuma migration está ausente e a enumeração é correta. `migration_lock.toml` não é uma migration.

### Provas de construção do zero
- Nenhum `INSERT` de dados nas migrations (verificado — apenas DDL/policies/triggers/roles).
- Nenhuma `CREATE EXTENSION` — `gen_random_uuid()` é nativa (PG13+; Neon 18.7).
- O setup de integração `packages/database/test/support.ts:35-77` constrói este mesmo schema do zero em embedded PostgreSQL (databases vazios) para testes reais — `startTestDatabase()` cria `jp2_runtime`/`jp2_commerce_definer`, `migrate deploy` e, opcionalmente, `seed`.

## 2. Provisionamento de roles (SQL completo, exclusivo do novo projeto)

### SQL exato
```sql
-- Administrador: neondb_owner (role admin do novo projeto)
CREATE ROLE jp2_runtime
  LOGIN
  PASSWORD '<RUNTIME_DATABASE_PASSWORD>'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;

CREATE ROLE jp2_commerce_definer
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS;

GRANT jp2_runtime TO jp2_commerce_definer;
GRANT jp2_commerce_definer TO neondb_owner;
```
- **`<RUNTIME_DATABASE_PASSWORD>`** é o valor de `RUNTIME_DATABASE_PASSWORD` — **nunca** uma senha real de produção, nunca um placeholder memorável, nunca commitado nem impresso. `CREATE ROLE` é idempotente apenas em relação ao nome (não re-executar); a criação é **uma única vez** por projeto/banco.

### Atributos exigidos (validados por `runtime-role.ts:33-40`, `runtime-role.ts:120-127`, migration 5 e migration 4 hard-guard)
| Role | Atrributes obrigatórios | Atributos proibidos |
|---|---|---|
| `jp2_runtime` | LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOINHERIT, NOBYPASSRLS | rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolinherit |
| `jp2_commerce_definer` | NOLOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, INHERIT, NOBYPASSRLS | rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolinherit=false |

### Memberships exigidas (verificadas por migration 5 e `runtime-role.ts:129-150`)
- `jp2_commerce_definer` **MEMBER** de `jp2_runtime` → `GRANT jp2_runtime TO jp2_commerce_definer`
- `neondb_owner` **MEMBER** de `jp2_commerce_definer` → `GRANT jp2_commerce_definer TO neondb_owner`
- `jp2_runtime` **NÃO** pode ser MEMBER de `jp2_commerce_definer` (nenhuma grant de definer para runtime)

### Como fornecer a senha sem expô-la
- O valor `RUNTIME_DATABASE_PASSWORD` **ficará apenas no Render** (secret do blueprint, sem `sync: false` — ver seção 4) e nunca em logs, arquivos, commits ou chat.
- O SQL deve ser executado manualmente pelo Diretor **uma única vez** na Neon Console/SQL editor do novo projeto (via `neondb_owner`), **digitando** `<RUNTIME_DATABASE_PASSWORD>` como valor do secret do Render para substituir o placeholder — com o valor inserido em **uma sessão interativa**, nunca impresso nem gravado (sem `echo`, sem `-v password=` nas linhas de comando, sem arquivo de senha commitado).
- Alternativa mais segura: **não** passar senha em linha de comando ou variável de ambiente permanente; usar uma sessão interativa do terminal (digitando a senha no próprio editor/clipboard da sessão) e deletar o histórico imediatamente.
- **Nunca** registrar a senha real em: `render.yaml`, `RENDER_HOMOLOGACAO.md`, logs, `.env`, commits, chat ou documentação.

### Referências ao comando (uso futuro)
Único caminho de provisionamento de roles — `packages/database/test/support.ts:63-70` (mesmo padrão local, com `postgres` local como admin):
```sql
CREATE ROLE jp2_runtime LOGIN PASSWORD '<RUNTIME_DATABASE_PASSWORD>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
CREATE ROLE jp2_commerce_definer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS;
GRANT jp2_runtime TO jp2_commerce_definer;
GRANT jp2_commerce_definer TO <admin>;
```
⚠️ `RENDER_HOMOLOGACAO.md` §5 encoraja que este SQL nunca seja executado contra a **produção atual**. Qualquer execução deve ser voltada **exclusivamente** para o novo projeto.

## 3. Proteção de produção — mecanismos que validam a identidade do banco

### Camadas de validação (ordem de execução)

| Camada | Arquivo/função | Verificações |
|---|---|---|
| 1. Flags de bootstrap | `scripts/render/bootstrap.mjs:7-17` | `HOMOLOGACAO_MODE=true`, `HOMOLOGACAO_SEED=true`, `ENABLE_REAL_APPROVALS=false`, `SEED_DEV_USERS=false` — recusa qualquer outro valor (fail-closed) |
| 2. TLS verify-full | `bootstrap.mjs:19-22` + `shared.mjs:22-37` (`withDatabaseSsl`) | Exige `DATABASE_SSL=verify-full`; recusa `disable`/`require`/`no-verify`/valores desconhecidos |
| 3. URL offline | `packages/database/src/homologacao-preflight.ts:81-107` (`assertNeonTargetUrlIdentity`) | Hostname termina `.neon.tech`; **sem** `-pooler`; database igual `neondb`; admin `neondb_owner`; runtime `jp2_runtime`; `NEON_EXPECTED_HOST` obrigatório |
| 4. Identidade ao vivo admin+runtime | `homologacao-preflight.ts:151-180` (`assertNeonHomologacaoTarget`) | `SELECT current_database(), current_user` para ambos admin e runtime; database=`neondb`; admin=`neondb_owner`; runtime=`jp2_runtime`; TLS verify-full |
| 5. Advisory lock + roles | `bootstrap.mjs:57-61` + `packages/database/src/runtime-role.ts:70-118` (`ensureRuntimeRole`) | `pg_advisory_lock(841917231)` → `ensureRuntimeRole` (attributes de `jp2_runtime`/`jp2_commerce_definer` + memberships + 1 login runtime com TLS stream verificado) |
| 6. Dedicado/vazio | `homologacao-preflight.ts:495-510` (`assertDedicatedHomologacaoDatabase`) | Lê **schemas/tabelas/rotinas/tipos** (whitelist `public`, `jp2_commerce`); schema estranho → negação; banco **vazio** → `'empty'`; banco **não vazio** → schema completo + marcador HMAC + identidade sintética específica + auditoria identity-only; qualquer resíduo → negação |
| 7. Migrations | `bootstrap.mjs` linha 65 → `scripts/prisma-offline.mjs migrate deploy` | Roles-migration guards (migration 4: hard-guard de `jp2_runtime`; migration 5: hard-guard de definer + memberships) |
| 8. Marcador HMAC | `packages/database/src/homologacao-preflight.ts:513-534` (`initializeHomologacaoDatabaseMarker`) | Fingerprint HMAC vinculado à `AUTH_ENCRYPTION_KEY` (`homologacaoDatabaseFingerprint`, `src`) — após migrations, **antes** de qualquer seed |
| 9. Seeds | `bootstrap.mjs:69-71` → `seed.js` (base catalog, additive, recusa duplicatas) → `homologacao-seed.js` (sintéticos; recusa `SEED_DEV_USERS=true`, `ENABLE_REAL_APPROVALS=true`, senha dev) |
| 10. Runtime start (Render) | `scripts/render/start-api.mjs` | NODE_ENV=production; `SEED_DEV_USERS=false`; `ENABLE_REAL_APPROVALS=false`; DATABASE_SSL ∈ {require,no-verify,verify-full}; runtime URL derivada; **limpa/remove** DATABASE_URL, RUNTIME_DATABASE_PASSWORD, HOMOLOGACAO_MASTER_PASSWORD/TOTP, SEED_DEV_USERS da env |
| 11. CLI deploy gate (Render) | `scripts/render/preflight.mjs` (invocado antes do start da aplicação) | Verifica `verify-full` (produção → obrigatório), URL identity offline, admin/runtime com TLS stream (client-side) + `evaluateHomologacaoApproval` (`ready=true` exige schemaCreate + databaseConnect + databaseCreate + runtimeSafe + runtimeDatabaseConnect + definerSafe + runtimeAuthentication + TLS client-side de ambos) |
| 12. Recusa lista | `scripts/render/preflight.mjs:8-34` + `tls-approval.ts:42-54` (`evaluateHomologacaoApproval`) | Recusa se qualquer verificação quebra; runtime TLS inacessível → `runtimeAuthentication=false` → `ready=false` |

### Riscos de configuração incorreta
| Perigo | O que acontece atualmente | Quem detecta |
|---|---|---|
| `DATABASE_URL` aponta para a produção | URL offline válida (host ainda tem `ep-rough-boat-bm7g7ydr...`); **identidade** passa; `assertDedicatedHomologacaoDatabase` deve recusar banco **não vazio** (schema/identidade não homologação-only) — mas um banco **vazio** passaria em todas as camadas | **Risco real e estrutural** — as camadas verificam URL/identidade/schema, **não** a identidade do projeto Neon (nem do `.`-branch, nem de o projeto ser dedicado). O único discriminator real é ser Neon + hostname do `NEON_EXPECTED_HOST`; **o bootstrap não prova que o alvo é uma nova instância** |
| `NEON_EXPECTED_HOST` desatualizado (apontando para a produção) | `assertNeonTargetUrlIdentity` falha (hostname divergente) — não passa o bootstrap | **Sem falsa confiança** (fail-closed) |
| `NEON_EXPECTED_HOST` ausente | `assertNeonTargetUrlIdentity` lança erro — recusa | **Sem falsa confiança** (fail-closed) |
| `DATABASE_URL` para outro banco com mesmo host/`neondb` | **Nenhuma camada detecta que o alvo não é a homologação dedicada** — `assertDedicatedHomologacaoDatabase` só distingue vazio vs. homologação-completo-com-marcador | **Risco** (não há proteção contra desvio de projeto Neon) |
| `DATABASE_URL` errado (hostname diferente) | `assertNeonTargetUrlIdentity` lança erro — recusa | **Sem falsa confiança** (fail-closed) |
| `DATABASE_URL` com pooler | Recusado por URL offline | **Sem falsa confiança** (fail-closed) |
| `DATABASE_SSL` não verify-full (produção) | recusa em preflight + bootstrap | **Sem falsa confiança** (fail-closed) |
| `AUTH_ENCRYPTION_KEY` incorreta (marcador) | `assertDedicatedHomologacaoDatabase` falha no marcador; `initializeHomologacaoDatabaseMarker` recusa (schema parcial / resíduo) | **Sem falsa confiança** (fail-closed) |
| `RUNTIME_DATABASE_PASSWORD` trocada indevidamente | `ensureRuntimeRole` falha (login runtime inválido) — aborta antes de migrate/seed | **Sem falsa confiança** (fail-closed) |
| `DATABASE_URL`/senha vazada nos logs | `redact()` (`shared.mjs:67-78`) mascara DATABASE_URL, RUNTIME_DATABASE_URL, RUNTIME_DATABASE_PASSWORD, HOMOLOGACAO_MASTER_PASSWORD, AUTH_ENCRYPTION_KEY em stderr/erros | **Mascarado em erros** — nunca deve aparecer no log |

### Risco de produção-específica
**O bootstrap não verifica qual branch/projetio Neon está apontando o URL.** Um banco vazio na produção do projeto (ou um banco novo na produção) passará por todas as validações URL/identidade/identity/schema e rodará migrations + marcador + seed. **Mitigação única adequada**: nunca rodar o bootstrap contra a branch de produção do projeto atual. A identidade real do alvo é verificada **fora do código** (painel Neon) — o bootstrap é um mecanismo de recusa conservador, não uma prova de projeto dedicado.

## 4. Render — variáveis, literais vs secrets

### API (`jp2-homologacao-api`)
| Variável | Tipo | Bloco / valor |
|---|---|---|
| `NODE_VERSION` | literal (não secreto) | `22.14.0` |
| `NODE_ENV` | literal | `production` |
| `SKIP_INSTALL_DEPS` / `NPM_CONFIG_PRODUCTION` | literal | `true` / `false` |
| `PORT` | literal | `10000` |
| `PRISMA_OFFLINE_STRICT` | literal | `1` |
| `DATABASE_URL` | **secret** | `postgresql://neondb_owner:<senha>@<NEW_HOST>/neondb` (sync: false — **nunca em blueprint**) |
| `DATABASE_SSL` | literal | `verify-full` |
| `NEON_EXPECTED_HOST` | **literal, não secreto, TEM QUE SER ALTERADO** | `ep-rough-boat-bm7g7ydr.c-18.us-east-1.aws.neon.tech` → novo host (nunca incluir `-pooler`) |
| `RUNTIME_DATABASE_PASSWORD` | **secret** | `<RUNTIME_DATABASE_PASSWORD>` (sync: false) |
| `AUTH_ENCRYPTION_KEY` | **secret** (generateValue: true) | `generateValue: true` → Render gera (**não** definir valor manualmente) |
| `APP_ORIGINS` / `WEB_ORIGIN` | literal | `https://<new-web>.onrender.com` (a web deve ser confirmada pós-sync) |
| `TRUST_PROXY` | literal | `true` |
| `HOMOLOGACAO_MODE` | literal | `true` |
| `HOMOLOGACAO_SEED` | literal | `true` |
| `HOMOLOGACAO_MASTER_PASSWORD` | **secret** | sync: false (senha do master; 12–128 chars) |
| `SEED_DEV_USERS` | literal | `false` |
| `ENABLE_REAL_APPROVALS` | literal | `false` |
| `PAYMENT_RECONCILIATION_INTERVAL_MS` | literal | `0` |
| `STORAGE_DRIVER` / `STORAGE_LOCAL_DIR` | literal | `local` / `/tmp/jp2-homologacao-documents` |

### Web (`jp2-homologacao-web`)
| Variável | Tipo | Valor |
|---|---|---|
| `NODE_VERSION` / `NODE_ENV` / `PORT` | literal | `22.14.0` / `production` / `10000` |
| `SKIP_INSTALL_DEPS` / `NPM_CONFIG_PRODUCTION` | literal | `true` / `false` |
| `NEXT_TELEMETRY_DISABLED` | literal | `1` |
| `NEXT_PUBLIC_HOMOLOGACAO_MODE` | literal | `true` (público, sem segredo) |
| `API_PROXY_URL` | **secret-like** (de service) | fromService `jp2-homologacao-api`, `RENDER_EXTERNAL_URL` — nunca campo de banco |

### Blueprint / escopo de mudança (NÃO afeta produção)
- `render.yaml` referência `branch: arena/1f183844-jp2-ticket-eventos` (mesma branch).
- Não alterar `render.yaml` nesta etapa. A única edição necessária no blueprint: substituir `NEON_EXPECTED_HOST` pelo novo hostname (literal, sem segredos). **Nunca** commitar segredos no blueprint.
- Os segredos permanecem fora do blueprint (`sync: false` + `generateValue: true`).
- **Nunca** adicionar uma `databases:` section ao `render.yaml`.

## 5. Plano de execução — etapas independentes

### Etapa 0 — Gate de decisão do Diretor
- **Pré-condições**: a decisão de topology (novo projeto dedicado vs. outro alvo independente; branch/projeto); confirmar que produção nunca será tocada; a branch/branch drift `arena/...` intacta.
- **Ação**: o Diretor confirma texto em branco (ou por chamada específica). Nenhuma ação remota.
- **Evidência de sucesso**: autorização expressa escrita.
- **Interrupção**: qualquer recusa ou gatilho de risco.

### Etapa 1 — Criação do projeto Neon (manual — painel Neon)
- **Pré-condições**: Etapa 0 aprovada; nenhum provisionamento prévio; nenhuma branch da produção.
- **Ação**: no Neon Console, criar novo projeto Neon (região us-east-1, PG 18.7). Obter o novo host direto, admin `neondb_owner` e database `neondb` (defaults do Neon). Registrar o novo host + DB como `NEON_EXPECTED_HOST`.
- **Evidência de sucesso**: a URL do novo host + facility disponível via Neon console.
- **Interrupção**: recusa do Diretor ou ausência do novo alvo. Nenhum outro código é executado.

### Etapa 2 — Provisionamento de roles (SQL manual — Neon Console SQL Editor)
- **Pré-condições**: Etapa 1 concluída; o Diretor possui acesso Neon.
- **Ação**: o Diretor (via SQL editor, como `neondb_owner`) executa a SQL da seção 2, digitando o placeholder `<RUNTIME_DATABASE_PASSWORD>` como valor do secret do Render — **uma única edição, sem `echo`/log/commit`**.
- **Evidência de sucesso**: `SELECT rolname, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolinherit, rolbypassrls FROM pg_roles WHERE rolname IN ('jp2_runtime','jp2_commerce_definer')` retorna atributos corretos; `SELECT pg_has_role('jp2_commerce_definer','jp2_runtime','MEMBER'), pg_has_role('neondb_owner','jp2_commerce_definer','MEMBER')` retorna `t,t`; `SELECT count(*) FROM pg_roles WHERE rolname='jp2_commerce_definer'` = 1.
- **Interrupção**: falha em qualquer checagem → parar e não alterar nada; não contornar.

### Etapa 3 — Configuração Render (blueprint + secrets, sem segredos no chat)
- **Pré-condições**: Etapa 1 e 2 concluídas; valores registrados pelo Diretor (não neste documento).
- **Ação**:
  - `render.yaml`: alterar **apenas** `NEON_EXPECTED_HOST` pelo novo hostname (literal, não secreto).
  - Em serviços Render (API + Web): definir segredos `DATABASE_URL`, `RUNTIME_DATABASE_PASSWORD`, `AUTH_ENCRYPTION_KEY` (generateValue), `HOMOLOGACAO_MASTER_PASSWORD`. Definir `APP_ORIGINS`, `WEB_ORIGIN` (URL da web service pós-sync).
  - Confirmados todos os literais acima (`DATABASE_SSL=verify-full`, `HOMOLOGACAO_MODE=true`, `HOMOLOGACAO_SEED=true`, etc.).
- **Evidência de sucesso**: Dashboard render `jp2-homologacao-api` e `jp2-homologacao-web` com segredos definidos (sem valores expostos) e variáveis literais confirmadas.
- **Interrupção**: qualquer falta de valor → parar; não contornar segredos.

### Etapa 4 — Sync do Blueprint (manual — painel Render)
- **Pré-condições**: Etapa 3 concluída; autorização explícita do Diretor.
- **Ação**: Sync/Apply Blueprint `render.yaml` via painel Render.
- **Evidência de sucesso**: Render mostra os 2 serviços (API + Web) ativos; serviços `jp2-homologacao-api` e `jp2-homologacao-web` sem erros de env.
- **Interrupção**: qualquer erro de build/deploy → parar e relatar; não tentar novamente sem autorização.

### Etapa 5 — Start da aplicação (Render startCommand)
- **Pré-condições**: Etapa 4 bem-sucedida; autorização explícita do Diretor.
- **Ação** (Render startCommand): `node scripts/render/preflight.mjs && node scripts/render/start-api.mjs` — **sem** bootstrap, migração ou provisionamento no startup. O banco existente não passa pelo bootstrap Mission 2 (que recusa banco não vazio); ele permanece para bancos novos/espaços dedicados.
- **Evidência de sucesso**:
  - preflight.mjs report: `ready: true`, TLS client-side de ambos (admin+runtime) verificado
  - start-api.mjs: processo da API sobe (NODE_ENV=production; sem bootstrap, sem migração, sem seed)
- **Interrupção**: qualquer falha em `preflight.mjs` → interromper deploy.
- **Etapa 5b — Recuperação definitiva do MASTER_ADMIN (Mission 3)** — fora do start command, apenas após autorização explícita do Diretor:
  - Etapa A (migração): já concluída (`52515028562`); não re-executada. O workflow consolidado valida a presença das duas migrations (read-only).
  - Operação consolidada: `node scripts/render/homologacao-master-admin.mjs` (simulação read-only) → `--confirm` (após aprovação explícita do Diretor; aplica retiro do placeholder + provisionamento/reparo da identidade oficial em **uma única transação**, rollback total em qualquer falha) — ver §4.1 do RENDER_HOMOLOGACAO_MIGRATION.md
  - Workflow: [`.github/workflows/homologacao-master-admin.yml`](.github/workflows/homologacao-master-admin.yml) (`mode=dry-run` → `mode=confirm`, ambiente `homologacao-mission3`, exclusivos, sem chaining)
  - Resultado: identidade oficial (`HOMOLOGACAO_MASTER_EMAIL`) ACTIVE, master_global, MASTER_ADMIN, `must_change_password=true` (primeiro acesso — troca obrigatória), MFA/TOTP a enrollar no fluxo normal da aplicação

### Etapa 6 — Smoke tests e verificação
- **Pré-condições**: Etapa 5 concluída (start normal; migração/provisionamento concluídos pelo Diretor quando aplicável).
- **Ação**: via navegador (Web `jp2-homologacao-web.onrender.com`) + API health (`/api/v1/health`):
  - Login da identidade oficial (`HOMOLOGACAO_MASTER_EMAIL`) + enrollment/MFA TOTP (homologação sintética, não produção) — após a retirada do placeholder legado, a identidade legada não autentica mais
  - Smoke remoto: lista de tópicos/paineis de leitura (ex.: `/api/v1/events`/`/health`)
  - Logout/rotação de sessão
- **Evidência de sucesso**: 200 health; 200/401/403 conforme esperado; nenhuma tentativa de escrita real (toda mutação bloqueada por guardas de homologação)
- **Interrupção**: qualquer 4xx que não seja esperado ou qualquer mutação acidental → parar e relatar.

## 6. O que NÃO pode ser feito (restrições absolutas — reforçadas)

- Nenhuma DDL, migration, seed nesta etapa (Etapas 0-4 são gate/etapa manual only; migrations/provisionamento são uma operação manual separada, não o startup).
- Nenhuma criação/branch/projeto Neon (Etapa 1, manual) — não a partir desta auditoria.
- Nenhuma mudança em segredos, variáveis, ou serviços do Render (Etapa 3+) — operador manual.
- Nenhuma modificação em jp2_commerce_definer/jp2_runtime existentes (pré-existente; jamais alterar).
- Nenhuma migration, seed, ou build em produção; nenhum commit/push/merge/PR/deploy.
- PR #3 permanece aberto; nenhum merge.
- Nenhuma migration/seed sobre o projeto `jp2-homologacao-api`/`production`.
- Nenhuma chave real ou senha em logs, arquivos ou chat.

## 7. Evidências dos arquivos (referência rápida)

| Arquivo | Linhas-chave | Propósito |
|---|---|---|
| `packages/database/prisma/migrations/` | 8 dirs + lock | Inventário de migrations (§1) |
| `packages/database/src/homologacao-preflight.ts` | `assertNeonTargetUrlIdentity` (§3-4), `assertNeonHomologacaoTarget` (§3-5), `assertDedicatedHomologacaoDatabase` (§3-7), `initializeHomologacaoDatabaseMarker` (§3-8) | Verificação e isolamento |
| `packages/database/src/runtime-role.ts` | attr validation (§3-6), memberships (§2) | Verificação de roles |
| `packages/database/src/tls-approval.ts` | `evaluateHomologacaoApproval` | Gate de TLS client-side |
| `scripts/render/bootstrap.mjs` | FLAGS → TLS → Neon identity → lock → ensureRuntimeRole → preflight → migrate → marker → seeds → start | Fluxo do bootstrap |
| `scripts/render/preflight.mjs` | `evaluateHomologacaoApproval`, role check, TLS stream | Gate do Render start |
| `scripts/render/start-api.mjs` | NODE_ENV/SEED/ENABLE_REAL_APPROVALS/DATABASE_SSL guards, env clean | Runtime start |
| `scripts/render/shared.mjs` | `requiredEnv`, `redact`, `withDatabaseSsl`, `runtimeConnectionString` | Utils |
| `packages/database/test/support.ts` | `startTestDatabase()` (§2) | SQL de provisionamento de roles |
| `render.yaml` | envVars, buildCommand, startCommand, blueprint services | Render blueprint (§4) |
| `RENDER_HOMOLOGACAO.md` | Topologia, roles, variáveis, ordem do bootstrap, restrições | Guia |
