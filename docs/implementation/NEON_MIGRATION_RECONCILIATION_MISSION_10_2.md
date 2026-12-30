# Mission 10.2 — Neon migration history / schema reconciliation

**Status:** investigação concluída; correção **preparada** — nada foi aplicado, nenhum banco foi alterado, nenhuma migration foi executada nesta missão.
**Data:** 2026-12-30
**Branch:** `arena/1f183844-jp2-ticket-eventos` (head `748ac73`)
**Workflow afetado:** `homologacao-controlled-flow.yml` — *Homologação Mission 3 — operação controlada (migração + provisionamento)*
**Evidência:** run `52769096933` (Etapa A FAILURE, Etapa B skipped) — `2026-12-30T14:22:38Z`

---

## 1. Sumário executivo

A execução #4 do fluxo controlado falhou na validação de impacto da migration pendente `20261229110000_team_invites_runtime_grants`:

```text
The expected effect is already present ("status" on "users" granted to role "jp2_commerce_definer"). The history and the schema disagree; no migration will be applied.
```

O estado do banco Neon real e o histórico `_prisma_migrations` divergem: a migration que **ainda não foi aplicada** (filha de nenhuma migration com efeito) já deixou um efeito — o grant `UPDATE ("status") ON "users" TO jp2_commerce_definer` — presente fora da história oficial. O harness Mission 3 devolveu a divergência por design: **validação de impacto antes de aplicar, sem forçar**. Nenhum dado foi corrompido; a migration foi simplesmente recusada.

Este documento é a correção **preparada** — não executada. Nenhum `REVOKE`, `GRANT`, `prisma migrate resolve`, `prisma migrate deploy`, provisionamento, deploy ou merge foi feito nesta missão.

---

## 2. Evidências e proveniência

### 2.1 Runs do workflow (histórico de falhas da Etapa A)

