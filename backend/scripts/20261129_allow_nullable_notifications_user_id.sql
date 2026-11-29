-- Allow NULL user_id in notifications so pending staff invitations can be stored
-- for invited email addresses before the recipient creates an EventHub account.

ALTER TABLE notifications
ALTER COLUMN user_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_staff_invitation_email
ON notifications ((lower(content::json->>'invited_email')))
WHERE title = 'STAFF_INVITATION';
