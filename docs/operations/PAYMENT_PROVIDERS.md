# Masterplay — Mercado Pago no piloto Pix

## 1. Direção registrada

- A Tixer é somente referência; a operação será a plataforma própria **Masterplay**.
- O solicitante informou possuir CNPJ e conta bancária empresarial. Nenhum dado fiscal real foi versionado neste repositório.
- O primeiro piloto escolhido é **Mercado Pago + Pix comum (QR Code + Copia e Cola) + primeiro evento próprio da Masterplay**.
- No modelo inicial, o comprador paga à BroBond (Banco Inter via Mercado Pago). Venda de terceiros, split e repasse ficam fora deste vertical slice e exigem contrato, revisão jurídica/contábil e aceite específico do provedor.
- Cartão, parcelamento, Open Finance, checkout para visitante e contingência offline não fazem parte deste slice.
- Sandbox serve para homologação técnica. Nenhuma simulação ou seed homologação pode ser apresentado como venda real.

## 2. Estado atual e limite das evidências

Existe um vertical slice executável com cadastro de comprador, catálogo de checkout, reserva atômica, adapter `Mercado Pago Orders`, webhook HMAC, reconciliação server-to-server, pedidos, Pix persistido, emissão de ingresso, QR e check-in online.

**Somente um mock HTTP descartável foi chamado.** Os testes estão em `apps/api/test/commerce.e2e.ts` e `apps/api/test/mercado-pago-mock.ts`; eles criam todos os dados e o provedor em ambiente temporário. Não houve chamada ao sandbox ou à produção do Mercado Pago, não foram criadas credenciais/recursos remotos e não houve dinheiro real. Builds e testes locais não comprovam habilitação da conta, aceite do provedor ou conformidade jurídica/fiscal/operacional.

Vendas `LIVE` permanecem bloqueadas. As variáveis `ENABLE_REAL_SALES` e `REAL_WORKFLOW_APPROVED` são apenas parte do controle técnico; não substituem as aprovações externas listadas abaixo.

## 3. Contrato oficial consultado

A documentação oficial foi usada para implementar o adapter, sem presumir que exemplos sejam uma resposta da conta da JP2K:

| Assunto | Contrato documentado | Estado no código |
|---|---|---|
| Criar Pix | `POST /v1/orders`, Access Token no backend, `X-Idempotency-Key`, `total_amount`, `external_reference`, payer e transação Pix/`bank_transfer`. | Implementado; resposta de criação nunca confirma pagamento. |
| Consultar | `GET /v1/orders/{id}` após notificação ou para reconciliação. | Implementado; é a autoridade para IDs, seller, valores, moeda, método e status. |
| Recuperar resultado ambíguo | `GET /v1/orders` com `begin_date`, `end_date`, `external_reference`, `type=online` e paginação. | Rota correta implementada; comportamento/paginação reais ainda pendentes de sandbox. |
| Pix pendente | Exemplos usam `action_required`/`waiting_transfer` e retornam `ticket_url`, `qr_code` e `qr_code_base64`; outra parte do guia menciona `waiting_payment`. | Rótulo isolado não confirma pagamento; combinações desconhecidas vão para revisão. |
| Pagamento aprovado | Documentação lista `processed`/`accredited` para order e transação e campos de valor pago. | Emissão exige combinação exata nos dois níveis, valores pagos exatos e demais identidades/valores. |
| Estados finais | Documentação lista `canceled`, `expired` e `failed`, além de refund/chargeback. | Liberação exige compatibilidade entre order e transação; divergência ou estorno fica em revisão. |
| Moeda | A referência de busca apresenta exemplo com `currency: "BRL"`. | Código exige BRL na verificação; presença/ausência dos campos na conta real precisa ser observada. |
| Modo | Notificações trazem `live_mode`; os exemplos de resposta Orders consultados não deixaram claro se toda resposta traz o campo. | Campo Orders opcional, validado quando presente; modo também é persistido e comparado à credencial. Comportamento real pendente. |
| Webhook | Query com `data.id` e `type=order`; manifesto `id:[data.id];request-id:[x-request-id];ts:[ts];`, ID alfanumérico em minúsculas e HMAC-SHA256 hex. | Implementado com query estrita, correspondência body/query, janela antireplay e GET posterior. Simulador oficial pendente. |

Há uma divergência de compatibilidade que precisa ser resolvida **no simulador oficial**, sem força bruta de assinaturas: a documentação menciona omissão de pares ausentes em alguns casos, enquanto o verificador atual deliberadamente rejeita query incompleta, duplicada ou desconhecida. Também devem ser confirmados `processing_mode=automatic`, `capture_mode`, `expiration_time` no nível correto, timestamp de 10/13 dígitos e o corpo efetivamente enviado pelo simulador.

## 4. Controles implementados no vertical slice

