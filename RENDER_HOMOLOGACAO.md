# Homologação privada — topologia Neon (Masterplay)

Guia operacional da homologação privada da Masterplay sobre Neon. Esta é a arquitetura aprovada pelo Diretor: **Neon, direto, sem pooler**, não o PostgreSQL hospedado no Render. Nenhum recurso remoto foi provisionado, aplicado ou validado por este documento — tudo aqui é preparação local + orientação do procedimento manual.

## 1. Estado e aceite

Esta homologação executa dados sintéticos da Masterplay em uma instância Neon aprovada, sem liberar operação real. O harness local (`corepack pnpm test:render`) é uma bateria **offline** de contrato da topologia Neon: recusa `DATABASE_SSL` não verify-full, divergente do hostname aprovado, pooler, database errada, usuário admin/runtime errado, flags inseguras e bloqueio de migrations/seeds quando a identidade Neon não é validada — e aceita a configuração Neon correta. O harness **não** abre socket, não cria cliente pg e não simula nenhuma conexão real: validação de certificado e conectividade contra o endpoint Neon real dependem de um passo remoto posterior e não autorizado. Nenhuma migração, seed, deploy, sincronização ou commit remoto foi executado.

A homologação **não representa** aceite para produção, bancos compartilhados, dados reais, aprovação jurídica, contrato, venda ou gates G2–G8.

## 2. Topologia e significado de “privada”

```text
Browser ──HTTPS──> Web Next ──proxy server-side HTTPS──> API Nest
                       │                          │
                       └──── mesmo origin /api/v1 ─┘
                                                            │
                                            conexão direta + TLS verify-full
                                                            ▼
                                              Neon (branch production, neondb)
```

- O browser chama somente `/api/v1` na origem da Web. `API_PROXY_URL` fica somente no servidor Next.
- Web e API são serviços web; não dependem de rede privada do Render. "Privada" significa controle pela aplicação (login+MFA), não isolamento de rede.
- A API nunca acessa o banco com a credencial administradora. Ela deriva uma conexão least-privilege (`jp2_runtime`) por derivação, e o bootstrap valida o destino Neon antes de qualquer operação de escrita.
- Roles PostgreSQL são compartilhadas pelo cluster inteiro: não executar nenhuma ação de role em uma instância compartilhada.

## 3. Neon aprovado pelo Diretor

| Campo | Valor |
|---|---|
| Projeto Neon | `JP2-TICKET-EVENTOS` |
| Project ID | `empty-recipe-43074902` |
| Branch | `production` (`br-twilight-bar-bm2xc0jv`) |
| Região | AWS US East 1 (`us-east-1`) |
| PostgreSQL | 18.7 |
| Database | `neondb` |
| Roles | admin `neondb_owner` (owner do banco), runtime `jp2_runtime` |
| Host direto | `ep-rough-boat-bm7g7ydr.c-18.us-east-1.aws.neon.tech` |
| Pooler | **não utilizar** — a conexão por `-pooler` é rejeitada |

Regras inegociáveis para essa topologia:

- O hostname **deve** ser exato: `ep-rough-boat-bm7g7ydr.c-18.us-east-1.aws.neon.tech`.
- O hostname **deve** terminar em `.neon.tech`.
- O hostname **não** pode conter `-pooler`.
- A conexão **deve** ser direta, nunca por pooler.
- TLS **deve** ser `verify-full` (validação de certificado e hostname). `disable`, `require` e `no-verify` são rejeitados pelo bootstrap.
- A database **deve** ser `neondb`; a role administrativa **deve** ser `neondb_owner`; a role runtime **deve** ser `jp2_runtime`.

## 4. O que a homologação permite e bloqueia

### Permitido

- Login exclusivo de `master@masterplay.local` com a senha `HOMOLOGACAO_MASTER_PASSWORD`.
- Enrollment e verificação TOTP; leitura dos dados sintéticos após o MFA.
- Rotação e logout de sessão, rate limit e auditoria de identidade.
- Bootstrap administrativo idempotente de catálogos e dados sintéticos, serializado por advisory lock, precedido por validação explícita do destino Neon e do marcador HMAC.

### Bloqueado

