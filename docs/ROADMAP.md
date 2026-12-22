# Masterplay — Roadmap de construção

| Campo | Valor |
|---|---|
| Produto | Masterplay |
| Status | Foundation e vertical slice comercial executável com mock; aceites das fases e comércio real pendentes |
| Ponto de partida | Arquitetura, modelo de dados, RBAC, API, web, migrations e testes; slice Pix/ingresso/check-in implementado sem chamada real ao PSP |
| Direcionamento do piloto | Plataforma própria; Mercado Pago + Pix comum + primeiro evento próprio da Masterplay; recebimento inicial pela BroBond em Banco Inter via Mercado Pago; [decisões e portas](operations/PAYMENT_PROVIDERS.md) |
| Documentos relacionados | [Arquitetura](architecture/ARCHITECTURE.md) · [Dados](architecture/DATABASE_SCHEMA.md) · [RBAC](security/RBAC_MATRIX.md) · [Estado da foundation](implementation/PHASE_0_1_STATUS.md) · [Índice](README.md) |

## 1. Objetivo e estado atual

Construir a operação centralizada da **Masterplay**, de operação centralizada, com núcleo comum para todos os tipos de evento. A Tixer serve apenas como referência de funcionalidades. O organizador não publica sozinho: a equipe interna cadastra, valida, configura, aprova e acompanha a operação.

O solicitante confirmou CNPJ/conta empresarial, recebimento inicial pela JP2K e escopo de **somente Pix** para o primeiro piloto. A direção posterior escolheu **Mercado Pago, Pix comum e primeiro evento próprio da Masterplay**. Repasse a organizadores terceiros não faz parte deste slice e continua condicionado a contrato e aceite. As condições e fontes estão em [PAYMENT_PROVIDERS.md](operations/PAYMENT_PROVIDERS.md).

Já estão definidos os limites arquiteturais, as principais entidades, as regras de integridade e as permissões. Além da foundation, existe um vertical slice com checkout autenticado, reserva, adapter Orders/Pix, webhook, reconciliação, pedidos, ingressos e check-in online, testado contra um provedor descartável. **Não houve chamada ao sandbox/produção do Mercado Pago nem venda real**; as Fases 2 e 3 estão apenas parciais. O estado e as pendências estão no [relatório de estado](implementation/PHASE_0_1_STATUS.md).

A construção deve avançar em fatias verticais testáveis. Cada fatia entrega os artefatos aplicáveis — API, banco, interface, autorização, auditoria e testes — sem deixar pagamento, estoque e segurança para o final.

## 2. Papéis e insumos necessários

| Papel | Quem deve participar | Insumo necessário |
|---|---|---|
| Arquitetura, programação, testes e CI/CD | Agente arquiteto/programador e mantenedores do repositório | Decisões técnicas, revisão de código e ambiente de desenvolvimento. |
| Produto e operação da ticketera | Direção e equipe operacional | Processos de cadastro, análise, aprovação, atendimento, check-in e encerramento. |
| Jurídico e contabilidade | Advogado e contador responsáveis | Modelo de vendedor, fluxo de dinheiro, contratos, tributos, reembolsos e retenção. |
| Financeiro e PSP | Responsável financeiro e provedor escolhido | Tarifas, habilitação, sandbox, produção, webhooks, split e conciliação. |
| Segurança e privacidade | Responsável de segurança/LGPD | Finalidades, bases legais, retenção, acessos, incidentes e anonimização. |
| Infraestrutura | Responsável de DevOps/cloud | Domínios, DNS, cloud, segredos, backup, monitoramento, RPO e RTO. |
| Qualidade e aceite | Operação + tecnologia | Dados de teste, cenários de concorrência e evidência de aceite por fase. |

O agente pode projetar e implementar o software, mas não substitui parecer jurídico/contábil, habilitação comercial do PSP nem validação dos documentos e procedimentos da operação.

**Credenciais não devem ser enviadas pelo chat.** Quando forem necessárias, serão configuradas diretamente no gerenciador de segredos da cloud e nos segredos do CI/CD.

## 3. Portas de decisão

Nem toda pendência bloqueia o início da programação. A tabela separa o trabalho que pode avançar do que precisa de aprovação prévia.

