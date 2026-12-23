# Matriz de permissões e controle de acesso (RBAC)

| Campo | Valor |
|---|---|
| Status | Baseline normativa do Marco 1 da Fase 0 |
| Produto | JP2 BUSINESS Holdings · PLATAFORMA MASTERPLAY |
| Escopo | Quatro perfis humanos, entidades não humanas e segregação de funções |
| Documentos relacionados | [Arquitetura](../architecture/ARCHITECTURE.md) · [Modelo de dados](../architecture/DATABASE_SCHEMA.md) · [Roadmap](../ROADMAP.md) · [Índice](../README.md) |

## 1. Princípios obrigatórios

| ID | Regra |
|---|---|
| RBAC-001 | Negação por padrão: ação não prevista ou permissão nova permanece negada até concessão expressa. |
| RBAC-002 | O backend autoriza cada operação; escondir botão, rota ou filtro na interface não é controle de segurança. |
| RBAC-003 | Organizador acessa somente recursos vinculados ao seu `organizer_id` e dentro do contrato autorizado. |
| RBAC-004 | Criador não aprova a própria configuração; solicitante não aprova o próprio reembolso ou repasse. |
| RBAC-005 | MFA é obrigatório para master e operadores privilegiados; concessão de acesso é auditada. |
| RBAC-006 | Comprador acessa somente próprios pedidos, ingressos sob sua titularidade, chamados e dados. |
| RBAC-007 | Dispositivo de check-in tem escopo mínimo por evento, sessão e portão; não herda permissões humanas. |
| RBAC-008 | Concessões, aprovações, exportações sensíveis e ações financeiras geram trilha de auditoria. |
| RBAC-009 | Relatórios, exportações, downloads e buscas aplicam as mesmas regras da operação de leitura original. |
| RBAC-010 | Papel recebido no token, URL, cabeçalho ou corpo do navegador não é aceito como prova de autorização sem validação do servidor. |

## 2. Perfis e entidades de acesso

### 2.1 Quatro perfis humanos

| Perfil | `profile_type` | Escopo dos papéis | Responsabilidades |
|---|---|---|---|
| Administrador master | `MASTER_ADMIN` | `GLOBAL` | Controle integral da ticketera, usuários, permissões e configurações, sujeito às segregações deste documento. |
| Operador interno | `INTERNAL_OPERATOR` | `GLOBAL` | Cadastro, análise, configuração, publicação quando autorizado, atendimento e acompanhamento operacional. |
| Organizador contratante | `ORGANIZER` | `ORGANIZER` | Consulta dos próprios eventos, participantes e relatórios autorizados; envio de documentos e solicitações. |
| Comprador | `BUYER` | `GLOBAL`, com propriedade por registro | Compra, consulta dos próprios pedidos/ingressos e transferência quando permitida. |

Podem existir papéis técnicos adicionais, como `event_approver` ou `finance_approver`, desde que todos sejam mapeados a um desses quatro `profile_type`. Eles refinam permissões; não criam um quinto perfil de negócio nem eliminam o escopo.

A tabela `roles` deve persistir `profile_type`, além de `code`, `scope` e `is_system`. Papéis de organizador sempre possuem `scope = 'ORGANIZER'` e `user_roles.organizer_id` preenchido.

### 2.2 Entidades não humanas

| Entidade | Como autenticar | Acesso permitido |
|---|---|---|
| Visitante anônimo | Nenhum | Somente leitura pública de eventos publicados e disponibilidade sem PII. Checkout exigirá conta até decisão diversa. |
| Dispositivo de check-in | Chave assimétrica própria, ID da chave e credencial revogável | Validar no evento/sessão/portão vinculados e ativos; sem listagem geral ou exportação. |
| Serviço backend | Identidade de workload e permissão específica | Tarefas de expiração, emissão, notificações e reconciliação; sem login interativo. |
| PSP/webhook | Assinatura, timestamp e replay do provedor | Receber somente o endpoint público de webhook; não recebe papel humano nem acesso a outras APIs. |

## 3. Como ler a matriz

| Símbolo | Significado |
|---|---|
| **A** | Permitido pelo perfil, ainda sujeito a estado do recurso, MFA e segregação de funções. |
| **S** | Permitido somente no próprio escopo: organizador, pedido, ingresso, chamado ou dado do usuário. |
| **C** | Negado por padrão; exige permissão adicional explícita e todas as condições indicadas. |
| **—** | Negado, inclusive por chamada direta à API. |
| **A+** | Master possui a ação, mas não pode violar segregação de funções, estado ou duplo controle aplicável. |

