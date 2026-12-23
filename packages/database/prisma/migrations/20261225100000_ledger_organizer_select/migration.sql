-- Organizadores podem ler lançamentos do próprio escopo. A leitura serve a
-- agregados (saldo, fees/comissões, relatórios) computados pelo backend; a
-- ledger continua append-only e a escrita continua internal-only.
DROP POLICY "ledger_select_internal" ON "ledger_entries";
CREATE POLICY "ledger_select" ON "ledger_entries" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
