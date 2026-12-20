# Masterplay — Ativação do Pix/Mercado Pago (plano, não ativação)

Este documento descreve **como** ativamos a venda real do primeiro evento próprio da Masterplay via Mercado Pago + Pix comum, e **quem** é o responsável por cada pendência. Ele não ativa nada: nenhuma chave comercial é incluída aqui, nenhuma conta é habilitada por este arquivo, e nenhuma venda real ocorre. Nenhuma dessas ações pode ser feita pelo agente de desenvolvimento — elas exigem a aprovação explícita de quem administra a conta e quem responde pelo negócio.

## 1. Recipiente do recebimento

- Plataforma/marca: **Masterplay** (holding: JP2 BUSINESS Holdings).
- Recebimento inicial: conta da **BroBond em Banco Inter**, conectada ao Mercado Pago.
- CNPJ e nome da empresa devem ser os da Masterplay (platform owns the CNPJ, Instagram com os eventos, e-mail `CONTATO@MASTERPLAYX.COM.BR`).
- CNPJ numérico e URL pública/Instagram da Masterplay **não estão documentados neste repositório** — devem ser fornecidos pelo dono do negócio antes de qualquer ativação de venda.

## 2. O que o sistema já suporta (local, contra mock)

- Cadastro de comprador autenticado, catálogo por slug publicado, reserva atômica de inventário;
- Orders/Pix: `ORDER_RESERVATION_MINUTES` (default 30 min), Pix QR Code + copia-e-cola, webhook com segredo HMAC, reconciliação server-to-server com `PAYMENT_RECONCILIATION_INTERVAL_MS`;
- Ingresso e check-in online com uma única validação por ingresso;
- Guards comerciais: sem `ENABLE_REAL_SALES=true`, sem `REAL_WORKFLOW_APPROVED=true`, sem `MERCADO_PAGO_*` — nenhuma cobrança real pode acontecer. O blueprint da homologação rejeita essas chaves por design.

## 3. O que falta antes de dinheiro real (gates G2–G8)

| Gate | Verificação | Quem |
|---|---|---|
| G2 | Vendedor formal, conta/taxas Mercado Pago, contrato de repasse, CNPJ/conta empresarial confirmados, e-mail transacional verificado | Dono do negócio + contábil/jurídico |
| G3 | Aprovação humana final (`REAL_WORKFLOW_APPROVED=true` + `ENABLE_REAL_APPROVALS=true`, nunca por suposição) | Responsável de operação |
| G4 | Reembolsos, cancelamento e adiamento: política definida, testada e atualizada em docs | Jurídico + negócio |
| G5 | Checkout para visitantes (fora do piloto) | Produto |
| G6 | Procedimento offline/contingência | Operação |
| G7 | Produção: domínios, infra, backup, RPO/RTO, monitoração, incidente | Operação + TI |
| G8 | Módulos especializados (repasse a terceiros, split, multi-evento, POst?) | Produto |

## 4. Configuração necessária (na Render, fora deste repositório)

Em um ambiente de produção **separado** da homologação (nunca no blueprint da homologação):

```text
NODE_ENV=production
ENABLE_REAL_SALES=true
REAL_WORKFLOW_APPROVED=true
ENABLE_REAL_APPROVALS=true
MERCADO_PAGO_ACCESS_TOKEN=<segredo do Mercado Pago, nunca no repo/chat>
MERCADO_PAGO_WEBHOOK_SECRET=<segredo da rota /webhooks/mercado-pago>
MERCADO_PAGO_SELLER_ID=<ID da conta da BroBond no Mercado Pago>
MERCADO_PAGO_LIVE_MODE=true
JP2K_PLATFORM_ORGANIZER_ID=<UUID do organizador próprio Masterplay, seed/produção>
TICKET_CREDENTIAL_ENCRYPTION_KEY=<segredo dedicado — NUNCA o AUTH_ENCRYPTION_KEY>
ORDER_RESERVATION_MINUTES=30
PAYMENT_RECONCILIATION_INTERVAL_MS=<>=15000 e <=300000>
ENABLE_REAL_SALES desligado na homologação; habilitar somente após aceite G2-G8
```

- `MERCADO_PAGO_API_URL` é aceito apenas em `NODE_ENV=test` — **não configurar em produção**.
- `MERCADO_PAGO_LIVE_MODE=true` só com a conta habilitada e validada no dashboard oficial do Mercado Pago.
- `JP2K_PLATFORM_ORGANIZER_ID` deve apontar para o organizador próprio da Masterplay — divergência bloqueia venda de terceiros.
- `TICKET_CREDENTIAL_ENCRYPTION_KEY` é uma chave separada, com rotação controlada; não é reutilizável de outros segredos.

## 5. Verificação obrigatória

1. Criar conta/sandbox oficial no Mercado Pago; validar Orders/Pix em `live_mode` **antes** de qualquer valor real;
2. E2E local com webhook de teste (`commerce.e2e.ts`) permanece verde contra o mock;
3. Revisão de campos/URLs reais da documentação oficial do Mercado Pago (Orders, Pix QR, Copia e Cola, assinatura do webhook);
4. Execução de migrations e seed base em um banco de **produção dedicado** (nunca o banco free da homologação);
5. Registro da produção em docs: versão de produção do `render.yaml`, ordem G2–G8 atendida, e quem assinou;
6. Smoke público pós-deploy com dados de test (`ENABLE_REAL_SALES=true` desligado; lógica read-only).

## 6. O que NÃO fazemos (nem neste repositório, nem neste chat)

- Colocar credenciais reais do Mercado Pago (token/URL/segredos) em repositórios, issues, PRs ou chat — sempre no Render e no dashboard do Mercado Pago;
- Ativar `ENABLE_REAL_SALES`, `ENABLE_REAL_APPROVALS` ou `REAL_WORKFLOW_APPROVED` sem aceite humano explícito e registrada;
- Usar o banco free da homologação como produção;
- Declarar que a operação real está pronta sem revisão humana + aceite dos gates;
- Contornar guards, migrations, seeders ou o validator para "passar verde" sem a verificação real.

## 7. O que precisa do dono do negócio para prosseguir

1. **CNPJ numérico da Masterplay** (com o nome legal exato usado pelo Mercado Pago);
2. **Conta da BroBond em Banco Inter** — confirmação de que está vinculada ao Mercado Pago (nome da conta, e-mail do titular);
3. **URL/Instagram da Masterplay** com os eventos (aparece nas legendas públicas);
4. **E-mail transacional verificado** (`CONTATO@MASTERPLAYX.COM.BR`) — domínio verificado para envio de e-mails transacionais;
5. **Aprovação humana** de quem administra a conta para cada gate: G2, G3, G7 (e depois G4+);
6. Confirmação do primeiro evento próprio da Masterplay (título, data, local, preço, quantidade);
7. Depois de todos os gates: migração dos dados da homologação para produção (**apenas dados**, nunca a senha/segredos), deploy, smoke, e aceite registrado no próprio repositório.

Sem esses dados e aprovações, o sistema fica na homologação read-only e nada é vendido.