Permissões `C` são concedidas por `role_permissions` a um papel técnico mapeado ao perfil. Concessão a organizador também precisa estar vinculada ao mesmo `organizer_id`; permissão global de organizador é inválida.

## 4. Matriz normativa por domínio

### 4.1 Identidade e autorização

| Ação / código de permissão | Master | Operador | Organizador | Comprador | Condições |
|---|---:|---:|---:|---:|---|
| Ler própria sessão — `identity.session.read` | S | S | S | S | Somente sessão do próprio usuário; revogação é verificada no backend. |
| Ler usuários — `identity.users.read` | A+ | C | — | S | Operador somente com permissão e dados mínimos; comprador somente próprio perfil. |
| Atualizar próprio perfil — `identity.profile.update` | S | S | S | S | Não permite alterar papel, status, MFA de terceiros ou vínculo de organizador. |
| Gerenciar usuários — `identity.users.manage` | A+ | — | — | — | MFA, motivo e auditoria; autoescalonamento bloqueado. |
| Gerenciar papéis/permissões — `authorization.roles.manage` | A+ | — | — | — | Duplo controle para novo master; procedimento de bootstrap separado. |
| Ler permissões efetivas — `authorization.permissions.read` | A | S | S | S | Cada perfil vê as próprias permissões; o master pode consultar todas para administração. |

### 4.2 Organizadores, contratos e documentos

| Ação / código | Master | Operador | Organizador | Comprador | Condições |
|---|---:|---:|---:|---:|---|
| Ler cadastro — `organizers.read` | A | A | S | — | Organizador somente próprio cadastro; notas internas não são expostas. |
| Criar cadastro — `organizers.create` | A | A | — | — | Autorregistro de produtor está desabilitado. |
| Atualizar cadastro — `organizers.update.registration` | A+ | A | S | — | Organizador altera apenas dados de contato permitidos; dado fiscal/status/documento exige interno e nova validação. |
| Validar cadastro — `organizers.validate` | A+ | C | — | — | Registrador não pode validar o próprio cadastro. |
| Aprovar cadastro — `organizers.approve` | A+ | C | — | — | Documentos obrigatórios satisfeitos; criador diferente do aprovador. |
| Ler contrato — `organizers.contracts.read` | A | C | S | — | Organizador vê somente contratos próprios e versões autorizadas. |
| Gerenciar contrato — `organizers.contracts.manage` | A+ | C | — | — | Não define modelo jurídico por conta própria; assinatura segue procedimento competente. |
| Enviar documento de organizador — `documents.organizer.upload` | A | A | S | — | Upload não equivale a aprovação. |
| Enviar documento de evento — `documents.event.upload` | A | A | S | — | Somente evento próprio e em estado que permita envio. |
| Ler documento de organizador/evento — `documents.read` | A | A | S | — | Download autorizado, storage privado e URL de curta duração. |
| Revisar/aprovar documento — `documents.review` | A+ | C | — | — | Revisor diferente de quem enviou; decisão e motivo são registrados. |
| Ler habilitação — `organizers.onboarding.read` | A | A | S | — | Organizador somente seu próprio cadastro; notas internas e justificativas de bloqueio não são expostas. |
| Administrar habilitação — `organizers.onboarding.manage` | A+ | C | — | — | Aprovar, rejeitar, solicitar complementação e bloquear/desbloquear exigem decisão interna; criador ≠ aprovador; MFA obrigatório no perfil master. |
| Solicitar correção cadastral — `organizers.onboarding.correct` | A+ | C | S | — | Organizador solicita correção no próprio cadastro; a decisão do administrador é obrigatória; a correção nunca aprova sozinha. |
| Ler casos KYC — `kyc.cases.read` | A | C | S | — | Organizador somente o próprio caso e resultado sanitizado; evidência bruta e credenciais internas não são expostas. |
| Administrar casos KYC — `kyc.cases.manage` | A+ | C | — | — | Inicia validação KYC e registra revisão manual; nunca aprova cadastro por si só — a aprovação cadastral exige evidência KYC. |
| Administrar provedores KYC — `kyc.providers.manage` | A+ | — | — | — | Cadastro/rotação de credenciais cifradas; habilitação LIVE explícita e justificada. |