| Run | Data (UTC) | Resultado |
|---|---|---|
| `52515028562` (Mission 3 #1) | 2026-12-29 11:54 | Etapa A SUCCESS → Etapa B FAILURE (placeholder legado `master@masterplay.local` — problema **distinto** e já documentado, §4.1 do `RENDER_HOMOLOGACAO_MIGRATION.md`) |
| `52740616096` | 2026-12-30 11:29 | Etapa A FAILURE |
| `52755021192` | 2026-12-30 12:59 | Etapa A FAILURE |
| `52769096933` (run #4) | 2026-12-30 14:22 | Etapa A FAILURE — mensagem exata na §1 |

O log raw do Actions é indisponível (EOF no `gh run view --log-failed`), portanto a mensagem do erro desta missão é a **evidência autoritativa** — ela é gerada pelo próprio CLI do fluxo controlado a partir da consulta live ao Neon, e é sanitizada (sem credenciais).

### 2.2 A migration em divergência

`packages/database/prisma/migrations/20261229110000_team_invites_runtime_grants/migration.sql`, criada em `7f85895` (2026-12-29 23:02 UTC) e corrigida em `2ce6ce4` (2026-12-30 01:55 UTC, PR #17).

- Arquivo atual: `sha256 = c70deca1d0f2b9dbf7f7ff6cf11570c410318e87f978ec6f1180a22bf8aabab2`
- Versão original (7f85895): `sha256 = 57fface063d1fd29a067dfd6f1bd23c31a224fea624ccac63fd51d7d1f0119ba`
- A edição 2ce6ce4 mudou o conteúdo (grants de `team_invites` de `jp2_runtime`; SECURITY DEFINER functions adicionadas). Como a migration **ainda não foi aplicada** (ver §3), a edição é legítima e inofensiva — apenas muda o checksum esperado pela history validation, sem efeito sobre a história já gravada.

O erro emite exatamente pelo ramo de grants de `validateEffectAbsent` (`packages/database/src/homologacao-migration.ts`), dentro do loop de `validatePendingImpact`, para o efeito `grants` da migration. A mensagem sanitizada imita o objeto de grants declarado:

```text
grant.columns = ["status"]  →  subject = '"status" on'
grant.table   = 'users'
grant.role    = 'jp2_commerce_definer'
```

### 2.3 Estado vivo do banco Neon (inferido da mensagem de falha, com a ordem de validação)

A ordem de validação em `validatePendingImpact` (por migration pendente, em ordem oficial; dentro de cada effect em ordem declarada) é **constraint → grants**. A saída do run #4 — e a ausência de qualquer outra mensagem relacionada — permite deduzir, com alta confiança, mas não prova, o seguinte estado vivo:

| Efeito declarado pela migration | Estado vivo (deduzido) |
|---|---|
| `users_status_check` deveria **não** conter SUSPENDED/REVOKED (pré-estado) | **Passou** — a constraint não já aceita esses valores (senão o erro surgiria no ramo constraint/grants (constraint) primeiro) |
| `team_invites` `jp2_runtime` SELECT | **Passou** — ausente (também trivialmente ausente: a tabela `team_invites` não existe — ver §2.4) |
| `team_invites` `jp2_commerce_definer` SELECT/INSERT/UPDATE | **Passou** — ausente (mesmo motivo) |
| `users.status` `jp2_commerce_definer` UPDATE | **PRESENTE — erro exato reportado** |
| `user_roles.revoked_at`, `revoked_by` `jp2_commerce_definer` UPDATE | **Não verificado** — o loop lançou o erro no efeito anterior |
| `team_invites` (tabela) | **Ausente** — o ramo table da migration `20261229100000` passou (senão o erro surgiria para ela antes) |

**Limitação explícita:** este ambiente não tem acesso live ao Neon (sem credenciais de banco, e nenhum host de Neon é alcançável a partir do sandbox). O estado vivo acima é **deduzido a partir da mensagem sanitizada do erro** e da ordem de validação do próprio CLI — não é uma consulta live. A confirmação live é requisito da fase de evidência antes de qualquer reconciliação (§6).

### 2.4 History / migrations pendentes (inferido)

`_prisma_migrations` do Neon: as migrations aplicadas formam o prefixo das oficiais `20261218000000_initial` … `20261229000000_change_password_function` (17 migrations — consistente com o `applied.length === 17` do `packages/database/test/homologacao-migration.integration.ts`). Pendentes, em ordem oficial:

1. `20261229100000_team_invites` — tabela `team_invites`
2. `20261229110000_team_invites_runtime_grants` — constraint + grants + SECURITY DEFINER functions (filha da divergência)
3. `20261231000000_session_authenticated_team_functions` — `jp2_require_session` + substituição das 7 funções team (identidade por sessão)

A history validation (checksum + prefixo contíguo + não completa/roll-backed) **passou** em run #4 — caso contrário o erro seria de checksum/history, não de grants.

---

## 3. Por que o grant está lá

**Causa-raiz comprovada (repository):** o grant `UPDATE ("status") ON "users" TO jp2_commerce_definer` **não é emitido por nenhuma migration oficial anterior**. Verificado com uma varredura em todo o repositório (todas as 20 migrations em `packages/database/prisma/migrations/`):

| Migration | O que concede sobre `users` |
|---|---|
| `20261218000000_initial` | `SELECT users TO jp2_runtime`; `UPDATE (last_login_at, mfa_enabled, updated_at) ON users TO jp2_runtime` (sem `status`) |
| `20261219000100_pix_commerce` | `INSERT ON users, user_roles TO jp2_commerce_definer` (sem `UPDATE`) |
| `20261222130000_coupons` | `UPDATE (current_uses, version, updated_at) ON coupons TO jp2_commerce_definer` (outra tabela) |
| `20261229110000_team_invites_runtime_grants` | `GRANT UPDATE ("status") ON users TO jp2_commerce_definer` — **única origem oficial** do grant |

Nenhuma migration anterior e nenhum script (`seed.ts`, `seed-catalog.ts`, `homologacao-seed.ts`, bootstrap, preflight, provision/master-admin/retire-legacy/smoke) criam este grant no repositório — **nenhum artefato versionado** emite o grant fora da migration pendente. (Nota: o teste de rejeição do preflight emite o grant também — ver abaixo; escopo do teste é um banco de **teste**, não o Neon — não confundir.) O grant é, portanto, **out-of-band**: sem registro em `_prisma_migrations` e sem aplicação do resto da migration.

**Origem no Neon — HIPÓTESE, não fato (não comprovado):** a origem exata do grant no Neon **não é estabelecida** — permanece uma **hipótese** a confirmar pelo diagnóstico ACL live (DIAG-1/2/3/4 da §10.4), que diagnostica live a origem exata de cada privilégio (grant de coluna direto × tabela inteira × herança via `jp2_runtime` × `PUBLIC`) antes de qualquer revogação. A explicação mais simples e consistente com a evidência é uma concessão **manual/ad-hoc** contra o Neon (por exemplo, durante a investigação do módulo team — o commit `7f85895` adicionou a migration no mesmo dia) — mas isso é **hipótese de trabalho**, não conclusão; os dois fatos confirmados são **repository-level** (nenhum artefato versionado o cria — comprovado nesta investigação) e a **evidência efetiva** (os três grants presentes no banco vivo — confirmada pelo Diretor, §10.1).

**Evidência do test suite — não confundir, não imputar ao incidente no Neon:** `packages/database/test/homologacao-migration.integration.ts:87` emite o grant **exato** (`GRANT UPDATE ("status") ON users TO jp2_commerce_definer`) — mas contra um banco de **teste** (embedded Postgres do harness) e o revoga no `finally` (linha ~91). É o setup do teste de rejeição do preflight Mission 10.x, escopado ao banco de teste, **nunca** contra o Neon de homologação. **Não se atribui ao teste** o efeito live no Neon.

**Hipóteses ranked (ainda hipóteses pendentes do diagnóstico live, não fatos):**

1. **Manual `GRANT UPDATE ("status") ON users TO jp2_commerce_definer` contra o Neon real**, ad-hoc, sem registrar no histórico — a explicação mais simples e consistente com a evidência; **hipótese**, a confirmar/descartar pelo diagnóstico ACL live antes de qualquer revogação.
2. **Replay parcial da migration** (manuais/sequenciais) fora do `prisma migrate deploy` — sem evidência no repositório; insustentável para o harness, pois o checksum do `migration.sql` só é gravado quando a migration é aplicada pela história.
3. Reação de soft-state a uma migration parcial — **insustentável**: a história não gravaria uma migration parcial; o `prisma migrate deploy` falharia ou reverteria integralmente.

**O que NÃO explica o grant:** a edição 2ce6ce4 do `migration.sql`. A edição houve **após** o run #1 (2026-12-29 11:54) **antes** do run #2 (11:29). Se a migration tivesse sido aplicada pelo run #1, a edição posterior (checksum divergente) seria detectada como checksum mismatch na history validation — o que não ocorreu. Logo, a migration **nunca foi aplicada**.

**O que este grant destrava (para a migration pendente):** é exatamente o efeito deliberado pela migration — privilegiar o definer para que as SECURITY DEFINER functions reescrevam `users.status`. A ausência do resto da migration (tabela `team_invites`, constraint, functions) significa que o grant está **órfão e inútil hoje**: nenhuma code path pode executá-lo (não existem functions que o consume; nada em runtime escreve `users.status` via `jp2_commerce_definer`).

---

## 4. Migrations afetadas

| Migration | Estado | Efeito esperado | Dedução |
|---|---|---|---|
| `20261229100000_team_invites` | **Pending** — tabela `team_invites` ausente | `CREATE TABLE team_invites` + 2 índices | Table check passou ⇒ ausente ⇒ pendente |
| `20261229110000_team_invites_runtime_grants` | **Pending** — divergência | constraint `users_status_check` (SUSPENDED/REVOKED); grants `team_invites` (SELECT runtime, SELECT/INSERT/UPDATE definer); grants `users.status` UPDATE definer (**presente** — evidência §10.1); grants `user_roles.revoked_at/revoked_by` UPDATE definer (**presentes** — evidência §10.1); 7 SECURITY DEFINER functions | erro exato §1;constraint e team_invites passaram; §10.1 confirma os três grants |
| `20261231000000_session_authenticated_team_functions` | **Pending** — desconhecido | `jp2_require_session(text)`; substituições de 7 funções team (identity por sessão); grant EXECUTE runtime; revoke PUBLIC | nunca verificado (erro ocorreu antes) |

**Nenhuma migration já aplicada está afetada** — a history validation passou no run #4.

**Divergências possíveis em 20261231000000** (não verificáveis offline): as functions esperadas por essa migration são substituídas (DROP + CREATE) e **já não existem** — o pre-state as exige ausentes (preflight valida ausência da função substituída por identidade velha/ausência). Como `20261229110000` já está bloqueado, esta migration sequer foi validada. Deve ser re-parseada live antes da reconciliação.

---

## 5. Alternativas de correção e risco

### A. Marcar a migration como aplicada artificialmente (`prisma migrate resolve --applied`)

- **Risco:** alto. Forja a história sem efeito real — constraint, tabela, grants e functions ficariam **ausentes**, e a migration herdou um estado falso. O harness pós-apply (`verifyAppliedMigrations`) seria **deliberadamente falsificado** — history/sql e schema ficariam inconsistentes e o runtime que depende dessas functions (o módulo team, as rotas admin) estaria quebrado silenciosamente para trás.
- **Status:** **proibido** pela missão (tarefa 8). **Não fazer.**

### B. Revogar o grant órfão e aplicar a migration via fluxo controlado (Etapa A) — recomendado

- **Risco:** baixo. Os dois `REVOKE` (`UPDATE ("status") ON users` + `UPDATE ("revoked_at", "revoked_by") ON user_roles`) são statements atômicos e **idempotentes** (revogar um privilégio ausente é sucesso em no-op). A migration re-concederá exatamente essas três colunas de privilégio (sempre presentes, todos os grants da migration). O impacto é **net-zero** ao término da reconciliação e todo o resto permanece intocado.
- **Precisão obrigatória:** o grant é revogado **antes** da aplicação, **não para redefinir comportamento**, mas para que a validação de impacto possa passar de verdade — o pre-state deve corresponder a um banco que nunca teve a migration aplicada.
- **Status:** **recomendado** — §6.

### C. Tornar a migration e a validação idempotentes para tolerar o grant existente

- **Risco:** médio a alto. Alteraria a semântica do preflight Mission 3 (tolerar "already present" para grants), o que reouveria a validação de impacto — o ganho é menor que o risco de aceitar um estado divergente silenciosamente.
- **Status:** **não recomendado**. O preflight existe para detectar exatamente esta classe de divergência; afrouxá-lo bloquearia o sinal.

### D. Aplicar manualmente a migration SQL fora do fluxo controlado (psql/sql script)

- **Risco:** alto. Bypassa `_prisma_migrations`, o checksum, a verificação pós-apply, a auditoria do Step Summary e a corrida de autorização — a história do banco mentiria a partir desse ponto.
- **Status:** **proibido**.

### E. Deletar/editar/recriar migrations ou history tables

- **Risco:** alto. Forja história, apaga registro, quebra o checksum do histórico — viola diretamente as tarefas 8/9.
- **Status:** **proibido**.

---

## 6. Plano de reconciliação recomendado (fases)

> **Atualização (Mission 10.3):** a evidência de Fase 0 foi **executada pelo Diretor** no SQL Editor do Neon e registrada na §10.1 — constraint (3 statuses), os três grants conflitantes (`true`), 0 funções, `team_invites` = `NULL`, 17 migrations concluídas. A Fase 0 permanece documentada aqui como referência do painel de evidência; a **execução de Fase 1 (REVOKE + Etapa A) ainda não foi executada** — aguarda aprovação do Diretor.

### Fase 0 — Evidências (read-only, esta missão ou missão futura)

Captura **before** (read-only, nenhuma escrita):

```sql
-- history (prefixo contíguo + checksums; não alterar, não gravar)
SELECT migration_name, checksum, finished_at, rolled_back_at
FROM public._prisma_migrations ORDER BY migration_name;

-- constraint atual
SELECT pg_get_constraintdef(c.oid)
FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public' AND t.relname = 'users' AND c.conname = 'users_status_check';

-- grants de efeito (somente leitura)
SELECT has_column_privilege('jp2_commerce_definer', 'public.users', 'status', 'UPDATE') AS status_update_definer;
SELECT has_column_privilege('jp2_commerce_definer', 'public.user_roles', 'revoked_at', 'UPDATE') AS revoked_at_definer;
SELECT has_column_privilege('jp2_commerce_definer', 'public.user_roles', 'revoked_by', 'UPDATE') AS revoked_by_definer;

-- team_invites: distinguir AUSÊNCIA DA TABELA × AUSÊNCIA DE PRIVILÉGIO.
-- A forma por nome ('public.team_invites') faz has_table_privilege lançar erro
-- (relation does not exist) quando a tabela está ausente — QUEBRA o painel
-- de evidência pré-migration. Usar o overload por regclass (to_regclass) e gatear
-- a privilege check por presença da tabela:
SELECT
  to_regclass('public.team_invites') IS NULL AS team_invites_absent,
  CASE WHEN to_regclass('public.team_invites') IS NOT NULL THEN
       has_table_privilege('jp2_runtime', to_regclass('public.team_invites'), 'SELECT') END AS runtime_select_invites,
  CASE WHEN to_regclass('public.team_invites') IS NOT NULL THEN
       has_table_privilege('jp2_commerce_definer', to_regclass('public.team_invites'), 'SELECT') END AS definer_select_invites,
  CASE WHEN to_regclass('public.team_invites') IS NOT NULL THEN
       has_table_privilege('jp2_commerce_definer', to_regclass('public.team_invites'), 'INSERT') END AS definer_insert_invites,
  CASE WHEN to_regclass('public.team_invites') IS NOT NULL THEN
       has_table_privilege('jp2_commerce_definer', to_regclass('public.team_invites'), 'UPDATE') END AS definer_update_invites;
-- Interpretação do resultado:
--   team_invites_absent = true  → tabela AUSENTE (estado pré-migration, esperado);
--                                 os 4 privilégios NÃO se aplicam (NULL, não FALSE);
--   team_invites_absent = false → tabela presente; cada privilégio 
--                                 FALSE = ausente; TRUE = presente (divergência a investigar).

-- presença da tabela/functions pendentes
SELECT to_regclass('public.team_invites') AS team_invites_table;
SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'jp2_commerce' AND proname IN ('jp2_require_session','jp2_create_team_invite','jp2_revoke_team_invite','jp2_register_team_member','jp2_team_member_suspend','jp2_team_member_restore','jp2_team_member_revoke','jp2_team_member_change_profile');
-- Nota (execução): o painel Fase 0 é PRÉ-apply — verifica PRESENÇA das funções,
-- nunca EXECUTE. A verificação de EXECUTE (7 funções team para runtime;
-- jp2_require_session sem EXECUTE para runtime nem PUBLIC) é critério de
-- aceitação pós-apply — ver §10.6 passo 6 — e não entra aqui.
```

Consolidar as evidências num único relatório `evidence-before.json` (redactado — sem valores de credenciais) antes de qualquer escrita. Este relatório deve ser armazenado **fora** do repositório (ou em `docs/` como evidência sanitizada) e apresentado ao Diretor.

### Fase 1 — Reconciliação (tarefa única, Diretor-autorizado, Etapa A controlada)

1. **Revogar os três grants órfãos confirmados** — como statements isolados, idempotentes:
   ```sql
   REVOKE UPDATE ("status") ON "users" FROM jp2_commerce_definer;
   REVOKE UPDATE ("revoked_at", "revoked_by") ON "user_roles" FROM jp2_commerce_definer;
   ```
   Pré-condições (tudo verificável via Evidência §6 e §10.1): (a) não existe nenhum código runtime que dependa desses grants (a migration pendente não se aplicou; as SECURITY DEFINER functions que consomem esses privileges não existem); (b) os três grants revogados são exatamente os que a migration `20261229110000` *vai* re-conceder — `users.status` + `user_roles.revoked_at/revoked_by` — de modo que a remoção é **net-zero** ao término da reconciliação; (c) nenhum registro em `_prisma_migrations` é tocado; (d) nenhum dado de usuário/role é tocado.
2. **Re-rodar a Etapa A** (`workflow_dispatch` com motivo auditado — `run_provisioning=false`, **padrão**) — o fluxo controlado deverá agora classificar `pending_compatible`, aplicar as **três** migrations pendentes e verificar os efeitos pós-apply. A migration re-concederá os três grants exatamente necessários.
3. **Verificação pós-apply** (`verifyAppliedMigrations`) — já implementada; nenhuma edição em histórico.
4. **Evidence after** (read-only) — re-executar o painel §6.1 e confirmar: constraint com SUSPENDED/REVOKED; `team_invites` presente; os três grants presentes (`users.status` + `user_roles.revoked_at/revoked_by`); as **7 funções team** presentes com identity e owner `jp2_commerce_definer` (`jp2_create_team_invite`, `jp2_revoke_team_invite`, `jp2_register_team_member`, `jp2_team_member_suspend`, `jp2_team_member_restore`, `jp2_team_member_revoke`, `jp2_team_member_change_profile`), com EXECUTE **somente para `jp2_runtime`** e PUBLIC revoked em todas; e a função `jp2_commerce.jp2_require_session` presente com identity e owner `jp2_commerce_definer`, **sem** EXECUTE para runtime nem para PUBLIC (módulo-private — convocada internamente pelas 7 funções team; acesso de runtime via 7 entry-points).

### Fase 2 — Prevenção e guardrails (teste automatizado)

Ver §7.

**Observação sobre transacionalidade:** a revogação (Fase 1, passo 1) e a aplicação da migration (Fase 1, passo 2) são **duas operações** — são transacionais **individualmente** (REVOKE é atomic; a migration roda dentro da transação de `prisma migrate deploy` via `_prisma_migrations`). Não é tecnicamente possível aplicá-las em **uma única transação** sem forjar a história — o que é proibido. É a única composição segura.

---

## 7. Testes automatizados propostos (preventão de reincidência)

Nenhum teste foi adicionado nesta missão — todos listados, **propostos** para a missão de reconciliação:

1. **Repo-level file guard** (novo `scripts/validate-migrations.mjs` ou extensão do harness render): varrer TODOS os `migration.sql` e exigir que toda cláusula `GRANT` apareça **no `knownPendingMigrations` / no histórico oficial** — nenhum `GRANT` em migration não declarado. Hoje o preflight detecta o sintoma (grant órfão presente) tarde demais; esta validação pega o sintoma **antes** da migration chegar ao Neon — ou seja, em CI, antes do replay manual.
2. **Pin do estado de replay out-of-band** — em `packages/database/test/homologacao-migration.integration.ts`, já existe o `it('rejects a partial grant already present in the pre-state')`. **Estender**: (a) o caso do `user_roles` column grant também; (b) o caso onde a migration está "meio aplicada" ( constraint já presente **mas** grant ausente — o oposto do run #4 — deve também ser rejeitado); (c) o caso onde a constraint está **ausente** e o grant presente — deve falhar com a mensagem de grant (comportamento atual).
3. **History vs. checksum CI gate** — o `verifyAppliedMigrations` já re-lê a história e valida checksum. Propor a adição de um gate CI/repo opcional (`node scripts/validate-pending-migrations.mjs`) que, dada a história, checa que **toda migration entregue na história `_prisma_migrations` tem checksum igual ao arquivo do repo** — um invariante que hoje falha só num run Etapa A real, não em CI local.
4. **Checklist de evidência antes de autorizar** — nenhuma migration pode re-executar sem um registro de evidência pré-reconciliation (colado em §6). O harness render deve verificar que o Step Summary da Etapa A contém o bloco de "evidence" antes de qualquer Etapa B.

---

## 8. Critérios objetivos para autorizar uma futura execução controlada

A execução controlada da migration **só** deverá ser autorizada quando TODOS os itens abaixo estiverem confirmables (cada um verificável por query read-only):

- [ ] **Autorização explícita do Diretor** — `workflow_dispatch` com `reason` auditável e `run_provisioning=false` (padrão).
- [ ] **Evidência before capturada** (§6 Fase 0) — `evidence-before.json` armazenada.
- [ ] **Diagnóstico confirmado** — constraint original (3 valores) ausente de SUSPENDED/REVOKED; `team_invites` ausente; constraint presente **exatamente** uma vez; os três grants conflitantes confirmados como os únicos grants diretos do definer em `users`/`user_roles`: `users.status`, `user_roles.revoked_at`, `user_roles.revoked_by` (evidência confirmada pelo Diretor, §10.1; orientação DIAG §10.3).
- [ ] **User_roles grant confirmado** — `revoked_at`/`revoked_by` para o definer confirmados como **presentes** (evidência §10.1) — são a segunda divergência confirmada (não apenas o `users.status` grant) e fazem parte da reconciliação, não uma investigação separada.
- [ ] **20261231000000 confirmado** — funções auxiliares/substituição verificadas como ausentes; qualquer função existente deve ser rastreada como divergência adicional.
- [ ] **Nenhuma história forjada** — nenhum `migrate resolve`, nenhum `INSERT INTO _prisma_migrations`, nenhum `RENAME`/`UPDATE` de história.
- [ ] **No rollback de privilégios de terceiros** — os `REVOKE` cobrem **somente** os três grants órfãos confirmados (`UPDATE ("status") ON users` + `UPDATE ("revoked_at", "revoked_by") ON user_roles`). Nenhum outro grant é revogado, nenhuma migration é editada, RLS/MFA/sessions/team functions permanecem intactos.
- [ ] **Identity preserved** — nenhuma mudança de `jp2_runtime`/`jp2_commerce_definer`/`PUBLIC` EXECUTE/RLS/ownership/funções de equipe é aplicável.
- [ ] **Flags mantidas** — `HOMOLOGACAO_MODE=true`, `DATABASE_SSL=verify-full`, `ENABLE_REAL_APPROVALS=false`, `SEED_DEV_USERS=false`, `NODE_ENV=production`.
- [ ] **Não-intervenção do provisioning** — sem Etapa B nesta autorização (`run_provisioning` padrão false), sem provisionar MASTER_ADMIN.

**Nota de separação (pré-execução × pós-apply):** a verificação pós-apply — `verifyAppliedMigrations` passando no run de Etapa A e a evidence after capturada — **não é** pré-requisito de autorização desta fase; ela **não pode existir** antes da aplicação. São critérios de **aceitação pós-apply** (§10.6, passos 5 e 6) e pertencem ao conjunto de verificação/reconciliação, não ao checklist de autorização. A autorização pré-execução é exclusivamente o conjunto de itens acima (§8).

---

## 9. Fronteiras e confirmações (esta missão)

- **Não foram executadas** migrations, Etapas A/B, provisionamento, deploy ou merge.
- **Não foram alterados** Neon, `_prisma_migrations`, `users`, `user_roles`, grants, RLS, funções, sessões, MFA, `jp2_commerce_definer`, `jp2_runtime`, `PUBLIC`, schema ou rotas admin.
- **Não foram apagadas nem editadas** migrations existentes ou quaisquer tabelas de histórico.
- **Não foi alterada** nenhum secret do ambiente protegido, nenhuma variável, nenhuma role.
- **Não foi feito deploy** — serviços permanecem no estado pre-mission.
- O repositorio permanece sincronizado com a branch `arena/1f183844-jp2-ticket-eventos` (local).
- Este documento não altera artefatos do repo; a correção permanece **preparada, não executada**.

---

## 10. Estado confirmado pelo Diretor (Mission 10.3) e o que permanece pendente

### 10.1 Resultados confirmados pelo Diretor no SQL Editor do Neon

Ambiente: `JP2-TICKET-EVENTOS-HOMOLOGACAO-2` / branch `homologacao` / database `neondb` / roles `jp2_runtime`, `jp2_commerce_definer`, `neondb_owner`.

| Verificação | Resultado | Confirma |
|---|---|---|
| Constraint `users_status_check` | `CHECK (status = ANY (ARRAY['PENDING_VERIFICATION','ACTIVE','BLOCKED']))` | Pré-migration intacto — sem `SUSPENDED`/`REVOKED` |
| `users.status` UPDATE — `has_column_privilege(jp2_commerce_definer, public.users, 'status', 'UPDATE')` | **`true`** | Privilégio conflitante #1 (órfão) |
| `user_roles.revoked_at` UPDATE — `has_column_privilege(jp2_commerce_definer, public.user_roles, 'revoked_at', 'UPDATE')` | **`true`** | Privilégio conflitante #2 (órfão) |
| `user_roles.revoked_by` UPDATE — `has_column_privilege(jp2_commerce_definer, public.user_roles, 'revoked_by', 'UPDATE')` | **`true`** | Privilégio conflitante #3 (órfão) |
| Funções do schema `jp2_commerce` (8 nomes cobertos) | **0 (nenhuma função encontrada)** | Pré-migration intacto |
| `to_regclass('public.team_invites')` | **`NULL`** | Tabela ausente — pré-migration intacto |
| `_prisma_migrations` | **17 migrations concluídas**, `finished_at` preenchido, `rolled_back_at` nulo | Pré-migration intacto |

As três migrations pendentes confirmadas como pendentes:

1. `20261229100000_team_invites`
2. `20261229110000_team_invites_runtime_grants`
3. `20261231000000_session_authenticated_team_functions`

**Grants legítimos preservados:** a rodada não re-verificou o grant `INSERT` de `pix_commerce` sobre `users`/`user_roles` (e nem o grant de colunas próprias de `coupons`) — permanecem preservados por contrato e não devem ser revogados; o script da §10.4 conserva esses grants explicitamente.

### 10.2 Distinção: evidência efetiva × origem ACL ainda a determinar

- **Evidência efetiva (confirmada):** os três privilégios efetivos estão presentes no banco (`has_column_privilege = true`).
- **Origem ACL (ainda não determinada):** o script da §10.4 diagnostica live a origem exata de cada privilégio (grant de coluna direto × tabela inteira × herança via `jp2_runtime` × `PUBLIC`) antes de revogar qualquer coisa. Este é o dado que ainda precisa ser reconciliado — **não** se afirma que os três `true` correspondem necessariamente a três grants independentes de coluna; é consistente com **um** único grant de coluna em `users` + **um** único grant de coluna em `user_roles` (os exatamente declarados pela migration pendente), mas pode ser, por exemplo, **um** table-level grant em cada tabela ou um path de herança.

### 10.3 Causa técnica da falha da Etapa A

O run `52769096933` falhou no Step `Controlled migration (Etapa A)`, dentro de `validatePendingImpact` (`packages/database/src/homologacao-migration.ts`), no ramo de **grants** do efeito `grants` da migration `20261229110000_team_invites_runtime_grants` — primeira verificação que encontra um privilégio já declarado presente:

```text
Migration 20261229110000_team_invites_runtime_grants: the expected effect is already present ("status" on "users" granted to role "jp2_commerce_definer"). The history and the schema disagree; no migration will be applied.
```

Nada foi aplicado, nada foi modificado. O preflight está funcionando **conforme planejado** — ele recusa a migration quando um efeito esperado já está presente, o que é exatamente a divergência esperada.

### 10.4 Correção proposta e seu fundamento

**Script SQL completo:** `docs/implementation/NEON_MIGRATION_RECONCILIATION_MISSION_10_3.sql` — transacional (`BEGIN` … `COMMIT`), com:

1. GATE 1 — banco `neondb` + schema `public` + tabelas `users`/`user_roles` + schema `jp2_commerce` presentes;
2. GATE 2 — roles `jp2_commerce_definer`, `jp2_runtime`, `neondb_owner` presentes;
3. GATE 3 — constraint na forma pré-migration (sem `SUSPENDED`/`REVOKED`), tabela `team_invites` ausente, 8 funções do `20261231000000` ausentes;
4. Diagnóstico da origem/escopo (column-level vs table-level vs PUBLIC vs herança);
5. GATE-DIAG — **aborta** se a origem NÃO for um grant de coluna direto do definer (table-level / PUBLIC / herança via `jp2_runtime`);
6. **Revoga** somente os grants de coluna confirmados (`UPDATE ("status") ON users`, `UPDATE ("revoked_at", "revoked_by") ON user_roles` — nada mais);
7. GATE-FINAL — **aborta** se qualquer privilégio ainda estiver presente antes do `COMMIT`;
8. Verificação pós-REVOKE — `has_column_privilege` ×3 + ACLs de coluna (esperado: zerado).

**Fundamento:** os três privilégios efetivos são exatamente os que a migration `20261229110000_team_invites_runtime_grants` *deveria* conceder — mas que o estado real **não** declarava (pre-migration intacto, functions ausentes, tabela ausente, histórico 17). A correção **desfaz o estado órfão de privilégio** — não uma mudança comportamental — para que a Etapa A possa declarar e verificar a migration oficial pelo caminho correto (`prisma migrate deploy` / `verifyAppliedMigrations`). Nenhuma migration é editada, recriada ou forjada; nenhum histórico é tocado; nenhuma tabela, função ou constraint é modificada.

**O que o script NÃO revoga (preservado):**
- `pix_commerce` (`20261219000100_pix_commerce/migration.sql:561`) — `INSERT ON "users", "user_roles" TO jp2_commerce_definer`;
- `coupons` (`20261222130000_coupons/migration.sql:56`) — `UPDATE ("current_uses", "version", "updated_at") ON "coupons" TO jp2_commerce_definer`;
- `initial` (`20261218000000_initial/migration.sql:743-744`) — `SELECT ON "users"`, `UPDATE ("last_login_at", "mfa_enabled", "updated_at") ON "users" TO jp2_runtime`;
- Qualquer objeto/grant fora dos três privilégios conflitantes.

### 10.5 Procedimento de reversão

Após a validação efetiva da reconciliação (§10.6 verificações pós-REVOKE) e aprovação expressa do Diretor:

```sql
-- Reversão — apenas se a reconciliação for desfeita por decisão explícita do Diretor:
GRANT UPDATE ("status") ON "users" TO jp2_commerce_definer;
GRANT UPDATE ("revoked_at", "revoked_by") ON "user_roles" TO jp2_commerce_definer;
```

Observação: se a Etapa A já tiver aplicado a migration oficial (a revogação vira um re-grant automático), a reversão **não é necessária nem recomendada** — a migration re-concederá todos os grants. Nunca reverter via `prisma migrate resolve` ou edição de `_prisma_migrations`.

### 10.6 Critérios objetivos de sucesso da reconciliação

1. `users.status` — `has_column_privilege = false` pós-correção (GATE-FINAL bloqueia o `COMMIT` caso contrário);
2. `user_roles.revoked_at`/`revoked_by` — ambos `false`;
3. ACLs de coluna do definer em `users`/`user_roles` — 0 linhas UPDATE (INSERT permanece preservado);
4. Constraint intacta (3 statuses); tabela `team_invites` ausente; funções `jp2_commerce` ausentes; `_prisma_migrations` intocado;
5. Etapa A reexecutada com `run_provisioning=false` — `pending_compatible` → Etapa A `SUCCESS` + `verifyAppliedMigrations` passa;
6. Verificação pós-apply — 3 migrations pendentes presentes no histórico com finished_at, checksums exatos, constraint com SUSPENDED/REVOKED, 3 grants presentes (`users.status` + `user_roles.revoked_at`/`revoked_by`), e as 8 funções `jp2_commerce` presentes com identity e owner `jp2_commerce_definer`: as **7 funções team** (`jp2_create_team_invite`, `jp2_revoke_team_invite`, `jp2_register_team_member`, `jp2_team_member_suspend`, `jp2_team_member_restore`, `jp2_team_member_revoke`, `jp2_team_member_change_profile`) **com EXECUTE somente para `jp2_runtime`** (e PUBLIC revoked em todas); e a função `jp2_commerce.jp2_require_session` **módulo-private** — **sem EXECUTE runtime nem PUBLIC** (PUBLIC revoked; convocada internamente pelas 7 funções team via SECURITY DEFINER).

### 10.7 Sequência de execução pelo Diretor

1. Diretor revisa o script SQL (`docs/implementation/NEON_MIGRATION_RECONCILIATION_MISSION_10_3.sql`);
2. Diretor executa a correcção controlada no SQL Editor do Neon (uma única transação — se qualquer validação falhar, o script retorna erro e nada é cometido; o Diretor pode abortar antes do COMMIT);
3. Diretor apresenta os resultados das verificações posteriores (`SELECTs[?]`);
4. Reexecutar o workflow `homologacao-controlled-flow.yml` — `workflow_dispatch`, **mantendo** `run_provisioning=false`;
5. Confirmar o resultado da Etapa A (`pending_compatible` → aplicado + `verifyAppliedMigrations`);
6. Somente depois de Etapa A bem-sucedida, avaliar separadamente a autorização para Etapa B (`run_provisioning=true` — sempre por decisão explícita do Diretor);
7. Não executar deploy da API nem provisionamento MASTER_ADMIN nesta missão sem autorização expressa.

### 10.8 O que permanece pendente (não concluído por esta missão)

- Execução da correção SQL no Neon (aguarda Diretor);
- Etapa A reexecutada (aguarda correção);
- Etapa B e provisionamento MASTER_ADMIN (não autorizados nesta missão);
- Verificação pós-apply (depende da etapa 4);
- Validação de `revoked_at`/`revoked_by` se o script abortar por causa de algum outro privilégio não antecipado — aguarda Diretor.

**Mission 10.3 não está tecnicamente concluída até que o Diretor execute a correção SQL e apresente os resultados. Mission 10.2 permanece documentada como investigada-e-preparada: a reconciliação é preparada e está pronta; a execução permanece pendente.**
