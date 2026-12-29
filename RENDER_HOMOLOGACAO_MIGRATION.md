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
- **Etapa B só após sucesso da Etapa A** — `needs: etapa-a-migracao` +
  `if: success()`. Falha na migração impede o provisionamento; Etapa B é a
  etapa terminal e não possui `continue-on-error` nem passos seguintes —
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