### 4.3 Eventos e catálogo

| Ação / código | Master | Operador | Organizador | Comprador | Condições |
|---|---:|---:|---:|---:|---|
| Ler conteúdo público — `events.read.public` | A | A | A | A | Somente campos públicos de evento `PUBLISHED`; anônimo possui a mesma restrição. |
| Ler dados internos — `events.read.internal` | A | A | S | — | Organizador vê próprios eventos, sem notas internas restritas. |
| Criar evento — `events.create` | A | A | S | — | Vinculado ao próprio organizador do perfil (`S`, `organizer_id`); nunca cria para outro organizador. |
| Editar configuração — `events.update.configuration` | A+ | A | S | — | Organizador edita próprios eventos em `DRAFT`/`SUSPENDED`; mudança sensível invalida aprovação; pedidos existentes não são reescritos. |
| Submeter à aprovação — `events.submit` | A | A | S | — | Organizador submete próprio evento a revisão interna; valida versão, documentos e configuração mínima. |
| Aprovar evento — `events.approve` | A+ | C | — | — | Aprovador diferente de criador/último editor; requisitos obrigatórios satisfeitos. |
| Publicar — `events.publish` | A+ | C | S | — | Organizador publica próprio evento a partir de `DRAFT`/`SUSPENDED`; exige contrato ativo, documentos exigidos e `approved_revision = revision`; quem publica não pode ser quem criou/editou a versão (segregação de funções); não substitui a aprovação interna do fluxo `PENDING_APPROVAL → APPROVED`. |
| Suspender/reativar — `events.suspend` | A+ | C | S | — | Organizador suspende próprio evento; motivo obrigatório; reativação após edição sensível exige nova aprovação. |
| Cancelar evento — `events.cancel` | A+ | C | — | — | Organizador/comprador podem solicitar suporte, não executar a transição. |
| Ler configuração interna — `catalog.read.internal` | A | A | S | — | Comprador usa somente disponibilidade pública. |
| Gerenciar setores/tipos/lotes — `catalog.manage` | A+ | A | — | — | Operação interna; redução abaixo de vendido + reservado é bloqueada. |
| Ler cupons — `coupons.read.internal` | A | A | S | — | Somente cupons próprios e campos autorizados. |
| Gerenciar cupom de plataforma — `coupons.manage.platform` | A+ | C | — | — | Permissão específica e auditoria. |
| Gerenciar cupom de organizador — `coupons.manage.organizer` | A+ | C | — | — | Equipe interna configura; organizador não publica condições sozinho. |

### 4.4 Pedidos, pagamentos e reembolsos

| Ação / código | Master | Operador | Organizador | Comprador | Condições |
|---|---:|---:|---:|---:|---|
| Ler pedido — `orders.read` | A | A | S | S | Organizador: próprio evento; comprador: somente `orders.buyer_user_id` igual ao usuário autenticado. |
| Exportar pedido/recibo — `orders.export` | A+ | C | S | S | Mesmo escopo de leitura; número do pedido isolado não autoriza. |
| Solicitar cancelamento — `orders.cancellation.request` | A | A | S | S | Solicitação não executa cancelamento nem reembolso. |
| Executar cancelamento — `orders.cancel.execute` | A+ | C | — | — | Estado e política aplicáveis; motivo e auditoria. |
| Ler pagamento — `payments.read` | A | A | S | S | Organizador/comprador recebem somente campos e valores autorizados. |
| Ler webhook bruto — `payments.raw_webhook.read` | A+ | C | — | — | Acesso excepcional, justificado e auditado; payload pode conter PII. |
| Conciliar pagamento — `payments.reconcile` | A+ | C | — | — | Não editar a transação original; divergência abre incidente. |
| Solicitar reembolso — `refunds.request` | A | A | S | S | Organizador somente próprios eventos; comprador somente próprios pedidos. |
| Aprovar reembolso — `refunds.approve` | A+ | C | — | — | Aprovador diferente do solicitante e política aprovada. |
| Executar reembolso — `refunds.execute` | A+ | C | — | — | Somente após aprovação; serviço PSP idempotente e conciliação posterior. |

### 4.5 Financeiro

