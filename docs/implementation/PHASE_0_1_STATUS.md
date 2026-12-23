# Foundation Fase 0 + Fase 1 — estado e evidências

**Data da verificação mais recente:** 2026-12-22 (UTC)
**Branch de trabalho:** `arena/1f183844-jp2-ticket-eventos`
**Status:** **Fase 0 e Fase 1 fechadas.** Aceite da direção autorizado em 2026-12-22 (PR #3, commit `4fb350e` — CI verde no push e no PR). Esta é a última verificação registrada antes do fechamento; itens de aceitação humana formal seguem listados na Seção 5.

Este documento registra apenas resultados observados no workspace. Não representa aceite de produto nem parecer jurídico, financeiro, de segurança ou operacional.

## 1. Implementado

| Fatia | Evidência no repositório |
|---|---|
| Monorepo e contratos | pnpm/Turborepo, TypeScript strict, packages `contracts`, `permissions` e `database`; apps `api` e `web`. |
| PostgreSQL/Prisma | Cinco migrations versionadas, adapter Prisma/pg, patch OID 19, RLS habilitado/forçado, FKs compostas, triggers de transição e append-only. |
| RBAC | 71 ações derivadas da matriz, 11 papéis técnicos, negação por padrão, escopo efetivo por organizador e MFA por ação/perfil. |
| Identidade | Argon2id, sessão opaca com hash, rotação/revogação, cookies HttpOnly, CSRF double-submit, TOTP com replay de step bloqueado e rate limit persistido. |
| Organizadores/contratos | Cadastro, submissão, validação, aprovação independente, versões otimistas, contratos explicitamente homologaçãos e auditoria. |
| Documentos | Requisitos versionados, upload PDF/PNG/JPEG até 5 MiB, validação de assinatura, SHA-256, storage local privado, revisão independente, download autorizado/auditado e paginação por cursor. |
| Eventos | Local, setores, tipos, lotes e inventários; revisão append-only; submissão, aprovação/rejeição, publicação e suspensão; SoD de criador/último editor. |
| Publicação/leitura pública | Bloqueio sem revisão aprovada, contrato ativo e documentos vigentes; migration de RLS e query pública sem relações internas. |
| Idempotência/auditoria | Lock transacional, hash canônico, replay e divergência de payload; INSERT de auditoria sem `RETURNING` para preservar a policy SELECT interna. |
| Web | Next.js com login/MFA, rotação/logout, cadastro público do catálogo (`/`, `/eventos/[slug]`), painel administrativo de leitura e **portal do organizador** (`/organizador`) com listagem de organizadores/eventos próprios, criação de evento em rascunho, edição de rascunho/suspensão, idempotência e explicação de `events.publish` para o próprio organizador. Browser usa `/api/v1` relativo; Next proxia no servidor. |
| Contrato/CI | `docs/api/API_SPEC.yaml`, validador de refs/rotas/links e workflow `.github/workflows/ci.yml`. |
| Homologação Render, somente local | `render.yaml`, `RENDER_HOMOLOGACAO.md`, papel runtime separado, TLS explícito, marcador HMAC, guarda de banco dedicado/resíduos, conta única+MFA, locks de negócio e harness produção-like. Nenhum recurso remoto aplicado. |

## 2. Verificações executadas

A cadeia final foi executada em 2026-12-19 (UTC), com Node 22, Corepack 0.34.6, pnpm 12.30.1, `PRISMA_OFFLINE_STRICT=1` e `DATABASE_URL` homologação para geração offline. Para o Turbo localizar o package manager neste sandbox, foi usado um shim Corepack temporário em `.data/corepack-bin`, ignorado pelo Git; sem esse shim e sem o placeholder de `DATABASE_URL`, o lint para antes da análise. Os resultados abaixo são da árvore de trabalho, não de um deploy remoto.

| Comando | Resultado observado |
|---|---|
| `corepack pnpm permissions:check` | Exit 0; catálogo sincronizado com a matriz normativa, **71 ações**. |
| `corepack pnpm --filter @jp2/database validate` | Exit 0; schema Prisma válido. |
| `corepack pnpm lint` | Exit 0; **8 tasks** Turborepo. |
| `corepack pnpm typecheck` | Exit 0; **8 tasks**, cinco projetos. |
| `corepack pnpm build` | Exit 0; **5 tasks**, incluindo API e build Next de produção. |
| `corepack pnpm test` | Exit 0; **81 testes unitários**: API 55, web 7, database 13, permissions 4, contracts 2. |
| `corepack pnpm test:integration` | Exit 0; **8 testes de integração PostgreSQL** e **9 E2E em 4 arquivos**: auth 6, workflow 1, documents 1, commerce 1. |
| `corepack pnpm docs:validate` | Exit 0; **42 paths, 50 operações, 259 refs locais e 60 links Markdown**. |
| `corepack pnpm render:validate` | Exit 0; invariantes do Blueprint e ordem lock → papel/dedicação → migrations → marcador → seeds. |
| `node --check` nos scripts Render/harness e `git diff --check` | Exit 0. |
| `corepack pnpm test:render` | Exit 0; PostgreSQL embarcado, TLS 1.3, cinco migrations, marcador antes dos seeds, builds/API/Web de produção, login+MFA, RLS, locks, rotações, reseed e recusas negativas. |

Os logs de E2E contêm erros 4xx esperados e assertados (401, 403, 404, 409, 413 e 422); o exit code da suíte é zero. No harness, `require` criptografa sem autenticar o certificado autoassinado (`certificateVerified:false`, esperado no endpoint interno); plaintext e `verify-full` com esse certificado são recusados. O owner de teste não tem `CREATEROLE`, e os papéis são pré-criados pelo harness: isso não comprova provisionamento limpo nem privilégios do owner Render.

Na repetição final em 2026-12-19, uma cópia limpa sem `.git`, dependencies ou builds anteriores concluiu o install congelado com **352 pacotes reutilizados e `downloaded 0`**, além de permissions, Prisma, Blueprint/docs e builds API/Web com exit 0. Isso comprova somente a cópia local: a reutilização do store não comprova download, rede ou compute no Render.

A primeira execução da CI do PR parou no install, mas os logs remotos não puderam ser baixados neste sandbox (`EOF`). A reprodução local com o Corepack 0.31.0 incluído no Node 22.14.0 falhou ao procurar `pnpm/12.30.1/bin/pnpm.cjs`, ausente no formato atual do pnpm. CI e Blueprint passaram a fixar Corepack 0.34.6. Uma segunda cópia limpa, explicitamente com **Node 22.14.0 + Corepack 0.34.6 + pnpm 12.30.1**, executou install e toda a sequência da CI com exit 0 em 171,212 s, incluindo as suites e o harness Render.

**Nenhum smoke público, preflight externo ou provisionamento remoto foi executado.**

### Verificação de fechamento — 2026-12-22 (UTC, commit `4fb350e`, PR #3)

A cadeia foi reexecutada e o PR #3 passou na CI (push e PR, `verify` SUCCESS). O web passou a incluir o catálogo público (`/` → `/eventos/[slug]`), o portal do organizador (`/organizador`) e o admin (`/admin`), com `pnpm build` (Next 15, App Router) verde.

| Verificação | Resultado |
|---|---|
| `pnpm permissions:check` | Exit 0; 71 ações sincronizadas com a matriz normativa. |
| `pnpm docs:validate` | Exit 0; 42 paths, 50 operações, 259 refs, 61 links. |
| `pnpm render:validate` | Exit 0; invariantes do Blueprint preservadas. |
| `pnpm lint` | Exit 0; 8 tasks. |
| `pnpm typecheck` | Exit 0; 8 tasks (cinco projetos). |
| `pnpm build` | Exit 0; API e build Next de produção. |
| `pnpm test` | Exit 0; 8/8 tasks — API 55, web 7, database 13, permissions 4, contracts 2. |
| `pnpm test:integration` | Exit 0; 8/8 integração PostgreSQL e 9/9 E2E em 4 arquivos (auth 6, workflow 1, documents 1, commerce 1). |
| Web dev smoke (`web-b4ea8bb3`, porta via preview) | `/`, `/organizador`, `/admin` → 200; `/api/v1/public/events?limit=5` proxiado via web → 200 com projeção pública. |
| CI do PR #3 (push + PR) | `verify` SUCCESS em ambas as execuções. |

**Serviço local de web não é deploy:** preview local apenas para evidência; nenhuma chamada externa foi feita.

## 3. Cenários homologados por HTTP/banco

- Organizador A recebe 404 ao alterar ID para evento/documento de B; upload cross-tenant também é oculto pelo RLS.
- Organizador recebe 403 ao chamar aprovação/publicação diretamente.
- Criador e último editor recebem 403 ao tentar aprovar a própria revisão, inclusive master.
- Operadores privilegiados sem MFA verificado recebem 403; sessões revogadas recebem 401.
- Replay com a mesma chave retorna a mesma resposta; mesma chave com payload diferente retorna 409.
- Versão obsoleta retorna 409; edição invalida aprovação e preserva snapshots de revisão.
- Publicação sem contrato ou documento obrigatório retorna 422; após regularização, a mesma chave pode concluir porque a transação anterior foi revertida.
- Upload com MIME falsificado, assinatura inválida ou mais de 5 MiB é recusado; metadados não expõem `storageObjectKey`.
- Uploader não revisa o próprio documento; download anônimo é 401 e cross-tenant é 404.
- Evento não publicado é 404 na rota pública; evento publicado expõe somente a projeção permitida.
- Auditoria append-only e escopo de papel GLOBAL são verificados também diretamente no PostgreSQL.

## 4. Rastreabilidade RBAC da Fase 1

| Cenário | Estado nesta foundation |
|---|---|
| RBAC-T01 | Automatizado no workflow HTTP e na integração RLS. |
| RBAC-T05 | Automatizado (e2e + matriz): organizador chama `events.approve` diretamente → `403`. |
| RBAC-T05b | Automatizado: organizador publica o próprio evento que criou/editou → `403`; nenhuma transição. |
| RBAC-T05c | Automatizado: organizador publica evento de próprio escopo criado por outro agente (`DRAFT`/`SUSPENDED`) → `200`; contrato ativo e documentos exigidos satisfeitos. |
| RBAC-T06 | Automatizado para criador e último editor. |
| RBAC-T08 | **Pendente:** rotas de gestão de papéis, ledger e configuração financeira não fazem parte desta fatia. |
| RBAC-T09 | **Parcial:** append-only e escopo de papel testados no banco; autoescalonamento/edição de ledger não têm rotas administrativas nesta fatia. |
| RBAC-T15 | Automatizado: logout revoga e a sessão antiga recebe 401. |
| RBAC-T16 | Automatizado em permissions/authorization: permissão desconhecida ou sem concessão é negada. |
| RBAC-T17 | Automatizado: ação privilegiada sem MFA recebe 403 sem transição. |

## 5. Limites e trabalho restante

- O painel web passou a incluir catálogo público e portal do organizador com mutações (criação de rascunho, edição de rascunho/suspensão, suspensão e, quando autorizado, publicação com a guarda SoD); o admin (`/admin`) permanece **de leitura** — mutações administrativas continuam exercitadas pela API e pelo contrato OpenAPI.
- O **auto-publicação** de evento criado/editado pelo próprio organizador segue bloqueado (`403`, RBAC-T05b) pela invariante SoD — essa é a decisão de design adotada, não um bug. O portal explica o motivo e orienta pela aprovação interna; o E2E não altera a guarda.
- Storage local é adequado somente ao homologação. Object Storage privado, retenção, backup consistente de bytes e metadados, antivírus e operação são decisões de infraestrutura/G7.
- As verificações documentais falhas são transacionais com a operação; a trilha completa de todas as negações 422 e a retenção de auditoria precisam de revisão antes do aceite.
- Redis/BullMQ e MinIO existem no Compose como infraestrutura planejada, mas **não estão integrados** a esta foundation. Rate limit e idempotência usam PostgreSQL; documentos usam filesystem local.
- O vertical slice comercial (cadastro, catálogo, reserva, Orders/Pix, webhook, reconciliação, pedidos, ingressos e check-in) está implementado com provedor descartável; nenhum Mercado Pago real foi chamado e nenhuma venda real existe. Ver [PAYMENT_PROVIDERS.md](../operations/PAYMENT_PROVIDERS.md). Sem homologação real, split, repasse, reembolso, checkout para visitante, check-in offline ou módulos especializados.
- Aprovações e contratos reais permanecem bloqueados. Seeds e homologaçãos usam somente registros homologaçãos; G2–G8 continuam como gates posteriores.
- Não há registro de revisão humana, aceite da operação, deploy de produção, teste de restauração ou definição de metas de RPO/RTO.
- A preparação Render é somente local: provisionamento do banco/papel, validação externa `verify-full`, privilégios reais do owner, sync do Blueprint, build remoto e smoke público permanecem pendentes. O plano free não oferece backups nem garantia de permanência dos dados.

## 6. Fechamento da Fase 1

**Aceite autorizado pela direção em 2026-12-22** (PR #3, commit `4fb350e`, CI verde). A Fase 1 (operação administrativa) está fechada com:

- Cadastro, submissão, validação e aprovação independentes de organizadores (SoD, escopo, versões otimistas).
- Contratos e documentos privados (upload/validação/revisão independente/download autorizado/paginação).
- Categorias, locais, requisitos documentais e verificações documentais.
- Eventos, setores, tipos, lotes, preços e capacidades; submissão, aprovação/rejeição, publicação (SoD), suspensão.
- Publicação bloqueada sem versão aprovada, contrato ativo e documentos exigidos.
- Web: catálogo público + portal do organizador (`/organizador`) + admin (`/admin`) + fluxos do comprador (`/eventos/[slug]`, `/pedidos`, `/ingressos`).
- Testes: unitários (81), integração (8), E2E (9/4 arquivos), RBAC/T01/T05/T05b/T05c/T06/T15/T16/T17 automatizados.

Itens **não** fechados pela Fase 1 e seguem como gates/fases futuras: RBAC-T08/T09 completos (rotas de gestão de papéis/ledger/financeiro, G4), publicação automática por organizador self-created/edited (bloqueada por SoD), cupons/MVP (Fase 2), check-in offline (G6), produção (G2/G7).

## 7. Como reproduzir

Consulte [DEPLOYMENT.md](../operations/DEPLOYMENT.md) para ambiente local descartável, Docker, variáveis, migrations e limites de produção; [RENDER_HOMOLOGACAO.md](../../RENDER_HOMOLOGACAO.md) para a preparação free separada; e [API_SPEC.yaml](../api/API_SPEC.yaml) para o contrato HTTP.

## 8. Fluxo G (repasse) e Fluxo H (habilitação) — evidência

**Data da verificação mais recente:** 2026-12-23 (UTC)
**Status:** **implementado na branch `arena/1f183844-jp2-ticket-eventos` (PR #3)** — não aceite remoto nem ativação LIVE; plataforma permanece TEST.

### 8.1 Fluxo G — Repasse

- Contas de recebimento (`/finance/accounts`): criar/atualizar/validar/suspender/histórico, `finance.accounts.manage` ou `finance.accounts.self.manage`, dados bancários/PII nunca expostos fora de escopo.
- Repasses (`/finance/payouts`): request/approve/mark-paid/reject/cancel com SoD e idempotência; invariantes de estado e versões otimistas.
- Ledger contábil, relatório de eventos, conciliação PSP e relatório de reconciliação.
- Configuração de provedor PSP (`/finance/provider-configs`): credenciais cifradas, rotação explícita (`rotation`), habilitação LIVE **somente** por ação administrativa verificada e justificada (`reason` ≥ 20 caracteres, `PROVIDER_LIVE_REQUIRES_REASON`).

### 8.2 Fluxo H — Habilitação de organizadores

- Cadastro PF/PJ separação explícita: cadastro/representante (`/organizers/{id}/onboarding/register`, `onboardingStatus`) → validação (casos KYC em `/organizers/{id}/kyc`) → recebimento-authorization (conta de repasse validada + repasse bloqueado por `onboardingStatus != APPROVED`).
- Fila admin (`/organizers/onboarding/queue`) com indicadores APTOS/PENDENTES/BLOQUEADOS/EM_REVISAO/EM_CORRECAO; detail com correções e histórico; approve/reject/complement/block/unblock; registro e revisão de correções (`/onboarding/corrections`); eventos de habilitação (`/history`).
- KYC por adapter plugável (registry `simulated-kyc` TEST; LIVE → 503 `KYC_LIVE_NOT_REGISTERED`); start/simulate/review idempotente; PII mascarada; nada é auto-aprovado por dados submetidos pelo próprio organizador.
- Webhook KYC (`/kyc/webhooks/{providerCode}`): HMAC-SHA256 sobre `referenceId:providerEventId:outcome:occurredAt:ts`, janela ±300 s, dedupe por `(providerCode, providerEventId)`, ambiguidade → 503.
- LIVE-prep explícita: `POST /kyc/providers/{id}/activate-live` com reason ≥ 20 caracteres; LIVE nunca é habilitado implicitamente; rota `/kyc/providers/{id}/verify` (TEST) e criação de provedor LIVE nunca habilitam LIVE.
- O Diretor realiza a ativação final LIVE (enable PSP + enable KYC) apenas com confirmação explícita — plataformas permanece TEST até então.

### 8.3 Verificações (2026-12-23)

- `corepack pnpm docs:validate` — Exit 0; **89 paths, 104 operações** (`scripts/validate-docs.mjs` atualizado).
- `corepack pnpm lint` (apps/api, apps/web) — Exit 0.
- `apps/web && corepack pnpm typecheck` — Exit 0; `corepack pnpm build` (Next) — Exit 0.
- `apps/api && corepack pnpm typecheck` — Exit 0.
- `cd apps/api && corepack pnpm test` — Exit 0; **116 testes unitários**.
- `cd apps/api && corepack pnpm test:e2e` — Exit 0; **17/17 E2E** (finance 5, documents 1, workflow 1, auth 6, commerce 4).

### 8.4 Limites e pendência

- **Migration não aplicada** (`packages/database/prisma/migrations/20261219120000_fluxo_h_onboarding_kyc/migration.sql`): aplicada somente com autorização do Diretor; o teste segue em TEST com dados sínteticos.
- Revisão humana de regras jurídicas/fiscal/operacional permanece pendente; Fluxo H não autoriza operação real nem LIVE.