| Porta | Decisão ou insumo | O que bloqueia | O que pode avançar em paralelo |
|---|---|---|---|
| G0 | Nome do produto | Resolvido para a marca: **Masterplay**. Nome do repositório e pacotes técnicos preservados por compatibilidade. | Toda a fundação e a identidade visual. |
| G1 | Stack e ambiente local | Nenhum código antes da confirmação da stack e do ambiente local. | Escolha de PSP, jurídico e operação. |
| G2 | Vendedor formal, conta/taxas Mercado Pago e contrato de repasse | Checkout real, repasses e textos financeiros de produção. Mercado Pago/evento próprio e recebimento inicial pela BroBond em Banco Inter via Mercado Pago estão definidos; habilitações e demais pontos pendentes. | Fundação, admin, reservas e validação no simulador/sandbox oficial com credenciais de teste autorizadas. |
| G3 | Matriz documental por categoria/local/porte | Aprovação real de eventos em produção. | Cadastros e fluxo de revisão com dados homologaçãos. |
| G4 | Políticas de cancelamento, adiamento e reembolso | Reembolsos reais e textos contratuais definitivos. | Modelo transacional e testes em sandbox. |
| G5 | Checkout para visitante | Compra sem conta. | Checkout autenticado, que é o padrão seguro atual. |
| G6 | Procedimento de contingência offline | Modo offline do check-in. | Check-in online e desenho dos testes de contingência. |
| G7 | Domínios, retenção, RPO/RTO e metas de serviço | Produção e declaração de conformidade operacional. | Staging, testes de restauração e observabilidade. |
| G8 | Regras especializadas por categoria | Módulos específicos avançados. | Núcleo comum de eventos e ingressos. |

## 4. Base técnica adotada na foundation

- **Monorepositório:** pnpm workspaces + Turborepo.
- **Aplicações atuais:** `web` (Next.js) e `api` (NestJS em monólito modular). `storefront`, `admin`, `organizer` e `checkin` separados permanecem como decisões futuras, não como apps já existentes.
- **Packages atuais:** `database`, `contracts` e `permissions`. `ui`, `payments`, `ticketing` e `observability` são planejados.
- **Linguagem:** TypeScript strict no backend e na aplicação web.
- **Dados:** PostgreSQL + Prisma, com migrations incrementais por fatia vertical e RLS.
- **Apoio assíncrono:** Redis + BullMQ planejados; PostgreSQL continua sendo a autoridade e é usado atualmente por rate limit/idempotência.
- **Arquivos:** filesystem local privado no homologação; Object Storage compatível com S3 permanece planejado.
- **Ambiente local:** Docker Compose e harness com PostgreSQL embarcado descartável.
- **CI:** GitHub Actions com lint, tipagem, build, testes, validação de migrations, permissões e documentação.
- **Segredos:** gerenciador externo e variáveis secretas do CI/CD; nenhum segredo de produção versionado.

Essas escolhas de ferramentas não alteram as regras de negócio. Versões atuais, topologia e bloqueios estão registrados em [operations/DEPLOYMENT.md](operations/DEPLOYMENT.md). Mercado Pago é o provedor escolhido para validar o piloto; isto não comprova habilitação da conta nem autoriza produção.

## 5. Fases de execução

### Fase 0 — Fundação e primeira fatia vertical

**Entregáveis**

1. Monorepositório, ferramentas, Docker Compose e CI.
2. Estrutura dos apps/packages e contratos compartilhados.
3. API base com verificação de saúde, erros padronizados, ID de rastreamento, limitação de taxa e idempotência.
4. Primeiras migrações de identidade, papéis, permissões e escopo de organizador.
5. Seeds derivadas da matriz RBAC e testes de negação por padrão.
6. Logs estruturados, auditoria inicial e documentação de execução local.

**Critérios de saída**

- Ambiente sobe com um comando documentado.
- CI passa em uma mudança limpa, sem depender de segredos ou artefatos locais.
- Migração é reversível ou possui forward-fix documentado.
- Permissão nova fica negada por padrão.
- Organizador A não acessa recurso de B, inclusive por ID alterado.

### Fase 1 — Operação administrativa

**Entregáveis**

1. Login, sessões, revogação, Argon2id e MFA para perfis privilegiados.
2. Cadastro e validação de organizadores, contratos e documentos privados, usando dados homologaçãos até G2/G3.
3. Categorias, locais, requisitos documentais e verificações de documentos.
4. Eventos, setores, tipos, lotes, preços e capacidades.
5. Fluxo de revisão, aprovação e publicação com segregação de funções.
6. Painel administrativo e trilha de auditoria das ações privilegiadas.

**Critérios de saída**