| Ação / código | Master | Operador | Organizador | Comprador | Condições |
|---|---:|---:|---:|---:|---|
| Ler financeiro interno — `finance.read.internal` | A | C | — | — | Inclui taxa, margem e contas internas; não expor ao organizador. |
| Ler liquidações — `finance.settlements.read` | A | C | S | — | Organizador somente próprias liquidações autorizadas pelo contrato. |
| Criar repasse — `finance.payouts.create` | A+ | C | S | — | Saldo disponível conciliado; organizador solicita só para si próprio. |
| Aprovar repasse — `finance.payouts.approve` | A+ | C | — | — | Aprovador diferente do criador; modelo comercial aprovado. |
| Rejeitar repasse — `finance.payouts.reject` | A+ | C | — | — | Recusa interna apenas de REQUESTED, com motivo e auditoria. |
| Administrar repasses — `finance.payouts.manage` | A+ | C | — | — | Fila, processamento e conciliação; sem grant para organizador. |
| Ler contas de recebimento — `finance.accounts.read` | A+ | C | S | — | Organizador somente a própria conta; dados bancários nunca saídos de escopo. |
| Gerenciar contas de recebimento — `finance.accounts.manage` | A+ | C | — | — | Cadastro/habilitação de contas; histórico versionado e auditado. |
| Cadastrar conta de recebimento própria — `finance.accounts.self.manage` | A+ | C | S | — | Organizador administra somente a própria conta; dados bancários/PII restritos a dono e equipes internas; habilitação e validação são internas. |
| Configurar provedor PSP — `finance.provider.manage` | A+ | C | — | — | Credenciais cifradas, nunca em resposta ou log; habilitação LIVE é explícita. |
| Ler ledger — `finance.ledger.read` | A+ | C | — | — | Organizador recebe relatórios, nunca a razão interna completa. |
| Gerenciar tabelas de taxas — `finance.fees.manage` | A+ | C | — | — | Valores comerciais aprovados; mudança versionada e auditada. |

### 4.6 Ingressos e check-in

| Ação / código | Master | Operador | Organizador | Comprador | Condições |
|---|---:|---:|---:|---:|---|
| Ler ingresso — `tickets.read` | A | A | S | S | Organizador: lista autorizada do evento; comprador: somente ingressos sob titularidade. |
| Reprocessar emissão — `tickets.issue.reprocess` | A+ | C | — | — | Serviço normalmente executa; humano somente para exceção auditada. |
| Solicitar transferência — `tickets.transfer.request` | A | C | — | S | Tipo, evento e status precisam permitir; comprador somente próprio ingresso. |
| Executar transferência excepcional — `tickets.transfer.execute` | A+ | C | — | — | Suporte com evidência; rotação de credencial é obrigatória. |
| Cancelar/invalidar ingresso — `tickets.cancel` | A+ | C | — | — | Política de cancelamento/reembolso e auditoria. |
| Gerenciar dispositivos — `checkin.devices.manage` | A | A | C | — | Organizador somente próprios dispositivos e se previsto no contrato. |
| Abrir/fechar sessão — `checkin.sessions.open` | A | A | C | — | Humano autorizado abre a sessão; dispositivo não se autoautoriza. |
| Validar ingresso como humano — `checkin.validate.human` | A | C | C | — | Evento/sessão/portão atribuídos e treinamento/procedimento aplicável. |
| Ler logs de check-in — `checkin.logs.read` | A | A | S | — | Sem token bruto; organizador somente próprios eventos. |

### 4.7 Atendimento, marketing, relatórios e configuração

