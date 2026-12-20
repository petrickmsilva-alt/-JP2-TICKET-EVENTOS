# Homologação privada no Render — plano free

## 1. Estado e aceite

Este guia prepara uma homologação **somente dados sintéticos da homologação**, sem modernizar a interface e sem habilitar operação real. O harness `corepack pnpm test:render` cobre builds, migrations, seeds repetidos, API/Web de produção, TLS obrigatório, login+MFA, RLS, locks, rotação de sessão/senha, marcador dedicado e recusa de colisões/resíduos. Install limpo e as demais suites são registrados separadamente no [relatório de estado](docs/implementation/PHASE_0_1_STATUS.md).

**Nenhum recurso remoto foi criado, alterado ou validado durante essa preparação.** Build remoto, rede do Render, privilégios do owner, URLs, TLS real do Render, Blueprint e smoke público ainda precisam ser verificados no Dashboard. O projeto de destino informado é `prj-dcio7e2vcj2c73c15hmg`; no início desta preparação ele estava sem recursos. Confirme esse destino antes de qualquer ação destrutiva ou adoção de recurso existente.

A homologação não representa aceite para banco compartilhado, dados reais, aprovação jurídica, contrato, venda ou produção G2–G8.

## 2. Topologia e significado de “privada”

```text
Browser ──HTTPS──> Web Next público ──proxy server-side HTTPS──> API Nest pública
                       │                                           │
                       └─────────── mesmo origin /api/v1 ──────────┘
                                                                   │
                                                             URL interna/TLS
                                                                   ▼
                                                      PostgreSQL Render privado
```

- O browser chama somente `/api/v1` na origem da Web. `API_PROXY_URL` fica somente no servidor Next.
- Web services free **não recebem tráfego da rede privada**, embora possam enviá-la a datastores na mesma região. Por isso a Web usa a URL HTTPS pública da API, e não `fromService.hostport`; a API, por sua vez, alcança o PostgreSQL pela URL interna.
- A API usa `fromDatabase.connectionString`, que é a URL interna do PostgreSQL. Build não acessa o banco; preflight, migrations e seed ocorrem no start da instância, que pode enviar tráfego privado na mesma região/workspace.
- **“Privada” significa controle da aplicação, não rede privada.** As URLs Web e API são públicas; health e login são alcançáveis anonimamente. Não há IP allowlist dos web services free. Quem não possui a conta da homologação, a senha e o MFA não consegue ler os dados.
- Os guards valem também para chamadas diretas à API. CORS não é controle de acesso; CSRF, cookies, RBAC, MFA e RLS permanecem ativos. `NODE_ENV` não é rebaixado.

