-- Anonymous API reads are limited to published events and their venue projection.
CREATE POLICY "public_event_select" ON "events" FOR SELECT TO jp2_runtime
  USING ("status" = 'PUBLISHED');
CREATE POLICY "public_venue_select" ON "venues" FOR SELECT TO jp2_runtime
  USING (EXISTS (
    SELECT 1 FROM "events" AS public_event
    WHERE public_event."venue_id" = "venues"."id"
      AND public_event."organizer_id" = "venues"."organizer_id"
      AND public_event."status" = 'PUBLISHED'
  ));