- Qualquer outra identidade, mesmo uma sessão pré-existente de banco reutilizado.
- Leitura de dados sem sessão ou sem MFA verificada.
- Toda mutação de organizadores, eventos, contratos, documentos, aprovações e vendas: `503 REAL_WORKFLOW_LOCKED`.
- Downloads documentais na homologação: gravam auditoria de negócio; retornam `503 REAL_WORKFLOW_LOCKED`.
- `SEED_DEV_USERS=true`, `ENABLE_REAL_APPROVALS=true`, plaintext PostgreSQL.
- Qualquer migration, seed ou alteração de schema em qualquer banco que não seja o Neon aprovado.

## 5. Roles existentes — não alterar

As roles já foram criadas e verificadas no Neon. **Não executar SQL para recriar, alterar ou rotacionar estas roles**:

| Role | Atributos |
|---|---|
| `jp2_runtime` | LOGIN, NOSUPERUSER, NOCREATEROLE, NOCREATEDB, NOINHERIT, NOBYPASSRLS |
| `jp2_commerce_definer` | NOLOGIN, NOSUPERUSER, NOCREATEROLE, NOCREATEDB, INHERIT, NOBYPASSRLS |

Memberships verificadas (não reexecutar):

- `jp2_commerce_definer` herda `jp2_runtime`.
- `neondb_owner` herda `jp2_commerce_definer`.
- `jp2_runtime` **não** herda `jp2_commerce_definer`.

O bootstrap somente verifica essas roles; nunca as cria, altera ou rotaciona.

## 6. Variáveis necessárias

### 6.1 Variável não secreta obrigatória

| Variável | Valor |
|---|---|
| `NEON_EXPECTED_HOST` | `ep-rough-boat-bm7g7ydr.c-18.us-east-1.aws.neon.tech` |

`NEON_EXPECTED_HOST` é a única variável de configuração Neon que o bootstrap valida explicitamente. Ela é **não secreta**: contém apenas o hostname direto aprovado, sem senha, token ou connection string. Não deve ser registrada em commits ou documentos com qualquer outro valor.

### 6.2 Variáveis essenciais

| Variável | Tipo | Observação |
|---|---|---|
| `DATABASE_URL` | secret | URL administrativa Neon: `postgresql://neondb_owner:<senha>@ep-rough-boat-bm7g7ydr.c-18.us-east-1.aws.neon.tech/neondb` |
| `RUNTIME_DATABASE_PASSWORD` | secret | Senha de `jp2_runtime`; 16–128 caracteres. Nunca na Web/public. |
| `AUTH_ENCRYPTION_KEY` | secret | Base64 de 32 bytes. Gerada pelo Render (`generateValue: true`) ou fornecida pelo Diretor. |
| `DATABASE_SSL` | literal | `verify-full` — exigência do bootstrap. |
| `HOMOLOGACAO_MODE` | literal | `true` — obrigatória. |
| `HOMOLOGACAO_SEED` | literal | `true` — obrigatória. |
| `HOMOLOGACAO_MASTER_PASSWORD` | secret | Senha da conta da homologação; 12–128 caracteres. |
| `ENABLE_REAL_APPROVALS` | literal | `false` — obrigatória. |
| `SEED_DEV_USERS` | literal | `false` — obrigatória. |
| `APP_ORIGINS` / `WEB_ORIGIN` | literal | URL `https://` da Web, sem barra final. Confirmada após o primeiro sync. |
| `API_PROXY_URL` | secret derivado | Somente no servidor Next; rota `/api/v1` same-origin. |
| `PORT` | literal | `10000` (padrão dos planos free do Render). |

Não registrar em chat, commits, `.env`, repositório ou blueprint: senhas, tokens, connection strings com credenciais, MFA secrets (`HOMOLOGACAO_TOTP_SECRET`), nem valores secretos anexados a erros.

**Ponto de atenção do Diretor:** `render.yaml` já declara a topologia Neon (host direto aprovado, `DATABASE_SSL=verify-full`, `NEON_EXPECTED_HOST` no blueprint — nunca segredos), sem seção `databases:` nem referência a PostgreSQL do Render. O blueprint **ainda não foi sincronizado/aplicado** no Render e as variáveis **não estão comprovadas na interface**: o Diretor decide separadamente quando sincronizar o Blueprint e confirmar `DATABASE_URL`, `RUNTIME_DATABASE_PASSWORD` e demais segredos. Não assumir nem afirmar que o ambiente Neon está no ar.

