CREATE TABLE user_roles (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role user_role NOT NULL,
  granted_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

CREATE INDEX user_roles_role_user_idx ON user_roles (role, user_id);

INSERT INTO user_roles (user_id, role)
SELECT id, role
FROM users
ON CONFLICT (user_id, role) DO NOTHING;

ALTER TABLE refresh_sessions ADD COLUMN active_role user_role;

UPDATE refresh_sessions AS session
SET active_role = users.role
FROM users
WHERE users.id = session.user_id;

ALTER TABLE refresh_sessions ALTER COLUMN active_role SET NOT NULL;
