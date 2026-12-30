# Homologação — migration controlada + MASTER_ADMIN (Mission 3)

Guia operacional da **Mission 3** — compatibilidade segura do banco Neon JP2
existente e provisionamento do MASTER_ADMIN sobre esse banco. Este documento
complementa [RENDER_HOMOLOGACAO.md](RENDER_HOMOLOGACAO.md), que cobre a
topologia Neon aprovada e o bootstrap de banco novo.

> **Estado da execução**: nenhuma migration, seed, bootstrap, provisionamento ou
> redeploy foi executado remoto — nem pelo workflow (Etapa A/B), nem por outra
> via. Este documento é a preparação local + a documentação dos comandos futuros.
> A execução remota exige a autorização explícita do Diretor.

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

1. **Flags fail-closed** — `HOMOLOGACAO_MODE=true`, `ENABLE_REAL_APPROVALS=false`, `SEED_DEV_USERS` ausente ou `false` (qualquer outro valor — `1`, `TRUE`, `yes`, `on` — aborta), `NODE_ENV=production|RENDER`.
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

> **Nota (Mission 3 — consolidado)**: este provisionador permanece como a
> primitiva interna e como CLI independente (Etapa B). O caminho recomendado e
> definitivo é a operação consolidada do §4.1 (Retirement + Provisioning), que
> reutiliza esta biblioteca e adiciona o retiro do placeholder em **uma única
> transação** — `homologacao-master-admin.mjs` / workflow `homologacao-master-admin.yml`.

```bash
node scripts/render/homologacao-provision.mjs
```

One-shot, idempotente, identidade-only. **Requer a migration controlada concluída primeiro** — antes de qualquer escrita, o fluxo verifica:

1. as duas migrations oficiais aplicadas no `_prisma_migrations` (registros, completas, checksums exatos);
2. a coluna `users.must_change_password`;
3. a função `jp2_commerce.jp2_change_password(uuid,text)` com identidade exata, `SECURITY DEFINER`, RLS-derived identity (`jp2_current_user_id`), validação Argon2id, revogação de sessões, `REVOKE FROM PUBLIC` e concessão a `jp2_runtime`.

Qualquer falha aborta sem modificar usuário, role, sessões, MFA ou auditoria.

### Comportamento (fluxo normal — `provisionMissionAdmin`)

- Cria/atualiza **exatamente** o usuário `master_global` (`HOMOLOGACAO_MASTER_EMAIL`/`NAME`/`PASSWORD`, todos obrigatórios — sem fallback de placeholder);
- Senhas: 12–128 caracteres, nunca a senha de dev local; hash **Argon2id** (mesmos parâmetros do seed);
- **A senha inicial do Render só é usada na aplicação inicial da credencial** — na criação, enquanto a troca obrigatória não foi concluída (`mustChangePassword=true`), ou enquanto a identidade não tem credencial utilizável (`passwordHash=null`). **Nunca** quando a troca obrigatória foi concluída (`mustChangePassword=false`) — a senha definitiva escolhida pelo Diretor **não é restaurada, redefinida ou revogada** por este fluxo;
- **Sessões e MFA nunca são revogadas** pelo fluxo normal;
- Role `master_global` com `organizerId=null`; sem grants de outros roles globais — conflito ⇒ **abort with nothing written**;
- Auditoria — `identity.admin.provisioned`, com antes/depois;
- Legacy placeholder `master@masterplay.local` — **nunca deletado, nunca retirado**, registro e histórico preservados; se ainda estiver vivo (ACTIVE, sessions/grants/MFA ativos) ⇒ **abort sem nenhuma mudança**; se estiver retirado ⇒ preservado e o fluxo continua com a identidade env;
- Idempotência: identidade já provisionada ⇒ `status=unchanged`, nenhuma escrita, nenhuma nova auditoria;
- Nenhum evento, organizador, venue, contrato, synthetic user, order, payment, ticket ou other tenant rows são criados ou alterados;
- Todas as escritas (usuário, role, auditoria) são **uma transação** — rollback total em qualquer erro;
- Nenhum segredo é logado ou impresso.

### Rotação de credencial explícita (`rotateMissionCredential`)

A rotação de senha — a **única** rotação de credencial — existe como mecanismo explícito, separado e auditável:

```ts
await rotateMissionCredential({
  adminUrl, email, name, password: <nova senha>,
  allowCredentialRotation: true,   // opt-in explícito — sem isso a função aborta
});
```

Propriedades:

- **Explicita** — sem `allowCredentialRotation: true`, a função aborta com erro;
- **Auditada** — ação `identity.admin.credential_rotated` com antes/depois;
- **Revoga** sessões e MFA da identidade (a credencial antiga deixa de valer);
- Mantém a identidade ACTIVE, força `mustChangePassword=true` (o Diretor muda a senha imediatamente) e `mfaEnabled=false`;
- Nenhum evento, organizador, venue, contrato ou row de tenant é criado ou alterado;
- Nenhum segredo é logado ou impresso.

O fluxo normal (`homologacao-provision.mjs`) **nunca** executa rotação: o run one-shot do deploy é o fluxo normal. A rotação é uma decisão deliberada e auditada do Diretor, executada por um operador — não por inércia nem por flag acidental.

### Contrato de saídas

```json
{
  "status": "created|updated|unchanged",
  "userId": "<uuid>",
  "changedFields": ["created","password","identity","reactivated","role_granted","sessions_revoked","mfa_revoked", ...],
  "sessionsRevoked": 0,
  "mfaRevoked": 0,
  "auditWritten": true,
  "credentialRotated": false
}
```

No fluxo normal, `sessionsRevoked`/`mfaRevoked` são sempre `0` — o fluxo normal
não revoga nada. `credentialRotated` é `true` somente no caminho de rotação explícito.


## 4.1 Retirada operacional do placeholder legado (Mission 3 — bloqueio da Etapa B)

**Contexto**: workflow run `52515028562` — **Etapa A (migração) SUCCESS**, **Etapa B (provisionamento) FAILURE** com o erro exato:

```text
Legacy homologação placeholder is still live (status: ACTIVE, active sessions: 0, active role grants: 1, active MFA enrollments: 0).
```

**Causa e origem**: o placeholder `master@masterplay.local` foi criado pelo seed Mission 2 quando `HOMOLOGACAO_MASTER_EMAIL` **não** estava definido no ambiente (`homologacaoMasterEmail()` retorna o placeholder legado como fallback, e o seed o cria como `master_global` ACTIVE). O fluxo Mission 3 (Etapa A: migração; Etapa B: provisionamento) **nunca reexecuta o seed** — ele aplica apenas as duas migrações pendentes (Etapa A) e provisiona a identidade oficial env-configurada (Etapa B). Como o placeholder continua ACTIVE com um grant, a Etapa B aborta por design — o provisionamento nunca revoga ou retira uma identidade antiga por inércia.

Reexecutar o seed Mission 2 **não** é o remédio correto: o seed é dedicado a bancos novos, escreve tenant data (organizador, evento, contrato sintéticos), e não é um repair de identidade.

A recuperação definitiva do MASTER_ADMIN — retiro do placeholder legado +
provisionamento/reparo da identidade oficial — é feita por uma **única
operação** (um workflow, uma CLI, uma transação):

**Workflow** — [`.github/workflows/homologacao-master-admin.yml`](.github/workflows/homologacao-master-admin.yml):

```yaml
on:
  workflow_dispatch:
    inputs:
      mode:
        type: choice        # dry-run | confirm — EXCLUSIVO
        required: true
        options: ['dry-run', 'confirm']
      reason:
        type: string        # obrigatório para auditoria
        required: true
```

- Dois jobs exclusivos (`simulacao-dry-run` e `operacao-confirm`), ambos em
  `environment: homologacao-mission3` (aprovação exigida antes de qualquer
  escrita — nenhum job tem `needs` nem chaining automático);
- `mode=dry-run` executa `node scripts/render/homologacao-master-admin.mjs`
  (simulação read-only — relatório, zero escrita);
- `mode=confirm` executa `node scripts/render/homologacao-master-admin.mjs --confirm`
  (aplica a operação completa — EXCLUSIVAMENTE com este modo, decisão
  explícita do Diretor, jamais automática após o dry-run);
- Secrets/variáveis: exatamente os seis do ambiente protegido
  (`DATABASE_URL`, `RUNTIME_DATABASE_PASSWORD`, `HOMOLOGACAO_MASTER_EMAIL`,
  `HOMOLOGACAO_MASTER_NAME`, `HOMOLOGACAO_MASTER_PASSWORD`, `NEON_EXPECTED_HOST`);
  build/install não recebem segredos;
