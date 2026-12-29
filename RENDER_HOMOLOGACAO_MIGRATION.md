# Homologação — migration controlada + MASTER_ADMIN (Mission 3)

Guia operacional da **Mission 3** — compatibilidade segura do banco Neon JP2
existente e provisionamento do MASTER_ADMIN sobre esse banco. Este documento
complementa [RENDER_HOMOLOGACAO.md](RENDER_HOMOLOGACAO.md), que cobre a
topologia Neon aprovada e o bootstrap de banco novo.

> **Estado da execução**: nenhuma migration, seed, bootstrap ou redeploy foi
> executado remoto. Este documento é a preparação local + a documentação dos
> comandos futuros. A execução remota exige a autorização explícita do Diretor.

## 1. Por que o banco existente é recusado pelo bootstrap

O bootstrap Mission 2 (`scripts/render/bootstrap.mjs`) valida o banco com
`assertDedicatedHomologacaoDatabase` **antes** de qualquer migration. Essa
preflight exige, na ordem:

1. Schema completo, idêntico ao inventário do repositório (todos os objetos
   — tabelas, views, rotinas — devem existir com a identidade esperada);
2. Histórico de migrações completo e oficial (todas as 17 migrações aplicadas,
   checksums exatos, nenhuma incompleta nem rolled-back);
3. Apenas resíduos de homologação — o preflight rejeita qualquer usuário,
   organizador, evento ou auditoria real;
4. Marcador HMAC correspondente.

O banco Neon existente **não satisfaz** nenhuma dessas exigências: possui 15
migrações aplicadas e 2 pendentes (`20261228000000_must_change_password`,
`20261229000000_change_password_function`), tem schema parcial, dados reais e
(opcionalmente) já provisionado pelo Mission 2 com marcador — todas essas
as condições geram rejeição. O fluxo de migration do bootstrap (etapa 8)
**nunca alcança o banco existente**.

## 2. Os três estados do banco (E1)

O bootstrap (`scripts/render/bootstrap.mjs`) agora inspeciona o banco
existente via `analyzeMigrationState` (read-only) antes do preflight dedicado:

| Estado | Definição | Diagnóstico registrado | Ação correta |
|---|---|---|---|
| **A — vazio** | Sem schema de aplicação | Legacy bootstrap (Mission 2) | `homologacao-bootstrap` (unchanged) |
| **B — compatível** | Histórico oficial, pendente apenas migrações conhecidas, schema pre-estado compatível | Mensagem explicita + aponta para `homologacao-migrate` | `homologacao-migrate` + `homologacao-provision` (one-shot, idempotente) |
| **already_current + dedicado** | Schema completo, marker verificado | Dedicated check (Mission 2) | Mission 2 bootstrap (unchanged) |
| **C — recusado** | Histórico desconhecido/incompleto/divergente, schema incompatível, pendente desconhecido, ou existing-current + dados reais | Dedicated bootstrap error (Mission 2, inalterado) | Bloqueado — Diretor |

A discriminação é feita **antes** do lock/migration. O Mission 2 permanece
intacto para bancos novos; o C-class nunca chega ao fluxo de migration, porque
o preflight dedicado recusa qualquer estado que não seja A.

## 3. O fluxo de migration controlada (`scripts/render/homologacao-migrate.mjs`)

```bash
node scripts/render/homologacao-migrate.mjs
```

Ordem de execução (`homologacao-migration.ts`):

1. **Flags fail-closed** — `HOMOLOGACAO_MODE=true`, `ENABLE_REAL_APPROVALS=false`, `SEED_DEV_USERS≠true`, `NODE_ENV=production|RENDER`.
2. **`DATABASE_SSL=verify-full`** — exigido sem exceção.
3. **Identidade Neon** — `assertNeonTargetUrlIdentity` (offline) + `assertNeonHomologacaoTarget` (live): hostname direto aprovado, `neondb`, `neondb_owner`, runtime `jp2_runtime`, identidade real via `SELECT current_database(), current_user`.
4. **Análise do estado** (read-only) — `analyzeMigrationState`:
   - Lê `_prisma_migrations` e valida: migrations oficiais, completas, não roll-backed, checksum sha256 do `migration.sql`, e applied migrations formam um prefixo contíguo da ordem oficial.
   - Lê objetos de schema (tabelas/views/rotinas) e exige que correspondam ao **pre-estado** (inventário completo, menos o efeito das migrações pendentes).
   - Vereditos: `empty` (rejeitado com mensagem — usar o bootstrap Mission 2), `already_current` (não faz nada), `pending_compatible`, `rejected` (mensagem com a razão exata).
