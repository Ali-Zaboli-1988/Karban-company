BEGIN;

CREATE TABLE support_ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES support_tickets(id) ON DELETE RESTRICT,
  author_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  author_type varchar(16) NOT NULL CHECK (author_type IN ('customer', 'support', 'admin')),
  body varchar(5000) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX support_ticket_messages_ticket_created_idx
  ON support_ticket_messages (ticket_id, created_at, id);

CREATE INDEX support_tickets_assignee_status_created_idx
  ON support_tickets (assigned_to_user_id, status, created_at);

INSERT INTO support_ticket_messages (ticket_id, author_user_id, author_type, body, created_at)
SELECT id, user_id, 'customer', body, created_at
FROM support_tickets;

COMMIT;