- Nenhum input escolhe alvo — a CLI valida exclusivamente o placeholder
  legado (retiro) e a identidade env-configurada (provisionamento);
- Migrations **não** são re-aplicadas — a operação valida que as duas
  migrations já estão aplicadas (read-only) e aborta se divergente.

**CLI manual** (mesma semântica, mesma ação, sem workflow):

```bash
# 1. Dry-run — simulação read-only, sem escrita (padrão seguro)
node scripts/render/homologacao-master-admin.mjs

# 2. Autorização explícita do Diretor — aplicação completa
node scripts/render/homologacao-master-admin.mjs --confirm
```

Env exigido (fail-closed): `HOMOLOGACAO_MODE=true`, `ENABLE_REAL_APPROVALS=false`,
`SEED_DEV_USERS` ausente/`false`, `NODE_ENV=production` ou `RENDER=true`,
`DATABASE_SSL=verify-full`, `NEON_EXPECTED_HOST`, `DATABASE_URL`,
`RUNTIME_DATABASE_PASSWORD`, `HOMOLOGACAO_MASTER_EMAIL` (deve ser uma identidade
**distinta** do placeholder), `HOMOLOGACAO_MASTER_NAME`, `HOMOLOGACAO_MASTER_PASSWORD`.

> O workflow de retirada legado (`homologacao-retire-legacy.yml`) foi
> **substituído** pelo workflow consolidado acima — a operação entrega retiro +
> provisionamento em uma única ação, com rollback atômico. O CLI de retirada
> (`homologacao-retire-legacy.mjs`) permanece como referência manual de
> manutenção (alvo e garantias idênticos ao §4.1; não é o caminho padrão).

### Semântica da operação consolidada (uma transação)

- **Rollback atômico**: a retirada do placeholder legado e o provisionamento
  da identidade oficial ocorrem em **uma única transação** — qualquer falha em
  qualquer etapa (validação, retire, provision, audit) aplica rollback total;
  nada é parcialmente aplicado.