5. **Impact validation** — o efeito esperado de cada migração pendente deve estar **ausente** (coluna `must_change_password` não existe em `users`; função `jp2_commerce.jp2_change_password(uuid,text)` não existe). Migrações pendentes sem impacto declarado são rejeitadas.
6. **Apply** — `prisma migrate deploy` (offline via `scripts/prisma-offline.mjs`), aplicado **somente às migrações pendentes**. Nenhuma história é forjada; migrações concluídas nunca são reaplicadas.
7. **Verificação pós-apply** (`verifyAppliedMigrations`) — histórico re-lido (linhas pendentes presentes, completas, checksum exato); efeito verificado:
   - `must_change_password` — coluna presente em `users`;
   - `jp2_change_password` — função com identidade `p_user_id uuid, p_password_hash text`, `SECURITY DEFINER`, re-derivação de identidade via `jp2_current_user_id`, validação Argon2id, revogação de sessão, EXECUTE `jp2_runtime` apenas (REVOKE FROM PUBLIC verificado).
   - Inventário completo em schema (tabelas, views, rotinas) — zero drift.
8. **Report** — status, migrações pendentes, applied (nunca senhas, conn strings ou hashes).

### Migrações pendentes declaradas

| Migração | Efeito |
|---|---|
| `20261228000000_must_change_password` | `users.must_change_password BOOLEAN NOT NULL DEFAULT false` |
| `20261229000000_change_password_function` | `jp2_commerce.jp2_change_password(uuid,text)` SECURITY DEFINER, RLS identity, Argon2id, revoke sessions, EXECUTE `jp2_runtime` only |

Migrações pendentes **sem** entrada no `knownPendingMigrations` (`homologacao-migration.ts`) são rejeitadas por design — o impacto deve ser declarado e validado antes de qualquer aplicação.

## 4. O fluxo de provisioning do MASTER_ADMIN (`scripts/render/homologacao-provision.mjs`)

```bash
node scripts/render/homologacao-provision.mjs
```

One-shot, idempotente, identidade-only. **Requer a migration controlada concluída primeiro** (checa a coluna `must_change_password`).

### Comportamento

- Cria/atualiza **exatamente** o usuário `master_global` (`HOMOLOGACAO_MASTER_EMAIL`/`NAME`/`PASSWORD`, todos obrigatórios — sem fallback de placeholder);
- Senhas: 12–128 caracteres, nunca a senha de dev local; hash **Argon2id** (mesmos parâmetros do seed);
- Sessões/MFA antigas são revogadas quando a credential ou o status muda; `mfaEnabled=false` e `mustChangePassword=true` **no create e em mudanças de credential**;
- Role `master_global` com `organizerId=null`; sem grants de outros roles globais — conflito ⇒ **abort with nothing written**;
- Auditoria — `identity.admin.provisioned` (criação/grant) ou `identity.admin.credential_changed` (credential/status change), com antes/depois e contagens de sessões/MFA revogadas;
- Legacy placeholder `master@masterplay.local` — **nunca deletado, nunca retirado**, registro e histórico preservados; se ainda estiver vivo (ACTIVE, sessions/grants/MFA ativos) ⇒ **abort sem nenhuma mudança**; se estiver retirado ⇒ preservado e o fluxo continua com a identidade env;
- Idempotência: identidade já provisionada ⇒ `status=unchanged`, nenhuma escrita, nenhuma nova auditoria;
- Nenhum evento, organizador, venue, contrato, synthetic user, order, payment, ticket ou other tenant rows são criados ou alterados;
- Todas as escritas (usuário, role, auditoria, revogação) são **uma transação** — rollback total em qualquer erro;
- Nenhum segredo é logado ou impresso.

### Contrato de saídas