| Ação / código | Master | Operador | Organizador | Comprador | Condições |
|---|---:|---:|---:|---:|---|
| Ler chamados — `support.tickets.read` | A | A | S | S | Somente chamados próprios ou atribuídos ao tenant/usuário. |
| Criar chamado — `support.tickets.create` | A | A | S | S | Vínculos de pedido/evento validados no servidor. |
| Atribuir chamado — `support.tickets.assign` | A | A | — | — | Somente usuários internos ativos. |
| Ler notas internas — `support.internal_notes.read` | A | A | — | — | Nunca incluídas em resposta ou exportação do solicitante. |
| Enviar mensagem — `support.messages.send` | A | A | S | S | Somente no próprio chamado e com visibilidade adequada. |
| Ler campanhas — `marketing.campaigns.read` | A | A | S | — | Somente campanhas próprias e autorizadas. |
| Gerenciar campanhas/afiliados — `marketing.campaigns.manage` | A+ | C | — | — | Afiliados permanecem bloqueados até a Fase 5 e especificação própria. |
| Ler relatórios operacionais — `reports.operational.read` | A | A | S | — | Organizador somente próprios indicadores autorizados; GMV não é apresentado como receita da ticketera. |
| Exportar relatórios — `reports.export` | A+ | C | S | S | Comprador somente próprios recibos/dados; mesmo filtro de tenant é obrigatório. |
| Ler auditoria — `audit.read` | A+ | C | — | — | Operador somente trilhas operacionalmente necessárias e sem dados restritos. |
| Exportar auditoria — `audit.export` | A+ | C | — | — | Finalidade, motivo e registro da própria exportação. |
| Ler configurações — `settings.read` | A | A | — | — | Operador somente configurações operacionalmente não sensíveis; segredos nunca são retornados. |
| Atualizar configurações — `settings.update` | A+ | C | — | — | Configuração financeira/global exige master; toda mudança é versionada. |
| Criar solicitação de privacidade — `privacy.requests.create` | S | S | S | S | Somente para os próprios dados ou representante legalmente habilitado. |
| Gerenciar solicitação de privacidade — `privacy.requests.manage` | A+ | C | — | — | Não apaga registros sujeitos a retenção legal/financeira. |
| Ler perfil CRM — `crm.buyers.read` | A | A | S | S | Master/operador: perfis e históricos; organizador: somente compradores de eventos próprios; comprador: somente próprio perfil. |
| Exportar CRM — `crm.exports.read` | A+ | C | S | S | Mesmo filtro de tenant e escopo do perfil; comprador somente próprios dados; exportador registrado. |
| Ler segmentos CRM — `crm.segments.read` | A | A | S | — | Somente segmentos próprios (escopo de organizador) ou globais internos (escopo master). |
| Gerenciar segmentos CRM — `crm.segments.manage` | A+ | C | S | — | Organizador somente segmentos de eventos próprios; versionamento obrigatório. |
| Ler campanhas CRM — `crm.campaigns.read` | A | A | S | — | Somente campanhas próprias e autorizadas; nunca contém dados de compradores de terceiros. |
| Gerenciar campanhas CRM — `crm.campaigns.manage` | A+ | C | S | — | Organizador somente campanhas próprias; master exige MFA. |
| Ler automações CRM — `crm.automations.read` | A | A | — | — | Somente regras e execuções institucionais/integradas. |
| Gerenciar automações CRM — `crm.automations.manage` | A+ | C | — | — | Regras, fila e falhas; master exige MFA. |
| Ler inteligência CRM — `crm.analytics.read` | A | A | S | — | Organizador somente indicadores de eventos próprios; visitantes anônimos nunca viram identidade. |
| Administrar CRM — `crm.admin.manage` | A+ | C | — | — | Supressões, filas, provedores e templates institucionais; master exige MFA. |

## 5. Segregação de funções e transições

| Operação | Regra obrigatória |
|---|---|
| Validação de organizador | `created_by != validated_by`; documentos verificados e decisão auditada. |
| Aprovação de organizador | `created_by != approved_by`; documentos obrigatórios aprovados; decisão e motivo auditados. |
| Aprovação de documento | `uploaded_by != reviewed_by`; decisão e motivo auditados. |
| Aprovação de evento | Aprovador diferente de `created_by` e `last_modified_by` da versão; organizador nunca aprova. |
| Publicação | `approved_revision = revision` e a versão aprovada deve estar vigente; contrato ativo; documentos vigentes; permissão `events.publish`. No fluxo interno a aprovação é obrigatória (`PENDING_APPROVAL → APPROVED`); no fluxo organizador a partir de `DRAFT`/`SUSPENDED` quem publica não pode ser quem criou/editou a versão. |
| Edição sensível | Preço, capacidade, status, condição financeira ou conteúdo relevante incrementa `revision` e zera `approved_revision`; evento publicado deve ser suspenso antes da nova submissão. |
| Reembolso | `requested_by != approved_by`; execução somente após aprovação; nova tentativa não cria novo reembolso. |
| Repasse | `created_by != approved_by`; liquidação fechada e conciliada, ledger balanceado e modelo de venda aprovado. |
| Papéis e permissões | Somente master, com MFA; autoescalonamento negado; novo master exige dois masters distintos, exceto no bootstrap controlado. |
| Check-in | Humano abre sessão; dispositivo somente valida no escopo recebido; abertura e validação não são a mesma credencial. |
| Acesso break-glass | Credencial separada, MFA, tempo limitado, motivo e revisão posterior; não permite edição de ledger/auditoria. |