- **Retirada** (idêntica ao PR #14): strict target = o placeholder legado
  (`master@masterplay.local`); sessões/MFA abortam sem escrita; grants ativos
  devem provar pertencer ao placeholder; `status` → `PENDING_VERIFICATION`;
  record preservado (email/nome/password_hash/mfa_enabled/last_login_at/created_at
  e todo o resto byte-idênticos) — exceto `updated_at`, que o trigger de banco
  `set_updated_at` (BEFORE UPDATE em `users`) necessariamente re-estampa com
  `now()` em qualquer mudança de status (mesmo comportamento de toda transição
  de status neste sistema); auditoria `identity.admin.legacy_placeholder_retired`
  com `before`/`after`; idempotente (re-run é no-op limpo).
- **Provisionamento/reparo** (idêntico à Etapa B): identidade oficial (env),
  `master_global` GLOBAL organizer-less, `ACTIVE`, `mfa_enabled` preservado,
  credential inicial apenas enquanto a troca obrigatória de senha **não** foi
  concluída (nunca re-aplicada após a troca), grant `master_global` criado
  quando ausente, `must_change_password=true` inicial (primeiro acesso),
  auditoria `identity.admin.provisioned`. Re-run idempotente: se identidade,
  grant e status já estão corretos, zero mudanças.
- **Nenhum tenant, evento, organizador, order, payment, ticket, crm ou outro
  usuário** é tocado; **nenhuma credencial** além da senha inicial do diretor
  é alterada; **nenhum TOTP** é configurado (o diretor enrolla o MFA no fluxo
  normal da aplicação).
- Nenhum `SELECT`, `UPDATE`, `DELETE` ou `INSERT` manual fora destes comandos;
  migrations nunca re-executadas.

### Semântica da retirada

- Identidade estrita — o alvo é **sempre** o placeholder legado
  (`master@masterplay.local`, trim + lowercase). Alvo explícito que não
  normalize para ele aborta com **zero** mudanças. A identidade oficial
  env-configurada nunca é alvo, nunca é revogada, nunca é deletada.
- Preflight read-only **+ modo dry-run padrão** (`--confirm` é obrigatório para aplicar): erro (abort, sem escrita) se:
  - houver **sessão ativa** (`user_roles`/`sessions`/`mfa_enrollments` ativos);
  - houver **MFA ativo** (`mfa_enrollments` com `revoked_at` nulo);
  - existir **any** grant ativo com role/scope inesperado (não `master_global`,
    não `GLOBAL`, ou com `organizer_id` não nulo).
- Toda regra é **revalidada dentro da transação única** — rollback total em
  qualquer erro; nada é parcialmente aplicado.
- Revoga **apenas** os grants que provam pertencer ao placeholder (o ativo
  `master_global` GLOBAL/organizer-less), marcando `revoked_at`/`revoked_by`
  com o id do placeholder — sem deletar o grant nem a linha.
- `status` → `PENDING_VERIFICATION`. **Nenhum outro campo é alterado** —
  email, nome, `password_hash`, `mfa_enabled`, `must_change_password`,
  `last_login_at`, `created_at` e a sessão de nenhum outro usuário permanecem
  byte-idênticos. **Exceção documentada**: `updated_at` é re-estampado com
  `now()` pelo trigger de banco `set_updated_at` (BEFORE UPDATE em `users`)
  sempre que o status muda — comportamento do banco, impossível de evitar
  sem desabilitar triggers (proibido); o relatório `changedFields` inclui
  `updated_at` nesse caso.
- Auditoria: `identity.admin.legacy_placeholder_retired` com `before`/`after`,
  `entity_type=user`, `entity_id`/`actor_user_id` = id do placeholder. **Nada é deletado** — o histórico
  pré-existente é preservado e a nova auditoria é acrescentada.
- Idempotente: re-run sobre placeholder já retirado é no-op (`unchanged`, zero
  escrita, zero auditoria nova).
- Absente: placeholder inexistente → `absent`, zero escrita (nunca falha).

### Contrato de saídas (JSON)

**CLI consolidada** (`homologacao-master-admin.mjs` — caminho padrão, simulação e
`--confirm`): o relatório tem a identidade oficial em `target.email` e os dois
lados da operação — retiro do placeholder e provisionamento/reparo da identidade
oficial — em `target.legacyRetirement` e `target.masterIdentity`. O campo
`auditWritten` é o agregado dos dois lados; `notes` são notas legíveis para o
operador (nunca credenciais).

```json
{
  "dryRun": true,
  "target": {
    "email": "contato@masterplayx.com.br",
    "legacyRetirement": {
      "status": "retired | unchanged | absent",
      "userId": "<uuid> | null",
      "dryRun": true,
      "grantsRevoked": 1,
      "revokedGrants": [{ "id": "<uuid>", "roleCode": "master_global", "scope": "GLOBAL", "organizerId": null }],
      "auditWritten": false,
      "changedFields": ["role_grants_revoked", "status", "updated_at"],
      "note": "<string>"
    },
    "masterIdentity": {
      "status": "created | updated | unchanged",
      "userId": "<uuid> | null",
      "changedFields": ["created", "password", "identity", "reactivated", "role_granted"],
      "sessionsRevoked": 0,
      "mfaRevoked": 0,
      "auditWritten": false,
      "credentialRotated": false,
      "dryRun": true
    }
  },
  "auditWritten": false,
  "notes": ["<string>"]
}
```

Os statuses são **independentes do modo** — o modo só determina o significado
(plano vs. aplicado) e o agregado `dryRun`:

- `legacyRetirement.status`:
  - `absent` — o placeholder não existe; zero escrita em ambos os modos.
  - `unchanged` — o placeholder já está retirado (PENDING_VERIFICATION, sem
    sessions/grants/MFA ativos); zero escrita em ambos os modos.
  - `retired` — em dry-run é o **plano** da retirada; em confirm é a retirada
    aplicada (zero escrita quando o placeholder já estava retirado).
- `masterIdentity.status`:
  - `created` — em dry-run é o **plano** da criação; em confirm é a criação
    aplicada (`userId` presente após `created`).
  - `updated` — em dry-run é o **plano** do reparo; em confirm é o reparo
    aplicado (`userId` presente).
  - `unchanged` — a identidade já está provisionada exatamente
    (dry-run e confirm; `userId` presente, `changedFields: []`).

**Dry-run**: `dryRun: true` e `auditWritten: false` (agregado e lado a lado).
Em dry-run, `masterIdentity.userId` é `<uuid>` quando a identidade existe ou
`null` quando será criada.

**Confirm — execução com qualquer efeito**: `legacyRetirement.status` é `retired`
ou `unchanged`; `masterIdentity.status` é `created` ou `updated`; `dryRun: false`
e `auditWritten: true` quando houve efeitos (o agregado reflete qualquer auditoria
escrita dos dois lados).

**Confirm — confirmacao / no-op completo** (ambos os lados já corretos —
idempotencia): `legacyRetirement.status` reproduz o estado real — `unchanged`
se o placeholder já está retirado, `absent` se o placeholder não existe (em
confirmacao repetida, `absent` é preservado — nenhuma retirada é re-simulada);
`masterIdentity.status` é `unchanged` com `userId` presente e `changedFields: []`;
`dryRun: false` e `auditWritten: false` em ambos os lados e agregado.

`masterIdentity` nunca reporta `absent` — a identidade oficial é sempre criada,
reparada ou confirmada inalterada pela operação.

**CLI standalone de retirada** (`homologacao-retire-legacy.mjs` — referência
manual de manutenção): o relatório tem o shape simples abaixo (sem os dados da
identidade oficial — a operação consolidada reutiliza esta biblioteca):

```json
{
  "target": "legacy placeholder (master@masterplay.local)",
  "status": "retired | unchanged | absent",
  "userId": "<uuid> | null",
  "dryRun": true,
  "grantsRevoked": 0,
  "revokedGrants": [{ "id": "<uuid>", "roleCode": "master_global", "scope": "GLOBAL", "organizerId": null }],
  "auditWritten": false,
  "changedFields": ["role_grants_revoked", "status", "updated_at"],
  "note": "<string>"
}
```

### Sequência operacional (manual, após autorização do Diretor)

Via workflow consolidado (recomendado — motivo registrado em cada execução):

1. Etapa A (migração) — já concluída (`52515028562`); não re-executada (o
   workflow consolidado valida a presença das duas migrations, read-only).
2. Dry-run (`mode=dry-run`, ambiente `homologacao-mission3`) — conferir o
   relatório: estado do placeholder legado, plano de reparo/provisionamento da
   identidade oficial. Zero escrita.
3. Confirm (`mode=confirm`, **dispatch separado**, mesmo ambiente protegido,
   motivo registrado) — retiro + provisionamento aplicados em uma única
   transação (rollback total em qualquer falha).
   O dry-run **nunca** dispara o confirm automaticamente; são dispatches
   distintos, ambos exigindo aprovação no ambiente.
4. A identidade oficial (`contato@masterplayx.com.br`) é autenticada no painel
   administrativo pelo fluxo normal: login → troca obrigatória da senha inicial
   → enrollment/MFA TOTP (fluxo normal da aplicação) → painel MASTER_ADMIN.

Manual (mesma semântica):

```bash
# 1-2. Dry-run — relatorio, zero escrita
node scripts/render/homologacao-master-admin.mjs

# 3. Confirm — aplicação completa (retiro + provisionamento)
node scripts/render/homologacao-master-admin.mjs --confirm
```

**Nunca** executar o confirm sem que o dry-run tenha sido satisfeito; **nunca**
auto-acionar o confirm após o dry-run (o workflow impede — os jobs são
exclusivos por `if` e não têm `needs`); **nunca** fora do fluxo/CLI acima —
sem `SELECT`, `UPDATE`, `DELETE` ou `INSERT` manual no banco. O workflow
consolidado **não** modifica o workflow principal (`homologacao-controlled-flow.yml`)
e **não** forma parte do normal de inicialização da API.

### Propriedades de segurança

- Nenhuma alteração em RLS, RBAC, permissões, MFA, sessões ou logs de auditoria
  de outros usuários.
- Nenhum evento, organizador, venue, contrato, order, payment, ticket ou dado
  de tenant é criado, alterado ou deletado.
- A credencial da identidade oficial é preservada conforme a regra exata do
  provisionamento: a senha inicial do segredo protegido é (re)aplicada **apenas
  enquanto a troca obrigatória de senha não foi concluída** — identidade ainda
  inexistente, sem hash utilizável (`passwordHash = null`), ou
  `mustChangePassword = true` — e apenas quando a senha configurada não casa com
  o hash existente. **Uma vez concluída a troca obrigatória** (hash definitivo
  definido, `mustChangePassword = false`), a credencial definitiva do Diretor
  nunca é tocada — nunca re-aplicada, restaurada ou redefinida. O e-mail/nome/
  status/grant da identidade oficial são reparados normalmente (identidade,
  reactivation, role_grant). O placeholder nunca era uma segunda via para a
  identidade oficial; a operação nunca toca nenhuma outra identidade.
- O comando não executa migrations, não faz seed, não verifica ou remove a
  marcador HMAC, não dispara deploy.


## 5. Arquitetura de execução — estágios (E5)

```text
1. build            →  corepack pnpm --filter @jp2/api... run build
2. migração         →  (Etapa A — já concluída via workflow principal; não re-executada)
3. operação consolidada (Mission 3) →  node scripts/render/homologacao-master-admin.mjs
                    (retiro do placeholder legado + provisionamento/reparo da
                    identidade oficial em uma única transação, one-shot idempotente,
                    rollback total em qualquer falha)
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

## 6. Configuração Render futura — plano Free, preservando o build atual (NÃO aplicada)

Este documento **não altera** `render.yaml`. Ele documenta uma proposta futura,
usada apenas após a autorização expressa do Diretor, respeitando a infraestrutura
existente.

### 6.1 Restrições do plano Free — o que NÃO existe

O blueprint atual (`render.yaml`) usa `plan: free` para os dois web services.
No plano Free do Render **não é possível**:

- `preDeployCommand` — não suportado no plano Free;
- shell/terminal no serviço web — não disponível no plano Free;
- disco persistente de serviço.

Portanto **não é correto** propor migration/provisioning via `preDeployCommand`
nem assumir uma shell de serviço. Essa proposta era indevida na revisão da
Missão 3 e foi removida.

### 6.2 Fluxo operacional implementado — GitHub Actions (`workflow_dispatch`)

O fluxo operacional manual existe como arquivo versionado:
[`.github/workflows/homologacao-controlled-flow.yml`](.github/workflows/homologacao-controlled-flow.yml).
Ele **não executa nenhuma etapa por conta própria**: está disponível apenas
em `workflow_dispatch` manual, protegido por um GitHub Environment
protegido (`homologacao-mission3`) cuja execução exige a aprovação do
ambiente antes de qualquer escrita.

```yaml
# .github/workflows/homologacao-controlled-flow.yml (este arquivo)
name: Homologação Mission 3 — operação controlada (migração + provisionamento)
on:
  workflow_dispatch:
    inputs:
      reason:
        description: 'Motivo da autorização manual (registrado para auditoria)'
        required: true
        type: string
      run_provisioning:
        description: 'Autorizar explicitamente o provisionamento MASTER_ADMIN após a migração — obrigatório, padrão false (desabilitado por padrão)'
        required: true
        type: boolean
        default: false
```

O arquivo implementa duas etapas, com segredos apenas no ambiente protegido:

- **Etapa A — Migração controlada** (`etapa-a-migracao`):
  checkout → setup Node 22.14.0 → Corepack 0.34.6 → enable → install (frozen
  lockfile) → compile (`@jp2/database`: prisma generate + tsc) →
  `node scripts/render/homologacao-migrate.mjs`. Recebe somente:
  `DATABASE_URL`, `RUNTIME_DATABASE_PASSWORD`, `NEON_EXPECTED_HOST`,
  `DATABASE_SSL=verify-full`, `HOMOLOGACAO_MODE=true`,
  `ENABLE_REAL_APPROVALS=false`, `SEED_DEV_USERS=false`,
  `NODE_ENV=production`.
- **Etapa B — Provisionamento MASTER_ADMIN** (`etapa-b-provisionamento`):
  mesma cadeia de build, depois
  `node scripts/render/homologacao-provision.mjs`. Recebe os mesmos valores
  da Etapa A, mais `AUTH_ENCRYPTION_KEY`, `HOMOLOGACAO_MASTER_EMAIL`,
  `HOMOLOGACAO_MASTER_NAME`, `HOMOLOGACAO_MASTER_PASSWORD`.

Regras deste fluxo:

- **Nunca automático** — apenas em `workflow_dispatch` manual, com o motivo
  registrado em cada execução; sem trigger em push/PR/schedule;
- **Ambiente protegido obrigatório** — as duas etapas rodam em
  `homologacao-mission3` (aprovação exigida antes da execução); no ambiente
  ficam os segredos (`DATABASE_URL`, `RUNTIME_DATABASE_PASSWORD`,
  `AUTH_ENCRYPTION_KEY`, `HOMOLOGACAO_MASTER_EMAIL`, `HOMOLOGACAO_MASTER_NAME`,
  `HOMOLOGACAO_MASTER_PASSWORD`) e o hostname (`NEON_EXPECTED_HOST`); **nenhum
  segredo é embutido no arquivo**, nos arquivos de build ou nos steps de
  instalação;
- **Etapa B só após sucesso da Etapa A E autorização explícita** —
  `needs: etapa-a-migracao` +
  `if: ${{ needs.etapa-a-migracao.result == 'success' && inputs.run_provisioning == true }}`.
  Dois gates, ambos obrigatórios: a migração concluída com sucesso E o input
  boolean `run_provisioning` exatamente `true` (obrigatório, padrão false).
  Com o padrão false, ou quando a Etapa A falha, Etapa B permanece skipped —
  provisionamento nunca acontece sozinho. Etapa B é a etapa terminal e não
  possui `continue-on-error` nem passos seguintes —
  falha no provisionamento impede a conclusão do fluxo;
- **Idempotência** — ambos os comandos são runs one-shot idempotentes
  (`already_current` / `unchanged`); re-rodar não reapresenta nem revoga nada;
- **Concorrência controlada** — `concurrency` com grupo único e
  `cancel-in-progress: false`: duas execuções nunca se sobrepõem.

O `workflow_dispatch` é **apenas** acionado pelo operador autenticado após a
aprovação do ambiente. O workflow **não é executado nesta missão**.

Alternativas (não recomendadas nesta infraestrutura):

- **Plano pago do Render** com `preDeployCommand` ou shell no serviço web —
  disponível apenas se o Diretor autorizar o upgrade; não deve ser calculado
  como disponível no plano Free;
- **Render shell manual** — não disponível no plano Free; se o Diretor
  autorizar um upgrade e disponibilizar shell, pode ser usado como fallback;
- **Render CLI/API** — possível mas adicionalmente requer credenciais de
  serviço; não é viável como recomendação padrão.

Qualquer forma exige a aprovação do Diretor e o ambiente protegido a ser
criado — **nada é executado nesta missão**.

### 6.3 O build do blueprint é preservado

O build **não foi removido, reescrito nem encurtado**. O build continua:

```yaml
buildCommand: >-
  npm install --global corepack@0.34.6 && corepack enable &&
  corepack pnpm install --frozen-lockfile --config.production=false &&
  corepack pnpm --filter @jp2/api... run build
```

Preservados: Corepack (versão pinada), pnpm com frozen lockfile, instalação completa do workspace (incluindo dependências de desenvolvimento necessárias
ao build) e o build completo da API.

A única alteração para o deploy do banco **existente** (já aplicada no
`render.yaml`) é:

- `startCommand` do serviço API (Fase 4): `node scripts/render/preflight.mjs && node scripts/render/start-api.mjs` —
  **sem** o bootstrap Mission 2 (que recusa banco existente em C). O bootstrap
  permanece para bancos novos/espaços dedicados;
- `preDeployCommand` **não existe** no plano Free; toda a Fase 2+3
  (migrations + provisioning) acontece **fora** do blueprint, como one-shot
  manual via workflow_dispatch (6.2).

O `autoDeployTrigger` permanece `"off"` — nada deploya sem autorização do Diretor.

## 7. Segurança e dados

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
  autorização do Diretor) — nem a operação via workflow, nem a manual;
- Efeito das duas migrações contra o banco existente (validado localmente
  contra banco embedded);
- Provisioning do MASTER_ADMIN na homologação real (exige autorização do
  Diretor);
- Configuração Render completa (exige a sync do blueprint);
- Aprovação real do Ambiente `homologacao-mission3` no GitHub (criação do
  ambiente, revisão exigida, segredos carregados) — pré-requisito do workflow.
