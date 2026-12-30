-- ============================================================================
-- MISSION 10.3 — NEON MIGRATION RECONCILIATION
-- JP2 — Project: JP2-TICKET-EVENTOS-HOMOLOGACAO-2 · Branch: homologacao · Database: neondb
-- Roles: jp2_runtime · jp2_commerce_definer · neondb_owner
--
-- CONTEXTO:
-- A migration pendente 20261229110000_team_invites_runtime_grants exige que os
-- grants UPDATE ("status") em users e UPDATE ("revoked_at", "revoked_by") em
-- user_roles para jp2_commerce_definer estejam AUSENTES (pre-state). A
-- validação de impacto do fluxo controlado bloqueou exatamente esses
-- privilégios (Mission 10.2, run 52769096933).
--
-- O que este script DETERMINA E FAZ — somente isso:
--   1. valida ambiente, roles e pré-estado;
--   2. diagnostica a ORIGEM/ESCOPO dos privilégios conflitantes;
--   3. revoga APENAS grants de coluna diretamente atribuídos ao definer que
--      são comprovadamente indevidos;
--   4. verifica o antes/depois com has_column_privilege + ACL inspection;
--   5. aborta (sem commit) se encontrar um estado inesperado.
--
-- O que este script NÃO faz:
--   - NÃO aplica, edita, recria ou deleta qualquer migration;
--   - NÃO modifica tabelas, funções, constraints ou _prisma_migrations;
--   - NÃO provisiona MASTER_ADMIN, NÃO executa Etapa A/B, NÃO deploya;
--   - NÃO revoga grants legítimos (pix_commerce INSERT em users/user_roles,
--     coupons UPDATE em colunas próprias, etc.).
--
-- EXECUTAR APENAS após aprovação expressa do Diretor, no SQL Editor do Neon.
-- O script é transacional: qualquer validação que falhe interrompe o script e
-- nenhum REVOKE é cometido. Reverter é trivial (ver Reversal no final).
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- GATE 1 — ambiente esperado: neondb / public schema / tabelas esperadas
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_db TEXT := current_database();
BEGIN
  IF v_db <> 'neondb' THEN
    RAISE EXCEPTION '[10.3] ABORT: banco inesperado "%" (esperado neondb)', v_db;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'public') THEN
    RAISE EXCEPTION '[10.3] ABORT: schema public ausente';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users') THEN
    RAISE EXCEPTION '[10.3] ABORT: tabela public.users ausente';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_roles') THEN
    RAISE EXCEPTION '[10.3] ABORT: tabela public.user_roles ausente';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'jp2_commerce') THEN
    RAISE EXCEPTION '[10.3] ABORT: schema jp2_commerce ausente';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- GATE 2 — roles esperadas
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jp2_commerce_definer') THEN
    RAISE EXCEPTION '[10.3] ABORT: role jp2_commerce_definer ausente';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jp2_runtime') THEN
    RAISE EXCEPTION '[10.3] ABORT: role jp2_runtime ausente';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'neondb_owner') THEN
    RAISE EXCEPTION '[10.3] ABORT: role neondb_owner ausente';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- GATE 3 — pré-estado esperado (constraint, tabela team_invites, funções)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_constraint TEXT;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_constraint
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
   WHERE n.nspname = 'public' AND t.relname = 'users' AND c.conname = 'users_status_check';

  IF v_constraint IS NULL THEN
    RAISE EXCEPTION '[10.3] ABORT: constraint public.users.users_status_check ausente';
  END IF;
  IF v_constraint ILIKE '%SUSPENDED%' OR v_constraint ILIKE '%REVOKED%' THEN
    RAISE EXCEPTION '[10.3] ABORT: constraint users_status_check já declara SUSPENDED/REVOKED (%) — pré-estado inválido', v_constraint;
  END IF;

  IF to_regclass('public.team_invites') IS NOT NULL THEN
    RAISE EXCEPTION '[10.3] ABORT: tabela public.team_invites presente — pré-estado inválido (migration 20261229100000 já aplicada?)';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'jp2_commerce' AND proname IN (
       'jp2_require_session',
       'jp2_create_team_invite',
       'jp2_revoke_team_invite',
       'jp2_register_team_member',
       'jp2_team_member_suspend',
       'jp2_team_member_restore',
       'jp2_team_member_revoke',
       'jp2_team_member_change_profile'
     )
  ) THEN
    RAISE EXCEPTION '[10.3] ABORT: funções de equipe já existem no schema jp2_commerce — pré-estado inválido';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- [DIAG] Origem e escopo dos privilégios conflitantes — APENAS LEITURA