- Reserva e baixa/liberação de estoque no PostgreSQL, com locks, inventário por lote/setor e valores em centavos.
- Idempotência local antes da chamada remota e chave de idempotência persistida para retry seguro.
- Falha de rede/leitura/protocolo em operação não-GET tratada como resultado desconhecido: reserva mantida, retry bloqueado e reconciliação exigida.
- Busca temporariamente vazia após resultado ambíguo não se torna revisão permanente; nova consulta pode recuperar a ordem sem recriá-la.
- Webhook com raw body limitado, HMAC, notification/request ID, hash do payload, locks e deduplicação. O body não confirma pagamento.
- Verificação server-to-server de referência externa, seller, order/payment IDs, valor exato, valor pago, BRL, Pix e status nos dois níveis.
- Refund, chargeback, regressão de estado aprovado, modo divergente ou combinação desconhecida gera revisão/bloqueio.
- Ingresso somente após confirmação; credential aleatória criptografada e QR gerado no servidor sem PII.
- Check-in online com MFA/RBAC/RLS, lock da linha, no máximo um `SUCCESS` e `DUPLICATE` preservando o primeiro `usedAt`.
- Functions `SECURITY DEFINER` em schema dedicado, owner `NOLOGIN`, `search_path` fixo, herança unidirecional e grants de coluna; testes tentem alterações reais como `jp2_runtime`.

Esses controles foram exercitados localmente, inclusive concorrência e respostas malformadas. Isso não elimina a necessidade de revisão humana e testes no provedor oficial.

## 5. Validação oficial pendente

Com credenciais de **teste** autorizadas e ambiente descartável, registrar evidências de:

- [ ] Criação Orders/Pix, campos obrigatórios, expiração, idempotência e resposta sem presumir e-mail ou `live_mode`.
- [ ] QR `qr_code_base64`, Copia e Cola e `ticket_url`; conversão correta para exibição no browser.
- [ ] `GET /v1/orders/{id}` e `GET /v1/orders` por referência, incluindo paginação e atraso de visibilidade.
- [ ] Presença/ausência e formato de `currency`, `total_paid_amount`, `paid_amount`, `user_id` e `live_mode`.
- [ ] Transição real de teste para `processed`/`accredited` nos dois níveis e valores pagos exatos.
- [ ] `canceled`, `expired`, `failed`, refund/chargeback e combinações divergentes, sem liberar estoque indevidamente.
- [ ] Simulador de webhook: query, body, headers, manifesto HMAC, lowercase do ID, timestamp e resposta em até 22 segundos.
- [ ] Replay, notification/request ID reutilizado com conteúdo diferente, atraso, duplicidade e recuperação após falha.
- [ ] Conciliação de uma compra de teste de ponta a ponta: reserva, pagamento, emissão, check-in e auditoria.
- [ ] Procedimentos de suporte e reconciliação manual, sem usar produção para “testar” assinatura ou status.

## 6. Portas antes de dinheiro real

- [ ] Conta empresarial Mercado Pago aprovada e modelo de recebimento da JP2K aceito pelo provedor.
- [ ] Taxa efetiva, valor líquido, prazo de disponibilidade, limites, reservas e reembolso confirmados para a conta; nenhuma taxa é presumida neste documento.
- [ ] Vendedor formal, notas fiscais, tributos, eventual bitributação e fluxo “JP2K recebe” revisados por jurídico e contabilidade.
- [ ] Primeiro evento próprio documentado; qualquer terceiro exige contrato, comissão, repasse e responsabilidades próprios.
- [ ] Preço final e taxas apresentados ao comprador antes do pagamento.
- [ ] Políticas de cancelamento, adiamento e reembolso publicadas, com saldo/reserva e procedimento operacional.
- [ ] Domínio HTTPS, segredos, backup/restauração, monitoramento, retenção, suporte e resposta a incidentes aprovados.
- [ ] Revisão humana de segurança do código, SQL/roles/RLS, webhook e reconciliação.
- [ ] Aceites formalizados de produto, operação, tecnologia, jurídico, fiscal/contabilidade, financeiro e segurança.
- [ ] Piloto real autorizado de baixo valor, incluindo reembolso e reconciliação, somente depois das portas anteriores.

## 7. Preços e alternativas

Uma comparação anterior continha links indisponíveis e valores divergentes entre páginas. Esses números **não são taxa confirmada da JP2K** e não devem ser usados para decisão financeira. Obter cotação oficial e, quando necessário, confirmação escrita para a conta e o modelo de intermediação.

Se o Mercado Pago recusar o modelo ou a conta não for habilitada, Efí, Asaas, Pagar.me/Stone e Stripe podem ser reavaliados em uma nova comparação, com fontes atuais, custo de repasse, liquidez, reembolso e complexidade operacional. Nenhum provedor alternativo está contratado ou integrado.

## 8. Fontes oficiais técnicas consultadas

### Mercado Pago Orders/Pix

- [Integração Pix](https://www.mercadopago.com.br/developers/en/docs/checkout-api-orders/payment-integration/websites/pix)
- [Teste de compra Pix](https://www.mercadopago.com.br/developers/en/docs/checkout-api-orders/integration-test/pix)
- [Referência: criar order](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-api/create-order/post)
- [Referência: consultar order](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-api/get-order/get)
- [Referência: buscar orders](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-api/search-order/get)
- [Status da order](https://www.mercadopago.com.br/developers/en/docs/checkout-api-orders/payment-management/status/order-status)
- [Status da transação](https://www.mercadopago.com.br/developers/en/docs/checkout-api-orders/payment-management/status/transaction-status)
- [Notificações Orders](https://www.mercadopago.com.br/developers/en/docs/checkout-api-orders/notifications.md)
- [Erros da API Orders](https://www.mercadopago.com.br/developers/en/docs/checkout-api-orders/payment-management/integration-errors/api)
- [Reembolsos e cancelamentos](https://www.mercadopago.com.br/developers/en/docs/checkout-api-orders/payment-management/refunds-cancellations)

As páginas podem mudar. O contrato deve ser reconfirmado antes da homologação e antes de qualquer piloto real.
