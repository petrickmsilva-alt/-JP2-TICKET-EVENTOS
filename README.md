# JP2 TICKET-EVENTOS

Repositório da **ticketera independente JP2 TICKET-EVENTOS**. A direção de negócio é uma operação centralizada: a equipe da ticketera cadastra produtores, valida documentos, configura e aprova eventos, acompanha vendas e pagamentos e administra o suporte. Não será um marketplace aberto de autopublicação.

> **Status atual:** foundation executável da Fase 0 + Fase 1 implementada com dados fictícios, API NestJS, PostgreSQL/Prisma/RLS, web Next.js, OpenAPI, testes e CI. **As fases não foram declaradas concluídas**: revisão humana, aceite e itens pendentes estão registrados no [relatório de estado](docs/implementation/PHASE_0_1_STATUS.md). Não há venda, pagamento ou aprovação jurídica real.

## Executar o demonstrável descartável

Requisitos: Node.js >= 22.14.0 e Corepack 0.34.6. O Corepack 0.31.0 incluído no Node 22.14.0 não é compatível com o formato atual do pnpm 12.30.1.

```bash
npm install --global corepack@0.34.6
corepack enable
corepack pnpm install --frozen-lockfile
node scripts/with-embedded-postgres.mjs bash -c 'set -e; corepack pnpm build && corepack pnpm db:migrate && corepack pnpm db:seed && corepack pnpm dev'
```

Acesse `http://localhost:3000`. O comando cria um PostgreSQL embarcado descartável, aplica migrations e seed, compila os projetos e sobe API + web; ao encerrar, remove o banco temporário. As personas e senhas fictícias estão em [DEPLOYMENT.md](docs/operations/DEPLOYMENT.md). Perfis privilegiados configuram TOTP na tela.

### Demonstração privada no Render free

O [guia Render](RENDER_DEMO.md) documenta a topologia pública com proxy same-origin, PostgreSQL privado, provisionamento administrativo de `jp2_runtime`, segredos, MFA, smoke e limites do plano free. “Privada” significa controle por login+MFA, não rede privada. Dados de negócio ficam somente leitura; não há aprovação jurídica, contrato ou venda real.

```bash
corepack pnpm render:validate
corepack pnpm test:render
```

O harness local exige TLS e usa um owner sem `CREATEROLE`; ele não comprova deploy, rede, IAM ou TLS no Render. Nenhum recurso remoto foi aplicado por esta preparação.

Para Docker Compose, variáveis, migrations, recovery e bloqueios de produção, consulte o [guia de deployment](docs/operations/DEPLOYMENT.md).

## Documentos disponíveis

1. [Arquitetura da plataforma](docs/architecture/ARCHITECTURE.md): monólito modular, limites dos módulos, fluxos transversais, integrações, segurança e critérios de aceite.
2. [Modelo de dados e regras de integridade](docs/architecture/DATABASE_SCHEMA.md): entidades, relacionamentos, isolamento por organizador, estados, estoque atômico, webhooks idempotentes, ingressos e razão financeira.
3. [Matriz de permissões e controle de acesso](docs/security/RBAC_MATRIX.md): quatro perfis humanos, permissões por ação, escopo por organizador/comprador, dispositivos, serviços e segregação de funções.
4. [Roadmap de construção](docs/ROADMAP.md): fases, portas de decisão, responsabilidades e critérios de aceite.
5. [Contrato OpenAPI](docs/api/API_SPEC.yaml): 31 paths e 38 operações da foundation, com cookie opaco, CSRF, idempotência e RFC 7807.
6. [Demonstração privada no Render](RENDER_DEMO.md): Blueprint free, papel runtime, TLS, segredos, MFA, smoke, rotação e limites remoto/local.
7. [Deployment e operação local](docs/operations/DEPLOYMENT.md): versões, comandos, variáveis, migrations e pendências de produção.
8. [Estado e evidências da Fase 0 + Fase 1](docs/implementation/PHASE_0_1_STATUS.md): implementado, testes executados, cobertura RBAC e limites.
9. [Workflow de CI](.github/workflows/ci.yml): install congelado, permissions/docs, lint, typecheck, build, unitários, integração PostgreSQL, E2E e harness Render.

O [índice da especificação](docs/README.md) apresenta a rastreabilidade e os documentos ainda planejados.

## Verificação

```bash
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:5432/postgres'
export PRISMA_OFFLINE_STRICT=1 NEXT_TELEMETRY_DISABLED=1
corepack pnpm permissions:check
corepack pnpm docs:validate
corepack pnpm render:validate
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm build
corepack pnpm test
corepack pnpm test:integration
corepack pnpm test:render
```

A URL é um placeholder para geração Prisma offline; os testes de banco criam instância própria. O harness Render requer OpenSSL e PostgreSQL embarcado com TLS. Os resultados datados estão no [relatório de estado](docs/implementation/PHASE_0_1_STATUS.md); nenhum resultado local representa deploy ou aceite remoto no Render.

## Premissas inegociáveis

- PostgreSQL é a autoridade transacional; Redis e filas são apoios, não fontes da verdade.
- Nenhum organizador publica ou aprova eventos diretamente.
- Um produtor não acessa dados de outro, inclusive por relatórios, exportações ou downloads.
- Estoque é reservado e baixado atomicamente; pagamento confirmado não pode gerar venda acima da capacidade.
- Webhook é autenticado e idempotente; o navegador nunca confirma pagamento por si só.
- Cada ingresso possui credencial protegida e no máximo uma validação bem-sucedida registrada no servidor; a contingência offline é reconciliada.
- Ledger e auditoria são append-only; correções usam lançamentos compensatórios.
- GMV, receita da ticketera, valores do organizador, taxas e repasses são indicadores distintos.
- A ticketera possui repositório, banco, credenciais, sessões, ambientes e deploy próprios.

## Decisões que ainda bloqueiam a operação real

A documentação não presume respostas para pontos que exigem validação competente:

- domínios definitivos;
- vendedor formal perante o comprador e titular do recebimento;
- PSP, split/repasse, tributação e enquadramento jurídico-contábil;
- tabela comercial de taxas e comissões;
- documentos exigidos por categoria, local e porte;
- políticas de cancelamento, adiamento e reembolso;
- checkout para visitantes;
- procedimento de contingência offline;
- retenção de dados, RPO/RTO e metas de serviço.

Essas pendências bloqueiam somente a implementação ou operação dependente; não devem ser resolvidas por suposição do agente de desenvolvimento. G2 vendas reais/split/repasses, G3 aprovação real, G4 reembolsos, G5 visitante, G6 offline, G7 produção e G8 módulos especializados continuam como gates posteriores.

## Limites da foundation atual

- O painel web é de leitura; mutações administrativas são exercitadas pela API/OpenAPI.
- Documentos usam storage local privado apenas no demonstrável; Object Storage durável e backup consistente ficam para a infraestrutura de produção.
- Redis/BullMQ e MinIO estão no Compose como planejamento, mas não integrados ao código atual.
- RBAC-T08 e a complementação de T09 dependem de rotas administrativas/financeiras ainda não implementadas; por isso não há declaração de fase concluída.
- Não existe checkout, PSP, pagamento, venda, split, repasse, reembolso, emissão de ingresso, visitante, check-in offline ou módulo especializado.