- Criador/último editor não aprova a própria versão.
- A publicação é bloqueada sem versão aprovada, contrato ativo e documentos exigidos; os testes usam contrato homologação, sem efeito jurídico.
- Mudança sensível invalida a aprovação e preserva o histórico.
- Os testes RBAC-T01, T05, T06, T08, T09, T15, T16 e T17 estão automatizados nos escopos disponíveis nesta fase; os demais entram com seus respectivos módulos.
- Nenhum pagamento real é necessário nesta fase.

### Fase 2 — Comércio eletrônico em sandbox

**Pré-requisito de especificação:** `PAYMENT_FLOW.md` e contrato OpenAPI do checkout.

**Entregáveis**

1. Portal público, página do evento e seleção de ingressos.
2. Carrinho e reserva atômica com expiração no PostgreSQL.
3. Pedidos, cupons, snapshots de preço e cálculo de totais.
4. Checkout autenticado; visitante somente após G5.
5. Adaptador do PSP em sandbox para Pix/cartão, conforme disponibilidade.
6. Webhooks autenticados, payload bruto restrito, proteção contra replay e idempotência.

**Estado atual — parcial, sem aceite da fase:** estão implementados e testados localmente o portal/página de evento, reserva atômica com expiração e aplicação de cupom, pedidos e snapshots, checkout autenticado, adapter Mercado Pago Orders/Pix comum contra mock e webhook HMAC com reconciliação. O slice de **cupons** está entregue no repositório (migration `20261222130000_coupons`, API interna `/coupons`, painel interno no web, e2e) — `coupons` aplica o desconto na reserva/atômica, nunca dentro da confirmação de pagamento; cupons declaramável pela equipe interna (plataforma ou organizador APPROVED) com versionamento otimista e auditoria. Em 2026-12-22 a Fase 2 foi iniciada: `architecture/PAYMENT_FLOW.md` foi produzido como rascunho normativo (docs/README.md, Seção 3) e ainda exige revisão humana e aceite formal antes de qualquer sandbox com dados reais. Simulador/sandbox oficial, cartão, visitante e venda real permanecem pendentes.

**Critérios de saída**

- Compras concorrentes não excedem lote ou setor.
- Reserva expirada volta ao estoque exatamente uma vez.
- Webhook duplicado não duplica pedido, pagamento ou efeito financeiro.
- Retorno do navegador nunca confirma pagamento.
- Totais, descontos e moedas fecham com os snapshots.
- Nenhuma venda real antes de G2.

### Fase 3 — Emissão e acesso

**Pré-requisito de especificação:** `TICKETING_FLOW.md` e formato criptográfico em `SECURITY_LGPD.md`.

**Entregáveis**

1. Conversão de reserva, baixa de estoque, pedido pago e emissão consistente.
2. Ingressos com credencial aleatória, protegida e rotativa.
3. Área do comprador, reentrega e envio de confirmação.
4. Transferência permitida com revogação da credencial anterior.
5. Check-in PWA online com dispositivos, sessões, portões e bloqueio de duplicidade.
6. Modo offline e reconciliação desabilitados até G6; os testes usam apenas dados sintéticos em ambiente isolado.

**Estado atual — parcial, sem aceite da fase:** a confirmação server-to-server converte reserva em baixa de estoque e emite ingressos transacionalmente; existe área do comprador e QR gerado no servidor somente com credencial aleatória. O check-in online serializa a linha e permite no máximo um `SUCCESS`, com `DUPLICATE` preservando `usedAt`. Não há rotação/transferência de credencial, envio de confirmação por e-mail, dispositivos/portões, PWA offline ou reconciliação offline. `TICKETING_FLOW.md` e o formato normativo de `SECURITY_LGPD.md` continuam pendentes de aceite.

**Critérios de saída**

- Nenhum ingresso é emitido sem confirmação autenticada do PSP.
- QR Code não contém PII e credencial revogada não valida.
- Existe no máximo um sucesso registrado no servidor por ingresso.
- Transferência não permite que antigo e novo titular usem o mesmo QR.
- Tentativa duplicada é bloqueada e auditada.

### Fase 4 — Financeiro e atendimento

**Entregáveis**

1. Razão por partidas dobradas, taxas, conciliações e liquidações.
2. Reembolsos parciais/totais, estornos e chargebacks.
3. Repasses somente após G2 e G4, com duplo controle.
4. Chamados, incidentes, participantes e relatórios autorizados.
5. Exportações com o mesmo RBAC das leituras de origem.
6. Backup automático e restauração testada em ambiente isolado.

**Critérios de saída**