-- ---------------------------------------------------------------------------

-- [DIAG-1] Grants de coluna diretamente atribuídos ao definer (rede direta)
SELECT '[DIAG-1] users.status — column-level grants to jp2_commerce_definer' AS diagnostic,
       grantee, table_schema, table_name, column_name, privilege_type
  FROM information_schema.column_privileges
 WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'status'
   AND grantee = 'jp2_commerce_definer'
   AND privilege_type = 'UPDATE';

SELECT '[DIAG-1] user_roles.revoked_at — column-level grants to jp2_commerce_definer' AS diagnostic,
       grantee, table_schema, table_name, column_name, privilege_type
  FROM information_schema.column_privileges
 WHERE table_schema = 'public' AND table_name = 'user_roles' AND column_name = 'revoked_at'
   AND grantee = 'jp2_commerce_definer'
   AND privilege_type = 'UPDATE';

SELECT '[DIAG-1] user_roles.revoked_by — column-level grants to jp2_commerce_definer' AS diagnostic,
       grantee, table_schema, table_name, column_name, privilege_type
  FROM information_schema.column_privileges
 WHERE table_schema = 'public' AND table_name = 'user_roles' AND column_name = 'revoked_by'
   AND grantee = 'jp2_commerce_definer'
   AND privilege_type = 'UPDATE';

-- [DIAG-2] Grants de tabela inteira diretamente atribuídos ao definer
SELECT '[DIAG-2] users — table-level UPDATE granted directly to jp2_commerce_definer' AS diagnostic,
       grantee, table_schema, table_name, privilege_type
  FROM information_schema.table_privileges
 WHERE table_schema = 'public' AND table_name = 'users'
   AND grantee = 'jp2_commerce_definer'
   AND privilege_type = 'UPDATE';

SELECT '[DIAG-2] user_roles — table-level UPDATE granted directly to jp2_commerce_definer' AS diagnostic,
       grantee, table_schema, table_name, privilege_type
  FROM information_schema.table_privileges
 WHERE table_schema = 'public' AND table_name = 'user_roles'
   AND grantee = 'jp2_commerce_definer'
   AND privilege_type = 'UPDATE';

-- [DIAG-3] Roles que o definer herda (path de herança de privilégios)
SELECT '[DIAG-3] role hierarchy for jp2_commerce_definer' AS diagnostic,
       member_role.rolname AS member_role,
       parent_role.rolname AS inherited_from
  FROM pg_auth_members am
  JOIN pg_roles member_role ON member_role.oid = am.member
  JOIN pg_roles parent_role ON parent_role.oid = am.roleid
 WHERE member_role.rolname = 'jp2_commerce_definer'
 ORDER BY inherited_from;

-- [DIAG-4] Privilégios PUBLIC (hereditários por qualquer role)
SELECT '[DIAG-4] users.status via PUBLIC' AS diagnostic,
       grantee, table_schema, table_name, column_name, privilege_type
  FROM information_schema.column_privileges
 WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'status'
   AND grantee = 'PUBLIC' AND privilege_type = 'UPDATE';

SELECT '[DIAG-4] user_roles.revoked_at via PUBLIC' AS diagnostic,
       grantee, table_schema, table_name, column_name, privilege_type
  FROM information_schema.column_privileges
 WHERE table_schema = 'public' AND table_name = 'user_roles' AND column_name = 'revoked_at'
   AND grantee = 'PUBLIC' AND privilege_type = 'UPDATE';

SELECT '[DIAG-4] user_roles.revoked_by via PUBLIC' AS diagnostic,
       grantee, table_schema, table_name, column_name, privilege_type
  FROM information_schema.column_privileges
 WHERE table_schema = 'public' AND table_name = 'user_roles' AND column_name = 'revoked_by'
   AND grantee = 'PUBLIC' AND privilege_type = 'UPDATE';

