# Foundation Fase 0 + Fase 1 — estado e evidências

**Data da verificação:** 2026-12-18
**Branch de trabalho:** `arena/1f183844-jp2-ticket-eventos`
**Status:** foundation executável implementada; **Fase 0 e Fase 1 não declaradas concluídas**. Falta revisão/aceite dos responsáveis e fechamento dos itens explicitados abaixo.

Este documento registra apenas resultados observados no workspace. Não representa aceite de produto nem parecer jurídico, financeiro, de segurança ou operacional.

## 1. Implementado

| Fatia | Evidência no repositório |
|---|---|
| Monorepo e contratos | pnpm/Turborepo, TypeScript strict, packages `contracts`, `permissions` e `database`; apps `api` e `web`. |
| PostgreSQL/Prisma | Três migrations versionadas, adapter Prisma/pg, patch OID 19, RLS habilitado/forçado, FKs compostas, triggers de transição e append-only. |
| RBAC | 71 ações derivadas da matriz, 11 papéis técnicos, negação por padrão, escopo efetivo por organizador e MFA por ação/perfil. |
| Identidade | Argon2id, sessão opaca com hash, rotação/revogação, cookies HttpOnly, CSRF double-submit, TOTP com replay de step bloqueado e rate limit persistido. |
| Organizadores/contratos | Cadastro, submissão, validação, aprovação independente, versões otimistas, contratos explicitamente fictícios e auditoria. |
| Documentos | Requisitos versionados, upload PDF/PNG/JPEG até 5 MiB, validação de assinatura, SHA-256, storage local privado, revisão independente, download autorizado/auditado e paginação por cursor. |
| Eventos | Local, setores, tipos, lotes e inventários; revisão append-only; submissão, aprovação/rejeição, publicação e suspensão; SoD de criador/último editor. |
| Publicação/leitura pública | Bloqueio sem revisão aprovada, contrato ativo e documentos vigentes; migration de RLS e query pública sem relações internas. |
| Idempotência/auditoria | Lock transacional, hash canônico, replay e divergência de payload; INSERT de auditoria sem `RETURNING` para preservar a policy SELECT interna. |
| Web | Next.js com login/MFA, rotação/logout, busca pública e painel de leitura por permissão. Browser usa `/api/v1` relativo; Next proxia no servidor. |
| Contrato/CI | `docs/api/API_SPEC.yaml`, validador de refs/rotas/links e workflow `.github/workflows/ci.yml`. |

## 2. Verificações executadas

Os comandos foram executados com Node 22, pnpm 12.30.1, `PRISMA_OFFLINE_STRICT=1` e `DATABASE_URL` fictícia para geração offline. O shim do pnpm foi habilitado com `corepack enable`.

| Comando | Resultado observado |
|---|---|
| `corepack pnpm lint` | Exit 0; 8 tasks Turborepo. |
| `corepack pnpm typecheck` | Exit 0; 8 tasks, cinco projetos. |
| `corepack pnpm build` | Exit 0; API, web Next de produção e packages. |
| `corepack pnpm test` | Exit 0; **36 testes unitários**: API 17, web 7, database 6, permissions 4, contracts 2. |
| `corepack pnpm --filter @jp2/database test:integration` | Exit 0; **5 testes** com PostgreSQL embarcado e migrations aplicadas. |
| `corepack pnpm --filter @jp2/api test:e2e` | Exit 0; **8 testes em 3 arquivos**: auth 6, workflow 1, documents 1. |
| `corepack pnpm test:integration` | Exit 0; repetir integration + E2E na mesma cadeia. |
| `corepack pnpm docs:validate` | Exit 0; **31 paths, 38 operações, 196 refs locais e 49 links Markdown**. |
| `corepack pnpm permissions:check` | Catálogo gerado sincronizado com a matriz normativa. |

Os logs de E2E contêm erros 4xx esperados e assertados (403, 404, 409, 413 e 422); o exit code da suíte é zero.

Adicionalmente, o bootstrap local aplicou as três migrations e o seed fictício. O smoke test via Next na porta 3000 confirmou health 200/`fictitious-only`, login 200 com cookie de sessão HttpOnly, sessão 200, mutação sem CSRF 403 e rota inexistente 404 com o mesmo correlation ID no header e no body. O Origin exato do preview recebeu o header CORS correspondente. O host público `e2b.app` não foi acessível a partir do sandbox (`fetch failed`); portanto, não se registra validação externa pelo navegador.

## 3. Cenários demonstrados por HTTP/banco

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
| RBAC-T05 | Automatizado para approve/publish do organizador. |
| RBAC-T06 | Automatizado para criador e último editor. |
| RBAC-T08 | **Pendente:** rotas de gestão de papéis, ledger e configuração financeira não fazem parte desta fatia. |
| RBAC-T09 | **Parcial:** append-only e escopo de papel testados no banco; autoescalonamento/edição de ledger não têm rotas administrativas nesta fatia. |
| RBAC-T15 | Automatizado: logout revoga e a sessão antiga recebe 401. |
| RBAC-T16 | Automatizado em permissions/authorization: permissão desconhecida ou sem concessão é negada. |
| RBAC-T17 | Automatizado: ação privilegiada sem MFA recebe 403 sem transição. |

## 5. Limites e trabalho restante

- O painel web atual é de **leitura**; as mutações administrativas são exercitadas pela API e pelo contrato OpenAPI.
- Storage local é adequado somente ao demonstrável. Object Storage privado, retenção, backup consistente de bytes e metadados, antivírus e operação são decisões de infraestrutura/G7.
- As verificações documentais falhas são transacionais com a operação; a trilha completa de todas as negações 422 e a retenção de auditoria precisam de revisão antes do aceite.
- Redis/BullMQ e MinIO existem no Compose como infraestrutura planejada, mas **não estão integrados** a esta foundation. Rate limit e idempotência usam PostgreSQL; documentos usam filesystem local.
- Não há checkout, PSP, pagamento, venda, split, repasse, reembolso, emissão de ingresso, visitante, check-in offline ou módulos especializados.
- Aprovações e contratos reais permanecem bloqueados. Seeds e demos usam somente registros fictícios; G2–G8 continuam como gates posteriores.
- Não há registro de revisão humana, aceite da operação, deploy de produção, teste de restauração ou definição de metas de RPO/RTO.

## 6. Como reproduzir

Consulte [DEPLOYMENT.md](../operations/DEPLOYMENT.md) para ambiente local descartável, Docker, variáveis, migrations e limites de produção. O contrato HTTP está em [API_SPEC.yaml](../api/API_SPEC.yaml).