- Débitos e créditos fecham por grupo e moeda.
- Reembolso atualiza pagamento, pedido, ingressos e ledger sem duplicidade.
- GMV não é apresentado como receita da ticketera.
- Solicitante não aprova o próprio reembolso ou repasse.
- Restauração comprova FKs, estoque, ledger e credenciais.

### Fase 5 — Especialização, escala e produção

**Entregáveis**

1. Perfis de esportes, shows, congressos e experiências, sem ramificar o núcleo.
2. Testes de carga de checkout e check-in com metas aprovadas.
3. Monitoramento, alertas, guias operacionais, backup e restauração periódica.
4. Domínios, ambientes independentes e lista de verificação final de produção.

Ficam fora deste ciclo, salvo nova priorização e especificação própria: apps nativos, afiliados, integrações de timing, certificados automáticos, mapas de assentos, antifraude avançado e recomendações.

**Critérios de saída**

- Metas de desempenho e recuperação devem ser evidenciadas por testes.
- As portas G2 a G7 devem estar resolvidas para os recursos que entrarão em produção.
- Operação treinada e processos de cancelamento/suporte publicados.
- Decisão formal de aceite para produção com tecnologia, operação, jurídico, financeiro e segurança.

## 6. Primeiro ciclo de implementação recomendado

Ordem de pull requests, sem promessa de prazo:

| PR | Entrega | Depende de |
|---|---|---|
| PR-00 | Registrar as ferramentas, ambiente local e rascunho de `DEPLOYMENT.md`. | G1 |
| PR-01 | Criar monorepositório, Docker Compose, CI e pacotes base. | PR-00 |
| PR-02 | Implementar identidade/RBAC no Prisma, seeds e testes de escopo. | PR-01 |
| PR-03 | Implementar API base, sessões, MFA, erros, ID de rastreamento e idempotência. | PR-02 |
| PR-04 | Entregar cadastro de organizadores e documentos privados. | PR-03 + matriz documental mínima para teste |
| PR-05 | Entregar eventos, catálogo e fluxo de aprovação no admin. | PR-04 |
| PR-06 (branch atual, em revisão) | Entregar vertical slice Mercado Pago/Pix/ingresso/check-in com mock, sem vender de verdade. | PR-05 + direção Mercado Pago/evento próprio; aceite real continua em G2–G7 |

**Primeiro homologação:** a operação cadastra dois organizadores, cria um evento em rascunho para um deles e tenta aprová-lo com o mesmo usuário. O sistema também bloqueia o acesso aos recursos do outro organizador. Assim, comprova isolamento, bloqueia autoaprovação e registra a trilha de auditoria. Ainda não haverá venda ou pagamento real.

## 7. Definição de pronto para todas as fases

Uma fase só é considerada concluída quando:

- [ ] Código revisado, lint e tipagem sem erros.
- [ ] Testes unitários, de integração e de autorização aplicáveis, com automação e evidências.
- [ ] Migrações revisadas, versionadas e com plano de recuperação.
- [ ] Isolamento entre organizadores testado em API, relatórios e exportações.
- [ ] Ações privilegiadas e financeiras auditadas.
- [ ] Logs sem senhas, tokens, cartões ou QR Codes.
- [ ] Contrato OpenAPI e documentos técnicos atualizados na mesma mudança.
- [ ] Nenhuma pendência jurídica/operacional foi “resolvida” por suposição do programador.
- [ ] Homologaçãonstração e aceite registrados pela operação responsável.

## 8. Próximas decisões da direção

A programação da foundation foi iniciada. Para concluir as fases e avançar com segurança, são necessários:

1. Revisão humana do código, dos testes e das evidências, seguida do aceite formal da Fase 0 + Fase 1 ou registro das correções exigidas.
2. Fechamento de RBAC-T08 e complementação de T09 quando as rotas administrativas/financeiras forem introduzidas.
3. Designação de responsáveis pelos temas jurídico/contábeis e pela operação para G2/G3/G4.
4. Definição de provedor de nuvem, domínios, retenção, RPO/RTO e metas de serviço para G7.
5. Validar a conta Mercado Pago, taxas e o simulador/sandbox oficial quando as decisões financeiras de G2 estiverem disponíveis; registrar evidências sem usar produção.

**Recomendação:** revisar a foundation e o vertical slice comercial, corrigindo a dívida de especificação e segurança antes do aceite. Não abrir vendas reais antes das portas financeiras, jurídicas, fiscais, operacionais e de segurança.