Uma permissão ampla não anula essas regras. Inclusive o master é bloqueado ao tentar autoaprovação ou autoescalonamento.

## 6. Algoritmo de autorização no backend

Para toda operação, inclusive relatórios e downloads:

1. **Autenticar:** validar sessão/credencial, expiração, revogação e nível de MFA exigido.
2. **Obter permissões efetivas:** unir papéis ativos e `role_permissions`; desprezar concessões revogadas ou expiradas.
3. **Carregar o recurso no servidor:** resolver pedido → evento → organizador, ingresso → pedido/evento ou documento → recurso.
4. **Validar tenant/propriedade:** comparar o escopo derivado da sessão com o recurso; nunca aceitar o `organizer_id` da requisição como prova.
5. **Validar ação e estado:** verificar código da matriz, transição permitida, contrato e segregação de funções.
6. **Aplicar minimização:** campos internos, notas, payloads e dados fiscais podem ser negados mesmo quando a leitura básica é permitida.
7. **Auditar:** registrar concessões e ações sensíveis; tentativas negadas relevantes vão para log de segurança sem vazar dados.

Respostas:

- `401`: autenticação ausente, expirada ou inválida.
- `403`: entidade autenticada, mas sem permissão para a ação no próprio escopo.
- `404`: recurso inexistente **ou fora do escopo do organizador/comprador**, quando ocultar existência evitar enumeração.
- `409`: a permissão existe, mas o estado ou a versão atual impede a transição.
- `422`: payload válido sintaticamente, mas viola regra de negócio/documental.

## 7. Escopos específicos

### 7.1 Organizador

- O escopo vem de `user_roles.organizer_id` ativo, não de um cabeçalho `X-Organizer-Id`.
- Evento, pedido, ingresso, dispositivo, liquidação e documento devem pertencer ao mesmo organizador por FK composta.
- Acesso a relatórios e check-in pode ser adicionalmente limitado pelo contrato; a permissão técnica não amplia o contratado.
- Não são expostos: notas internas, documentos de outros produtores, webhooks brutos, ledger completo, taxas de outros tenants ou dados de compradores além do necessário e autorizado.

### 7.2 Comprador

- Pedido: `orders.buyer_user_id = authenticated_user` ou mecanismo de visitante formalmente aprovado.
- Ingresso: `tickets.current_holder_user_id = authenticated_user`; histórico de transferência não concede acesso ao ingresso antigo.
- Transferência: validar titular, status, tipo `transferable`, evento e credencial; revogar QR antigo no aceite.
- Número do pedido, ID público, e-mail e slug não são credenciais. Checkout de visitante permanece desabilitado por padrão.

### 7.3 Dispositivo e serviço

- O dispositivo possui vínculo ativo em `checkin_device_events` e sessão aberta; revogação bloqueia novas validações.
- Serviço de expiração só altera reservas vencidas; serviço de emissão só processa fatos de pagamento confirmado; serviço de notificação não muda estado financeiro.
- Webhook do PSP é autenticado criptograficamente e idempotente; não basta conhecer URL ou segredo compartilhado com o navegador.

## 8. Concessão inicial de permissões

- **Master:** todas as ações administrativas A/A+, sujeitas à segregação; ações pessoais permanecem no próprio escopo.
- **Operador:** somente ações marcadas A/S neste documento; todas as C começam negadas.
- **Organizador:** somente leitura pública A, ações S e uploads/solicitações explicitamente previstos; todas as C começam negadas e dependem de contrato.
- **Comprador:** somente próprias ações S e leitura pública.
- **Nova permissão:** migração revisada; negação por padrão para operador, organizador, comprador, dispositivos e serviços até concessão expressa.

A interface pode ocultar ações negadas para melhorar a usabilidade, mas o mesmo contrato de permissões deve ser consumido pela API e testado independentemente da UI.

## 9. Testes obrigatórios de autorização

