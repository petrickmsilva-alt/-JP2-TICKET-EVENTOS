CREATE OR REPLACE FUNCTION "jp2_guard_event_transition"() RETURNS trigger LANGUAGE plpgsql AS $jp2$
BEGIN
  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (OLD."status" || '->' || NEW."status" = ANY (ARRAY[
    'DRAFT->PENDING_APPROVAL', 'PENDING_APPROVAL->APPROVED', 'PENDING_APPROVAL->DRAFT',
    'APPROVED->PUBLISHED', 'APPROVED->PENDING_APPROVAL', 'APPROVED->CANCELLED',
    'PUBLISHED->SUSPENDED', 'PUBLISHED->CANCELLED', 'PUBLISHED->FINISHED',
    'SUSPENDED->PUBLISHED', 'SUSPENDED->PENDING_APPROVAL', 'SUSPENDED->CANCELLED',
    -- Organizer self-service: an organizer publishes their own DRAFT event directly,
    -- with approved_revision set to the current revision in the same update.
    'DRAFT->PUBLISHED'
  ])) THEN
    RAISE EXCEPTION 'invalid event transition: % -> %', OLD."status", NEW."status";
  END IF;
  IF NEW."status" = 'PUBLISHED' AND NEW."approved_revision" IS DISTINCT FROM NEW."revision" THEN
    RAISE EXCEPTION 'publication requires the current approved revision';
  END IF;
  RETURN NEW;
END;
$jp2$;