SELECT '[DIAG-4] table-level UPDATE via PUBLIC' AS diagnostic,
       grantee, table_schema, table_name, privilege_type
  FROM information_schema.table_privileges
 WHERE table_schema = 'public' AND table_name IN ('users', 'user_roles')
   AND grantee = 'PUBLIC' AND privilege_type = 'UPDATE';

-- [DIAG-5] team_invites — distinguir AUSÊNCIA DA TABELA × AUSÊNCIA DE PRIVILÉGIO.
-- A forma por nome ('public.team_invites') faria has_table_privilege lançar erro
-- "relation does not exist" quando a tabela está ausente — a forma por regclass
-- (to_regclass) devolve NULL e o gate explícito distingue os dois estados:
SELECT '[DIAG-5] team_invites (tabela ausente = estado pré-migration; não consulta privilégio)' AS diagnostic,
       to_regclass('public.team_invites') IS NULL AS team_invites_absent,
       CASE WHEN to_regclass('public.team_invites') IS NULL THEN 'TEAM_INVITES_ABSENT'
            WHEN has_table_privilege('jp2_runtime', to_regclass('public.team_invites'), 'SELECT') THEN 'RUNTIME_SELECT_PRESENT'
            ELSE 'RUNTIME_SELECT_ABSENT' END AS runtime_select_invites,
       CASE WHEN to_regclass('public.team_invites') IS NULL THEN 'TEAM_INVITES_ABSENT'
            WHEN has_table_privilege('jp2_commerce_definer', to_regclass('public.team_invites'), 'SELECT') THEN 'DEFINER_SELECT_PRESENT'
            ELSE 'DEFINER_SELECT_ABSENT' END AS definer_select_invites,
       CASE WHEN to_regclass('public.team_invites') IS NULL THEN 'TEAM_INVITES_ABSENT'
            WHEN has_table_privilege('jp2_commerce_definer', to_regclass('public.team_invites'), 'INSERT') THEN 'DEFINER_INSERT_PRESENT'
            ELSE 'DEFINER_INSERT_ABSENT' END AS definer_insert_invites,
       CASE WHEN to_regclass('public.team_invites') IS NULL THEN 'TEAM_INVITES_ABSENT'
            WHEN has_table_privilege('jp2_commerce_definer', to_regclass('public.team_invites'), 'UPDATE') THEN 'DEFINER_UPDATE_PRESENT'
            ELSE 'DEFINER_UPDATE_ABSENT' END AS definer_update_invites;

-- ---------------------------------------------------------------------------
-- [GATE-DIAG] Parar se a origem NÃO for um grant de coluna direto e único.
--  - Table-level UPDATE no definer  → NÃO revogar aqui (investigação humana)
--  - PUBLIC caminho                  → NÃO revogar aqui (investigação humana)
--  - Herança via jp2_runtime          → NÃO revogar aqui (investigação humana)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF has_table_privilege('jp2_commerce_definer', 'public.users', 'UPDATE') THEN
    RAISE EXCEPTION '[10.3] ABORT: table-level UPDATE detectado em public.users para jp2_commerce_definer — escopo maior que o grant de coluna; NÃO revogar sem investigação do Diretor';
  END IF;
  IF has_table_privilege('jp2_commerce_definer', 'public.user_roles', 'UPDATE') THEN
    RAISE EXCEPTION '[10.3] ABORT: table-level UPDATE detectado em public.user_roles para jp2_commerce_definer — escopo maior que o grant de coluna; NÃO revogar sem investigação do Diretor';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.column_privileges
     WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'status'
       AND grantee = 'PUBLIC' AND privilege_type = 'UPDATE'
  )
  OR EXISTS (
    SELECT 1 FROM information_schema.column_privileges
     WHERE table_schema = 'public' AND table_name = 'user_roles' AND column_name IN ('revoked_at', 'revoked_by')
       AND grantee = 'PUBLIC' AND privilege_type = 'UPDATE'
  )
  OR EXISTS (
    SELECT 1 FROM information_schema.table_privileges
     WHERE table_schema = 'public' AND table_name IN ('users', 'user_roles')
       AND grantee = 'PUBLIC' AND privilege_type = 'UPDATE'
  ) THEN
    RAISE EXCEPTION '[10.3] ABORT: os colunas conflitantes têm privilégio PUBLIC — um REVOKE do definer seria ineficaz; investigar o path PUBLIC antes';
  END IF;
  IF has_column_privilege('jp2_runtime', 'public.users', 'status', 'UPDATE')
     OR has_column_privilege('jp2_runtime', 'public.user_roles', 'revoked_at', 'UPDATE')
     OR has_column_privilege('jp2_runtime', 'public.user_roles', 'revoked_by', 'UPDATE') THEN
    RAISE EXCEPTION '[10.3] ABORT: jp2_runtime carrega os privilégios conflitantes (herança do definer) — investigar a role-mãe antes de qualquer REVOKE';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- [FIX] Revogar APENAS os grants de coluna confirmados (idempotente).