## 7. Ordem efetiva do bootstrap (`scripts/render/bootstrap.mjs`)

> **Nota (bancos existentes — Mission 3):** o **start da aplicação normal** não
> executa mais o bootstrap — o Start Command da API (`render.yaml`) é
> `node scripts/render/preflight.mjs && node scripts/render/start-api.mjs`.
> O bootstrap permanece como caminho dedicado para **bancos vazios/dedicados**
> (Mission 2). O banco Neon existente é migrado e provisionado pelo **fluxo
> operacional manual** (`.github/workflows/homologacao-controlled-flow.yml`,
> Etapa A/B — ver [RENDER_HOMOLOGACAO_MIGRATION.md](RENDER_HOMOLOGACAO_MIGRATION.md)).

1. Validar flags de homologação: `HOMOLOGACAO_MODE=true`, `HOMOLOGACAO_SEED=true`, `ENABLE_REAL_APPROVALS=false`, `SEED_DEV_USERS=false`.
2. Exigir `DATABASE_SSL=verify-full`.
3. Carregar configuração de conexão (`DATABASE_URL`, `RUNTIME_DATABASE_PASSWORD`, `AUTH_ENCRYPTION_KEY`, `NEON_EXPECTED_HOST`).
4. Derivar conexão runtime (`jp2_runtime`, mesma host/database, senha derivada).
5. **Executar `assertNeonHomologacaoTarget`** — hostname, database, roles, TLS, identidade — **antes de qualquer advisory lock ou operação de escrita**.
6. Advisory lock (`841917231`) e verificação de role runtime (`ensureRuntimeRole`).
7. Preflight de banco dedicado (`assertDedicatedHomologacaoDatabase`).
8. `prisma migrate deploy`.
9. Inicializar ou verificar o marcador HMAC (`initializeHomologacaoDatabaseMarker`).
10. Base seed.
11. Seed sintético de homologação.
12. Efetuar o start de produção com a credencial runtime.

Nenhuma migration, seed ou advisory lock pode ocorrer antes da validação de identidade Neon. O bootstrap **não** cria, altera, rotaciona ou atribui roles.

## 8. Proteções contra banco errado

Três camadas sucessivas, ordenadas do mais externo ao mais interno:

1. **Validação de destino Neon** (`assertNeonHomologacaoTarget`) — hostname exato `.neon.tech` sem `-pooler`, database `neondb`, roles `neondb_owner`/`jp2_runtime`, TLS `verify-full`, identidade real via `SELECT current_database(), current_user`. Falha antes de qualquer conexão de lock.
2. **Preflight de banco dedicado** (`assertDedicatedHomologacaoDatabase`) — expõe schemas/tabelas/rotinas/tipos estranhos, resíduos desconhecidos e a identidade sintética esperada; compara o marcador HMAC.
3. **Marcador HMAC + recusa de colisões** — marcador vinculado à chave de criptografia, criado somente após migrations e antes do seed; resíduos de negócio recusados antes de qualquer escrita adicional.

Nenhum desses guarda substituem os outros. Um banco vazio **não** é considerado seguro apenas por estar vazio: precisa passar antes pela validação de identidade Neon.

## 9. Procedimento de validação local

Pré-requisito: repositório com `corepack pnpm install --frozen-lockfile --config.production=false`, Node 22.14+ e corepack 0.34.6.

```bash
# 1. Permissões
corepack pnpm permissions:check

# 2. Schema Prisma
corepack pnpm --filter @jp2/database validate

# 3. Blueprint (não modifica)
corepack pnpm render:validate

# 4. Docs
corepack pnpm docs:validate

# 5. Testes
corepack pnpm test                 # unit (8 pacotes)
corepack pnpm test:integration     # integration (embedded Postgres)
corepack pnpm test:render          # bateria offline de contrato Neon — ver nota abaixo
```

**Nota offline:** `test:render` executa bateria offline de contrato da topologia Neon — nada de certificado autoassinado local, nada de TLS requirement com hostname local, nada de cliente pg conectado. Passar o harness não prova conectividade nem validação de certificado do endpoint real: isso depende de um passo remoto posterior e não autorizado.

Testes não executáveis localmente (exigem o Neon aprovado e não autorizados nesta ordem):

