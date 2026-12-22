ALTER TABLE private_files
  DROP CONSTRAINT private_files_owner_user_id_fkey,
  ADD CONSTRAINT private_files_owner_user_id_fkey
    FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE RESTRICT;

ALTER TABLE private_files
  DROP CONSTRAINT private_files_company_id_fkey,
  ADD CONSTRAINT private_files_company_id_fkey
    FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE RESTRICT;
