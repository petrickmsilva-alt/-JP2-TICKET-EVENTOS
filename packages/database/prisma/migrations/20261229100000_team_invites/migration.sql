-- Team invites (Mission 7). Single-use, expiring, hashed-token invites that
-- let the Diretor grant a sócio an explicit per-user permission profile.
-- The token is stored only as a SHA-256 hash; the plaintext is returned once
-- at creation time and never persisted or logged.
CREATE TABLE "team_invites" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "email" TEXT NOT NULL,
  "email_normalized" TEXT NOT NULL,
  "profile" TEXT NOT NULL,
  "token_hash" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "invited_by" UUID NOT NULL,
  "accepted_by" UUID,
  "accepted_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  "revoked_by" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "team_invites_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "team_invites_profile_check" CHECK ("profile" IN ('OPERACIONAL', 'FINANCEIRO', 'EVENTOS', 'ORGANIZADORES', 'MARKETING_CRM', 'CONSULTA')),
  CONSTRAINT "team_invites_status_check" CHECK ("status" IN ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED')),
  CONSTRAINT "team_invites_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE RESTRICT,
  CONSTRAINT "team_invites_accepted_by_fkey" FOREIGN KEY ("accepted_by") REFERENCES "users"("id") ON DELETE RESTRICT,
  CONSTRAINT "team_invites_revoked_by_fkey" FOREIGN KEY ("revoked_by") REFERENCES "users"("id") ON DELETE RESTRICT
);

-- At most ONE usable (pending and not-yet-expired at write time) invite per
-- normalized email. Inactive invites — accepted, revoked or expired — keep
-- their history row and never block a new invite for the same email: the
-- service-side replacement step (in the same transaction) marks any stale
-- pending row EXPIRED before inserting a new one, so a pending row is always
-- usable and this partial unique index is exactly "at most one usable invite
-- per normalized email".
CREATE UNIQUE INDEX "team_invites_usable_email_normalized_key"
  ON "team_invites" ("email_normalized")
  WHERE "status" = 'PENDING';

CREATE INDEX "team_invites_status_email_normalized_idx" ON "team_invites"("status", "email_normalized");