-- pix_commerce (INSERT em users/user_roles) e grants de coupons permanecem.
-- ---------------------------------------------------------------------------
REVOKE UPDATE ("status") ON "users" FROM jp2_commerce_definer;
REVOKE UPDATE ("revoked_at", "revoked_by") ON "user_roles" FROM jp2_commerce_definer;

-- ---------------------------------------------------------------------------
-- [GATE-FINAL] Prova de que os privilégios foram removidos antes do COMMIT.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF has_column_privilege('jp2_commerce_definer', 'public.users', 'status', 'UPDATE') THEN
    RAISE EXCEPTION '[10.3] ABORT: users.status continua com privilégio UPDATE — nada foi commitado';
  END IF;
  IF has_column_privilege('jp2_commerce_definer', 'public.user_roles', 'revoked_at', 'UPDATE') THEN
    RAISE EXCEPTION '[10.3] ABORT: user_roles.revoked_at continua com privilégio UPDATE — nada foi commitado';
  END IF;
  IF has_column_privilege('jp2_commerce_definer', 'public.user_roles', 'revoked_by', 'UPDATE') THEN
    RAISE EXCEPTION '[10.3] ABORT: user_roles.revoked_by continua com privilégio UPDATE — nada foi commitado';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- [VERIFY] Pós-verificação: privilégios efetivos e ACLs de coluna
-- ---------------------------------------------------------------------------
SELECT '[VERIFY-1] users.status (efetivo pós-REVOKE)' AS verification,
       has_column_privilege('jp2_commerce_definer', 'public.users', 'status', 'UPDATE') AS status_update_definer;
SELECT '[VERIFY-2] user_roles.revoked_at (efetivo pós-REVOKE)' AS verification,
       has_column_privilege('jp2_commerce_definer', 'public.user_roles', 'revoked_at', 'UPDATE') AS revoked_at_definer;
SELECT '[VERIFY-3] user_roles.revoked_by (efetivo pós-REVOKE)' AS verification,
       has_column_privilege('jp2_commerce_definer', 'public.user_roles', 'revoked_by', 'UPDATE') AS revoked_by_definer;

SELECT '[VERIFY-4] ACLs de coluna restantes no definer (esperado: 0 linhas)' AS verification,
       grantee, table_schema, table_name, column_name, privilege_type
  FROM information_schema.column_privileges
 WHERE table_schema = 'public' AND table_name IN ('users', 'user_roles')
   AND grantee = 'jp2_commerce_definer'
   AND privilege_type = 'UPDATE'
 ORDER BY table_name, column_name;

COMMIT;

-- ============================================================================
-- REVERSÃO (somente após validação efetiva da reconciliação e aprovação do
-- Diretor — NUNCA como rollback casual pós-migration; o grant será re-concedido
-- pela migration pendente 20261229110000_team_invites_runtime_grants):
--
--   GRANT UPDATE ("status") ON "users" TO jp2_commerce_definer;
--   GRANT UPDATE ("revoked_at", "revoked_by") ON "user_roles" TO jp2_commerce_definer;
--
-- Se a reconciliação já tiver sido aplicada pela Etapa A (migration oficial),
-- re-conceder estes grants NÃO é necessário: a migration re-concederá todos.
-- ============================================================================