Referências: [rede privada](https://render.com/docs/private-network), [limites free](https://render.com/docs/free), [Blueprint](https://render.com/docs/blueprint-spec) e [PostgreSQL no Render](https://render.com/docs/postgresql-creating-connecting).

## 3. O que a homologação permite e bloqueia

### Permitido

- Login exclusivo de `master@masterplay.local` com a senha definida em `HOMOLOGACAO_MASTER_PASSWORD`.
- Enrollment e verificação TOTP; leitura dos dados sintéticos da homologação depois do MFA.
- Rotação e logout de sessão, rate limit de autenticação e auditoria necessária à identidade.
- Bootstrap administrativo idempotente de catálogos e dos registros sintéticos da homologação, serializado por advisory lock e precedido por validação do marcador dedicado e dos resíduos.

### Bloqueado

- Qualquer outra identidade, inclusive uma sessão que já existisse em um banco reutilizado.
- Leitura de dados sem sessão ou sem MFA verificada, inclusive a rota antes pública `/public/events/{slug}`.
- Toda mutação HTTP de organizadores, eventos, contratos, documentos, requisitos, aprovações e vendas: `503 REAL_WORKFLOW_LOCKED`.
- Downloads documentais no homologação: embora usem `GET`, gravam auditoria de negócio; portanto também retornam `503 REAL_WORKFLOW_LOCKED` antes do serviço. Fora do homologação, autorização e auditoria permanecem como antes.
- `SEED_DEV_USERS=true`, `ENABLE_REAL_APPROVALS=true`, plaintext PostgreSQL e uso da credencial administradora pela API.

O lock ocorre antes dos serviços de negócio e não cria auditoria/idempotency dessas operações. Escritas de sessão, MFA, rate limit e auditoria de autenticação são deliberadamente separadas das mutações de negócio.

## 4. Limites e custo do plano free

“Custo zero” vale somente dentro das cotas e sem recursos pagos. Monitorar **Billing → Monthly Included Usage** e configurar limite de gastos na workspace.

| Recurso | Limitação que afeta a homologação |
|---|---|
| Web free | Spin-down após 15 minutos sem tráfego; wake pode levar cerca de um minuto. filesystem efêmero perdido em restart/redeploy/spin-down; sem disco persistente, SSH ou one-off jobs. |
| Horas | 750 horas free por workspace/mês, compartilhadas pelos dois serviços; ao esgotar, a workspace pode suspender os serviços. |
| Tráfego/build | Bandwidth e pipeline minutes contam para as cotas da workspace; excesso pode gerar cobrança ou suspensão/bloqueio de builds. |
| PostgreSQL free | Somente uma instância free ativa por workspace; 1 GB de storage fixo; sem backups e sem pooling gerenciado; manutenção/restart podem ocorrer. |
| Expiração | O banco free expira 30 dias após criação. Há 14 dias de graça para upgrade pago; depois disso o banco e os dados são excluídos. |
| Documentos | `STORAGE_LOCAL_DIR=/tmp/jp2-homologacao-documents` é efêmero. A homologação não permite upload/download de negócio; não usar esse storage para arquivos reais ou duráveis. |

Sessões, MFA, rate limit e dados sintéticos da homologação estão no PostgreSQL, não no filesystem da Web. Ainda assim, expiram com o banco free. Não há RPO/RTO nem restauração gerenciada nesta homologação.

## 5. Pré-requisitos e seleção do projeto

1. Node 22.14.0, Corepack 0.34.6, `psql` compatível com PostgreSQL 17 e acesso administrativo ao Render/GitHub. O Corepack 0.31.0 incluído no Node 22.14.0 não carrega o formato atual do pnpm 12.30.1; a CI e os builds do Blueprint fixam 0.34.6.
2. Revisar e publicar somente a branch `arena/1f183844-jp2-ticket-eventos` após a revisão de segurança. O Blueprint aponta para essa branch e está com `autoDeployTrigger: "off"`.
3. Confirmar no Dashboard que o projeto de destino é `prj-dcio7e2vcj2c73c15hmg` e escolher o ambiente correto. O YAML raiz não seleciona projeto por ID.
4. Verificar que a workspace não já possui outro PostgreSQL free ativo. Não excluir nem reutilizar um banco compartilhado para liberar cota.
5. Usar uma instância de banco **nova e dedicada**. Antes de migrations/seeds, o bootstrap recusa schemas adicionais, relações/routines/tipos estranhos, schema parcial, base não vazia sem marcador, identidades/catálogos desconhecidos e resíduos de negócio/idempotência. O marcador HMAC é criado somente após a confirmação de banco vazio e fica vinculado à `AUTH_ENCRYPTION_KEY`; não apontar para development/staging/compartilhado.
6. Recursos raiz mantêm o ambiente já atribuído nas próximas sincronizações. Se os novos serviços nascerem ungrouped, movê-los para o projeto/ambiente pretendidos e confirmar que nenhuma política de isolamento bloqueia a rede privada necessária.
7. Não gerenciar o mesmo recurso por dois Blueprints. A Specification informa que usar o nome de um recurso existente faz o Render tentar aplicar a configuração a ele; não presumir criação separada, sufixo ou adoção segura. Se houver colisão de nomes, parar e revisar cada recurso, sua configuração e seus backups antes de qualquer sincronização.

Referência: [projetos e ambientes](https://render.com/docs/projects) e [adoção de recursos](https://render.com/docs/infrastructure-as-code#adding-an-existing-resource).

## 6. Provisionamento administrativo do banco e dos roles

O owner do Render **não é presumido** ter `CREATEROLE`, e o Render não oferece superuser. O bootstrap somente verifica `jp2_runtime`, `jp2_commerce_definer` e suas memberships; nunca os cria ou altera. Se o owner não tiver privilégio suficiente, é necessário um administrador PostgreSQL com esse privilégio ou o suporte do Render. Não contornar isso usando a credencial administradora na API. Roles PostgreSQL valem para o cluster inteiro: não executar esse provisionamento em uma instância compartilhada.

O definer é `NOLOGIN` e owner do schema/funções `SECURITY DEFINER` do comércio. A herança é somente `jp2_commerce_definer → jp2_runtime` (o definer usa as policies do runtime) e `jp2_admin → jp2_commerce_definer` (o administrador de migrations pode alterar o owner). `jp2_runtime` **não** herda o definer, não recebe `CREATE` no schema `jp2_commerce` e não recebe INSERT direto em `users/user_roles`.

### 6.1 Criar o banco dedicado antes dos serviços

Criar manualmente no projeto/ambiente escolhido:

| Campo | Valor |
|---|---|
| Name | `jp2-homologacao-db` |
| Database | `jp2_homologacao` |
| User | `jp2_admin` |
| PostgreSQL | 17 |
| Region | `ohio`, mesma região dos serviços |
| Plan/storage | Free, 1 GB |
| Pooling | nenhum; usar conexão direta |

Temporariamente permitir somente o IP administrativo atual para usar a **External Connection URL**. Não usar a internal URL fora do Render. Na URL externa, manter o hostname completo e acrescentar `sslmode=verify-full` (`?` antes, ou `&` se já houver query); o certificado é gerenciado pelo Render. Se a validação de certificado/hostname falhar, parar e contatar o suporte — não cair para `require` nem usar IP no lugar do hostname. O modo `require` sem validação é somente para a URL interna autoassinada. Não clicar em **New default credential** para criar `jp2_runtime`: isso troca a credencial default/admin, não configura o papel least-privilege e pode alterar referências do Blueprint.

### 6.2 Criar os roles uma única vez

Em um shell Bash descartável, os valores são lidos sem echo e existem apenas transitoriamente no processo administrativo. Não salvá-los em `.env`, histórico, chat ou arquivo SQL. O armazenamento durável das senhas da aplicação deve ser somente nos segredos do Render.

```bash
trap 'unset DATABASE_URL RUNTIME_DATABASE_PASSWORD HOMOLOGACAO_MASTER_PASSWORD HOMOLOGACAO_TOTP_SECRET' EXIT
read -rsp 'External admin URL with sslmode=verify-full: ' DATABASE_URL; echo; export DATABASE_URL
read -rsp 'New runtime password (16-128 chars): ' RUNTIME_DATABASE_PASSWORD; echo; export RUNTIME_DATABASE_PASSWORD

psql "$DATABASE_URL" <<'SQL'
SELECT current_user, current_database(),
  (SELECT rolsuper OR rolcreaterole FROM pg_roles WHERE rolname = current_user) AS can_create_role,
  EXISTS (SELECT FROM pg_roles WHERE rolname = 'jp2_runtime') AS runtime_exists,
  EXISTS (SELECT FROM pg_roles WHERE rolname = 'jp2_commerce_definer') AS definer_exists;
SQL
```

Continuar somente se a consulta mostrar `can_create_role = t`, `runtime_exists = f` e `definer_exists = f`, além do banco/usuário dedicados esperados. Se mostrar `f` em `can_create_role`, parar e envolver um administrador/suporte; se algum role já existir, não recriar nem alterar: validar atributos/memberships com um administrador antes de prosseguir. Confirmadas essas condições na instância nova, executar:

```bash
psql "$DATABASE_URL" <<'SQL'
\getenv runtime_password RUNTIME_DATABASE_PASSWORD
CREATE ROLE jp2_runtime WITH
  LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS
  PASSWORD :'runtime_password';
CREATE ROLE jp2_commerce_definer WITH
  NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB INHERIT NOBYPASSRLS;
GRANT jp2_runtime TO jp2_commerce_definer;
GRANT jp2_commerce_definer TO CURRENT_USER;
SQL
```

Se a criação for feita por um administrador diferente do owner `jp2_admin` que executará as migrations, esse administrador deve conceder explicitamente `GRANT jp2_commerce_definer TO jp2_admin`; não conceder o definer a `jp2_runtime`. O preflight comprova as três memberships e os atributos antes do deploy.

Em uma rotação posterior, um administrador autorizado deve usar procedimento revisado de `ALTER ROLE ... PASSWORD` e atualizar o segredo do Render; o bootstrap deliberadamente não executa `ALTER ROLE`.

### 6.3 Executar o preflight externo antes do Blueprint

Depois do install congelado do repositório, no mesmo shell administrativo:

```bash
export NODE_ENV=production
export DATABASE_SSL=verify-full
corepack pnpm render:preflight
```

Não aplicar o Blueprint a menos que o JSON contenha `"ready": true` e comprove:

- `schemaCreate`, `databaseConnect` e `databaseCreate` do administrador;
- `runtimeRoleExists` e `runtimeRoleSafe`;
- `commerceDefinerExists` e `commerceDefinerSafe` (NOLOGIN, heranças na direção correta e admin capaz de alterar o definer);
- `runtimeAuthentication: true`;
- `tlsActive` e `runtimeTlsActive: true`;
- `administratorCertificateAuthorized`, `runtimeCertificateAuthorized` e `certificateVerified: true` no acesso externo com `verify-full`.

`administratorCanCreateRoles: false` é apenas informativo quando um administrador já criou o papel; não é motivo para contornar o preflight. No start interno posterior, `certificateVerified: false` é esperado com `require`: há criptografia, mas não autenticação do certificado autoassinado. Essa exceção não se aplica ao preflight externo; não trocar o modo externo para `require`/`no-verify` para fazer o JSON ficar verde.

Se faltarem privilégios, autenticação ou TLS, parar e corrigir administrativamente. Depois do preflight bem-sucedido, remover a regra temporária de IP; o `render.yaml` fixa `ipAllowList: []`.

## 7. Aplicar o Blueprint e os segredos

1. Revisar o plano: exatamente `jp2-homologacao-api`, `jp2-homologacao-web` e o banco dedicado `jp2-homologacao-db`, na branch/região/planos corretos, sem sufixos inesperados e sem disco/scaling/pre-deploy pago.
2. Vincular somente o banco dedicado recém-criado e deixar a criação dos dois web services para o Blueprint. Nomes existentes são correspondidos e têm a configuração aplicada. Revisar o plano antes de sincronizar; se houver qualquer colisão ou ambiguidade, parar em vez de duplicar ou alterar um recurso existente.
3. Fornecer nos segredos da API:
   - `RUNTIME_DATABASE_PASSWORD`: exatamente a senha administrativa do passo 6, com 16–128 caracteres;
   - `HOMOLOGACAO_MASTER_PASSWORD`: senha nova da conta da homologação, com 12–128 caracteres, diferente das senhas públicas de development;
   - `AUTH_ENCRYPTION_KEY`: manter `generateValue: true`, que gera o valor Base64 de 32 bytes exigido.
4. Confirmar `DATABASE_SSL=require`, `HOMOLOGACAO_MODE=true`, `HOMOLOGACAO_SEED=true`, `SEED_DEV_USERS=false` e `ENABLE_REAL_APPROVALS=false`.
5. Confirmar que `APP_ORIGINS` e `WEB_ORIGIN` são exatamente a URL HTTPS atribuída à Web, sem barra final. O valor inicial presumido é `https://jp2-homologacao-web.onrender.com`; se houver sufixo/domínio diferente, corrigir esses valores antes do login. `API_PROXY_URL` vem de `RENDER_EXTERNAL_URL` da API.
6. Fazer deploy manual da API e inspecionar os logs na ordem: preflight interno `ready:true`, roles verificados, validação dedicada, cinco migrations, marcador inicializado/verificado **antes do seed**, base seed, homologação seed e start de produção. Depois fazer deploy manual da Web.
7. Confirmar no build remoto que o install congelado preservou as devDependencies e que API/Web compilaram. Os testes limpos locais e seus resultados datados estão no relatório de estado; repeti-los após qualquer mudança não substitui os logs do Render, que são os únicos a comprovar a rede e o compute reais do build.

O start executa `preflight -> bootstrap com advisory lock e validação dedicada -> start-api`. O wrapper da API remove `DATABASE_URL`, `RUNTIME_DATABASE_PASSWORD`, `HOMOLOGACAO_MASTER_PASSWORD`, `HOMOLOGACAO_TOTP_SECRET`, `HOMOLOGACAO_SEED` e `SEED_DEV_USERS` do processo filho. A API usa somente `RUNTIME_DATABASE_URL` derivada para `jp2_runtime`; `AUTH_ENCRYPTION_KEY` permanece necessária somente para criptografar/descriptografar MFA e campos sensíveis.

## 8. Primeiro acesso e MFA

1. Abrir a URL HTTPS da Web e entrar com `master@masterplay.local` e o segredo de `HOMOLOGACAO_MASTER_PASSWORD`.
2. Selecionar **Configurar TOTP**, registrar a URI em um authenticator e confirmar o código de seis dígitos.
3. Somente depois disso os painéis de leitura e a consulta do evento homologação são liberados.
4. As contas `operator@masterplay.local`, `approver@masterplay.local` e `publisher@masterplay.local` existem apenas para segregação de funções em dados sintéticos; estão inativas, sem senha e sem papéis, sessões ou MFA ativos.

Não enviar senha, URI de provisionamento ou seed TOTP pelo chat. A interface não persiste a senha.

## 9. Smoke remoto

O smoke mínimo exige health, negação anônima e login:

```bash
export WEB_URL='https://URL-ATRIBUIDA-DA-WEB.onrender.com'
read -rsp 'Homologação master password: ' HOMOLOGACAO_MASTER_PASSWORD; echo; export HOMOLOGACAO_MASTER_PASSWORD
corepack pnpm render:smoke
unset HOMOLOGACAO_MASTER_PASSWORD
```

No primeiro acesso, antes do enrollment, o smoke para explicitamente após health/negação/login e pede para concluir o MFA na UI. Após enrollment, para cobrir também leitura autenticada e locks, fornecer transitoriamente o seed Base32 do authenticator **somente no processo local do smoke**:

```bash
read -rsp 'Homologação TOTP Base32 secret: ' HOMOLOGACAO_TOTP_SECRET; echo; export HOMOLOGACAO_TOTP_SECRET
corepack pnpm render:smoke
unset HOMOLOGACAO_TOTP_SECRET
```

Não colocar `HOMOLOGACAO_TOTP_SECRET` nas variáveis da Web/API nem no repositório. O smoke completo verifica cookie `Secure`/`HttpOnly`/`SameSite=Strict`, leitura da homologação, rejeição de outra conta e `503 REAL_WORKFLOW_LOCKED` em mutação e download. Cada passo TOTP só pode ser usado uma vez: se o código acabou de ser confirmado na UI, aguardar a próxima janela de 30 segundos antes do smoke para evitar `401 MFA_INVALID` por replay.

## 10. Rotação, recuperação e resolução de problemas

### Senha da conta da homologação

Alterar somente o segredo `HOMOLOGACAO_MASTER_PASSWORD` no Render e fazer deploy manual da API. Se o hash mudar, o seed revoga todas as sessões e enrollments MFA da conta master; será necessário configurar TOTP novamente. Repetir o bootstrap com a mesma senha preserva o MFA. A rotação não deve ser testada em banco compartilhado.

### Senha de `jp2_runtime`

Exige procedimento administrativo PostgreSQL autorizado para alterar o papel e atualização correspondente do segredo no Render, seguido de preflight e deploy. O bootstrap falha se a autenticação não funcionar; não faz ALTER automático.

### `AUTH_ENCRYPTION_KEY`

**Não trocar isoladamente.** MFA e campos sensíveis já criptografados precisam de recriptografia controlada. O marcador HMAC vinculado à chave faz o bootstrap recusar essa troca antes de migrations/seeds; não editar o marcador para contornar. Na homologação descartável, o procedimento seguro é recriar a instância dedicada, provisionar o papel/segredos e configurar MFA novamente. Perda da chave pode tornar dados ilegíveis.

### Erros comuns

| Sintoma | Ação |
|---|---|
| `runtimeRoleExists: false` | Executar o provisionamento administrativo do passo 6; se o owner não tiver privilégio, envolver administrador/suporte Render. |
| `commerceDefinerExists: false` ou `commerceDefinerSafe: false` | Parar: criar/corrigir somente por procedimento administrativo o definer NOLOGIN e as memberships do passo 6; nunca conceder o definer ao runtime. |
| `runtimeAuthentication: false` | Conferir senha do papel/segredo e modo TLS; rotacionar com procedimento autorizado. |
| TLS inativo ou fallback plaintext | Na API interna, manter `DATABASE_SSL=require` e URL direta; no acesso externo administrativo, exigir `verify-full`. O start de produção recusa `disable`. |
| `certificateVerified: false` no preflight externo | Parar: certificado/hostname não foi autenticado. Corrigir CA, hostname e `verify-full`; não usar `require` para contornar. |
| `Homologação bootstrap requires a new, dedicated database` | Confirmar instância nova, marcador e chave; inspecionar o detalhe sem apagar dados. Não executar seed manual nem marcar uma base compartilhada. |
| `ORIGIN_DENIED`/`CSRF_INVALID` | Conferir origin HTTPS exata em `APP_ORIGINS`/`WEB_ORIGIN`, cookies e header CSRF. |
| `401 SESSION_REQUIRED` anônimo | Resultado esperado no homologação. |
| `403 MFA_REQUIRED` | Concluir enrollment ou verificar TOTP; esperado antes do MFA. |
| `401 MFA_INVALID` no smoke | Aguardar a próxima janela de 30 segundos; o mesmo passo TOTP não pode ser reutilizado. |
| `503 REAL_WORKFLOW_LOCKED` | Lock esperado para negócio/download; não é falha do banco. |
| `503 DATABASE_UNAVAILABLE` no health | Investigar banco/rede/TLS; não contornar os guards. |
| `P2021`/tabelas ausentes | O bootstrap não concluiu no mesmo banco; inspecionar logs e não executar seed em outro banco. |
| `databases[0].diskSizeGB: plan Free cannot change disk size` | Remover `diskSizeGB` do banco free no `render.yaml`; o storage de 1 GB é fixo e não deve ser declarado. Publicar a correção e selecionar `arena/1f183844-jp2-ticket-eventos` no formulário do Blueprint, não `main`. |
| Página de loading | Aguardar o wake do serviço free e revisar logs de start/preflight. |

### Recuperação e descarte

Como o banco free não tem backups, a recuperação significa recriar a instância dedicada, os roles/memberships, os segredos e o MFA, e deixar o bootstrap aplicar migrations/seeds. Se uma interrupção ocorreu entre migrations e a gravação do marcador, ou aparecer schema parcial/sem marcador, não “consertar” com seed ou marcador manual: recriar a instância dedicada. Para encerrar, primeiro desvincular/remover o Blueprint para evitar recriação na sincronização; depois excluir somente os recursos dedicados confirmados. Remover uma definição do YAML não excluir o recurso remoto.

## 11. Verificação local reproduzível

```bash
export NODE_ENV=production NPM_CONFIG_PRODUCTION=false
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:5432/postgres'
export PRISMA_OFFLINE_STRICT=1 NEXT_TELEMETRY_DISABLED=1
npm install --global corepack@0.34.6
corepack enable
corepack pnpm install --frozen-lockfile --config.production=false
corepack pnpm permissions:check
corepack pnpm --filter @jp2/database validate
corepack pnpm render:validate
corepack pnpm docs:validate
corepack pnpm test:render
```

O harness usa PostgreSQL embarcado com certificado autoassinado e `hostssl` somente, owner `NOSUPERUSER NOCREATEROLE` e preflight antes do build. Recusa plaintext e certificado autoassinado em `verify-full`; testa TLS real com `require`, marcador antes do seed, recusa pré-migration de bases compartilhadas/parciais ou com routines/tipos estranhos e resíduos visíveis somente no contexto RLS interno, inclusive idempotência por principal. Ele não simula IAM, DNS, rede, CA pública ou privilégios do Render; por isso o preflight externo e o smoke público continuam sendo portas obrigatórias separadas.