```json
{
  "status": "created|updated|unchanged",
  "userId": "<uuid>",
  "changedFields": ["password","reactivated","sessions_revoked","role_granted", ...],
  "sessionsRevoked": 0,
  "mfaRevoked": 0,
  "auditWritten": true
}
```

## 5. Arquitetura de execução — quatro estágios (E5)

```text
1. build            →  corepack pnpm --filter @jp2/api... run build
2. migrations       →  node scripts/render/homologacao-migrate.mjs   (one-shot, idempotente)
3. provisioning     →  node scripts/render/homologacao-provision.mjs  (one-shot, idempotente)
4. API startup      →  node scripts/render/preflight.mjs && node scripts/render/start-api.mjs
```

- **A API normal NÃO roda migration nem provisioning** — esses comandos são
  independentes e documentados; o startup normal (preflight + start-api) não
  reaplica provisioning.
- O bootstrap Mission 2 (`scripts/render/bootstrap.mjs`) permanece como o caminho
  para **bancos novos/espaços dedicados**; para o banco existente ele agora
  emite o diagnóstico E1 com uma mensagem explícita apontando para os comandos
  Mission 3.
- Nenhum desses comandos executa SQL manual nem altera dados; nenhum deles
  roda seed nem marcador HMAC.

## 6. Configuração Render futura (proposta para o Diretor — NÃO aplicada)

```yaml
# NÃO APLICAR sem a autorização do Diretor.
services:
  - type: web
    name: jp2-homologacao-api
    runtime: node
    plan: free
    buildCommand: corepack pnpm --filter @jp2/api... run build
    # Fase 4 — start normal (NÃO roda migrations/provisioning):
    startCommand: node scripts/render/preflight.mjs && node scripts/render/start-api.mjs
    preDeployCommand: node scripts/render/homologacao-migrate.mjs && node scripts/render/homologacao-provision.mjs
    envVars: [ ...env do render.yaml atual (sem mudanças)... ]
```

Quatro estágios independentes:

1. **build** — build padrão (inalterado);
2. **migrations** — uma única execução do comando de migration; idempotente
   (`already_current` ⇒ no-op); pode ser executada manualmente via shell do
   serviço Render;
3. **provisioning** — uma única execução do comando de provisioning;
   idempotente (`unchanged` ⇒ no-op);
4. **API startup** — Fly/Render web service com start comando de normal start.

A distribuição da execução pode ser: (a) `preDeployCommand` para os
estágios 2+3 (recomendado, uma vez), (b) Render shell/CLI manual, (c) GitHub
Actions com env secrets. Qualquer forma exige a autorização do Diretor e a
criação das variáveis de ambiente (`DATABASE_URL`, `RUNTIME_DATABASE_PASSWORD`,
`HOMOLOGACAO_MASTER_EMAIL`, `HOMOLOGACAO_MASTER_NAME`, `HOMOLOGACAO_MASTER_PASSWORD`,
`NEON_EXPECTED_HOST`, `AUTH_ENCRYPTION_KEY`, `DATABASE_SSL=verify-full`,
`HOMOLOGACAO_MODE=true`, `ENABLE_REAL_APPROVALS=false`, `SEED_DEV_USERS=false`).

## 7. Segurança e dados

- Nenhuma migration, seed, bootstrap ou provisioning é feito contra outro banco.
- Histórico de migrações nunca é editado para forjar sucesso: a verificação
  pós-apply lê `_prisma_migrations` e valida (finished, checksum) do lado
  da base, nunca a partir do arquivo.
- Segredos nunca são logados nem copiados para documentos (a saída dos comandos
  carrega apenas status/ids/contagens).
- RLS, MFA, auth e anti-bypass permanecem intactos — provisioning não altera
  política, login, MFA, rate limit nem permissões.
- Nada é deletado, truncado, recriado ou substituído: apenas schema additive
  e mudanças de identidade (com defaults seguros).

## 8. Estado final da validação

Itens não comprovados (e portanto não afirmados):

- Execução real dos comandos Mission 3 contra o endpoint Neon real (exige
  autorização do Diretor);
- Efeito das duas migrações contra o banco existente (validado localmente
  contra banco embedded);
- Provisioning do MASTER_ADMIN na homologação real (exige autorização do
  Diretor);
- Configuração Render completa (exige a sync do blueprint).