| ID | Cenário | Resultado esperado |
|---|---|---|
| RBAC-T01 | Organizador A lê evento B alterando `event_id`. | `404`; nenhum dado retornado. |
| RBAC-T02 | Organizador A exporta pedidos B ou muda filtro de `organizer_id`. | `403` ou `404`, conforme a rota; nenhum registro de B. |
| RBAC-T03 | Comprador consulta pedido de outro usuário pelo número do pedido. | `404`; número do pedido não é credencial. |
| RBAC-T04 | Ex-titular acessa QR/ingresso após transferência aceita. | Acesso negado; credencial antiga revogada. |
| RBAC-T05 | Organizador chama diretamente `events.approve`. | `403`, mesmo se o botão estiver oculto. |
| RBAC-T05b | Organizador publica o próprio evento que criou ou editou (`events.publish`). | `403`; nenhuma transição. |
| RBAC-T05c | Organizador publica evento de próprio escopo criado por outro agente (`events.publish` a partir de `DRAFT`/`SUSPENDED`). | `200`; contrato ativo e documentos exigidos satisfeitos. |
| RBAC-T06 | Criador/último editor tenta aprovar a própria versão. | `403`; nenhuma transição. |
| RBAC-T07 | Solicitante aprova o próprio reembolso/repasse. | Bloqueado por segregação de funções. |
| RBAC-T08 | Operador sem permissão C tenta alterar papel, ledger ou configuração financeira. | `403`; tentativa relevante auditada. |
| RBAC-T09 | Master tenta autoescalonamento ou edição direta de ledger/auditoria. | Bloqueado; trilha append-only preservada. |
| RBAC-T10 | Dispositivo ativo no evento A valida ingresso do evento B. | `403`/resultado inválido; nenhum check-in. |
| RBAC-T11 | Dispositivo revogado ou sessão fechada tenta validar. | Bloqueado e logado. |
| RBAC-T12 | Serviço de notificação tenta confirmar pagamento. | Negado por escopo de workload. |
| RBAC-T13 | Webhook sem assinatura válida ou com replay tenta pagar pedido. | Rejeitado antes de qualquer transição. |
| RBAC-T14 | Relatório/download usa IDs válidos, mas sem permissão de exportação. | `403`; não contorna a matriz por rota alternativa. |
| RBAC-T15 | Uma sessão revogada tenta qualquer ação autenticada. | `401`; nenhum efeito colateral. |
| RBAC-T16 | Nova permissão é migrada sem concessão explícita. | Negação por padrão para perfis não master, dispositivos e serviços. |
| RBAC-T17 | Operador privilegiado tenta ação privilegiada sem MFA válido. | `403`; nenhuma transição ou efeito colateral. |
| RBAC-T18 | Organizador solicita correção cadastral e tenta aprovar o próprio cadastro. | `200` na solicitação; `403` na aprovação; nenhuma transição de status. |
| RBAC-T19 | Aprovação cadastral sem evidência KYC PASSED válida. | `409`; nenhum registro de aprovação e nenhum evento auditado de aprovação. |
| RBAC-T20 | Webhook KYC com assinatura inválida, replay ou payload duplicado. | Rejeitado ou tratado idempotentemente; nenhuma transição de estado. |
| RBAC-T21 | Habilitação LIVE sem ação explícita e justificada pelo administrador. | `403`; nenhuma alteração de estado LIVE. |

## 10. Rastreabilidade

| RBAC | Arquitetura/dados | Evidência |
|---|---|---|
| RBAC-001/002/010 | ARC-005; DB-001 | Testes T05, T08, T14 e T16 |
| RBAC-003 | ARC-001; DB-001 e FKs compostas | Testes T01/T02 e policies de RLS |
| RBAC-004 | ARC-006; estados e auditoria | Testes T06/T07/T09 |
| RBAC-005/008 | ARC-006/010; `sessions`, `audit_logs` | Testes T08/T09/T15/T17 |
| RBAC-006 | DB-008/009; propriedade de pedidos/ingressos | Testes T03/T04 |
| RBAC-007 | ARC-008; DB-006 e tabelas de check-in | Testes T10/T11 |
| RBAC-009 | ARC-005; relatórios como leitura autorizada | Testes T02/T14 |

A matriz é a fonte para seeds de `permissions`/`role_permissions` e para os testes de API. Divergência entre tela, documento e backend deve ser tratada como defeito de segurança, não como escolha de implementação.