- `assertNeonHomologacaoTarget` contra a instância real (TLS e identidade verificados via `SELECT current_database(), current_user`).
- Notação confirmada de `_prisma_migrations`, marcador HMAC e seed sintético após deploy.
- Primeiro acesso (login + MFA) e smoke remoto.

## 10. Limites de escopo e segurança

Não permitido por esta ordem:

- Migrations no Neon.
- Seeds no Neon.
- SQL manual no Neon.
- Criação ou alteração de roles.
- Alteração de senhas.
- Alteração de dados.
- Apply/Sync de Blueprint.
- Deploy Render.
- Commit, push, merge.
- Alteração em `main`.
- Alteração em produção.
- Alteração em arquivos não autorizados.

O Diretor **autoriza separadamente**:

- Sincronizar/aplicar o blueprint `render.yaml` no Render e definir os segredos reais na interface (`DATABASE_URL`, `RUNTIME_DATABASE_PASSWORD`, `HOMOLOGACAO_MASTER_PASSWORD`).
- Apply/Sync do Blueprint.
- Deploy da API e Web.
- Smoke remoto com credenciais da conta da homologação.
- Acesso à Neon via credencial administradora dedicada.

## 11. Recuperação e descarte

Como o banco Neon não tem backups gerenciados segundo contrato, a recuperação significa:

1. Recriar roles e memberships (por procedimento administrativo autorizado).
2. Recriar a instância Neon ou a branch aprovada.
3. Deixar o bootstrap (que valida Neon → lock → preflight dedicado → migrations → marcador → seed) aplicar tudo idempotente.
4. Efectuar pelo menos uma rotação controlada e confirmar o marcador HMAC.

Se uma interrupção ocorrer entre migrations e a gravação do marcador, ou se aparecer schema parcial/sem marcador, **não** consertar com seed ou marcador manual: recriar a instância Neon. Não editar o marcador para contornar.

## 12. Erros comuns

| Sintoma | Ação |
|---|---|
| `DATABASE_SSL must be verify-full` | Definir/sincronizar `DATABASE_SSL=verify-full` no Render **antes** do primeiro boot. |
| `NEON_EXPECTED_HOST is required` | Configurar a variável no Render ou validar localmente. |
| Hostname/database/user mismatch | Hostname ou identidade errada: conferir `DATABASE_URL`, `NEON_EXPECTED_HOST`, roles e senha. Não contornar. |
| `Runtime role jp2_runtime is missing` | Role ausente no Neon: parar e chamar o Diretor; não recriar manualmente. |
| `Origin/CSRF` inconsistente | Conferir `APP_ORIGINS`/`WEB_ORIGIN` e headers CSRF na Web/API. |
| `ORIGIN_DENIED`/`401 SESSION_REQUIRED` | Esperado na homologação; não é falha do banco. |
| `403 MFA_REQUIRED` | Concluir enrollment ou verificação de TOTP. |
| `503 REAL_WORKFLOW_LOCKED` | Lock esperado para negócio/download. |
| `Legacy homologação placeholder is still live` (Etapa B) | Placeholder legacy ACTIVE: ver §4.1 de RENDER_HOMOLOGACAO_MIGRATION.md — operação consolidada dry-run + `--confirm` (retiro + provisionamento em uma transação). |

## 13. Estado final do documento

Este documento reflete a topologia Neon aprovada. Atualizado para o fluxo
normal de startup sem bootstrap e para o fluxo operacional manual (Etapa A/B)
do Mission 3 — ver RENDER_HOMOLOGACAO_MIGRATION.md. Itens ainda **não** comprovados (e portanto não afirmados):

- Sincronização/aplicação do blueprint `render.yaml` no Render e a existência das variáveis `DATABASE_SSL=verify-full` e `NEON_EXPECTED_HOST` na interface.
- Segredos reais (`DATABASE_URL`, `RUNTIME_DATABASE_PASSWORD`, `HOMOLOGACAO_MASTER_PASSWORD`) na interface do Render.
- Primeira conexão real com o endpoint Neon (TLS e identidade via `SELECT current_database(), current_user`), após deploy.
- Primeiro login, enrollment de MFA e smoke remoto.
- Fluxo Pix/Mercado Pago real (G2–G8).

Estes itens dependem de autorização, configuração e validação do Diretor.
