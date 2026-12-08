-- +goose Up
-- Deleted groups keep their row (name for the friend ledger history); members
-- and invites are removed, so nobody can open or join them anymore.
ALTER TABLE groups ADD COLUMN deleted_at TIMESTAMPTZ;

-- +goose Down
ALTER TABLE groups DROP COLUMN deleted_at;
