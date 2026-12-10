-- Match the identity lookup expression exactly, including slash and trailing-slash
-- normalization. Do not replace its comparison with SQLite NOCASE semantics.
CREATE INDEX idx_media_items_canonical_path
  ON media_items(lower(rtrim(replace(path, char(92), '/'), '/')));
