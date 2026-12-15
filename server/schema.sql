-- Sync-Server: Schema fuer MariaDB 11.8 (Strato). Einspielen z. B. per phpMyAdmin.
-- Spec: docs/superpowers/specs/2026-12-10-gruppen-sync-design.md

CREATE TABLE IF NOT EXISTS `groups` (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  key_hash    CHAR(64)        NOT NULL COMMENT 'SHA-256 (hex) des Gruppenschluessels',
  admin_hash  CHAR(64)        NOT NULL COMMENT 'SHA-256 (hex) des Admin-Tokens',
  name        VARCHAR(100)    NOT NULL,
  last_seq    BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Zaehler, ordnet alle Aenderungen der Gruppe',
  deleted_at  DATETIME            NULL,
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_groups_key_hash (key_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS entities (
  group_id   BIGINT UNSIGNED NOT NULL,
  kind       VARCHAR(10)     NOT NULL COMMENT 'group | sheet | game | player',
  entity_id  VARCHAR(64)     NOT NULL,
  sheet_id   VARCHAR(64)         NULL,
  version    INT UNSIGNED    NOT NULL,
  deleted    TINYINT(1)      NOT NULL DEFAULT 0 COMMENT 'Tombstone',
  payload    JSON                NULL,
  first_seq  BIGINT UNSIGNED NOT NULL COMMENT 'Server-Reihenfolge beim Anlegen (Spielnummer)',
  last_seq   BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (group_id, kind, entity_id),
  KEY ix_entities_sheet (group_id, kind, sheet_id, deleted),
  CONSTRAINT fk_entities_group FOREIGN KEY (group_id) REFERENCES `groups` (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS changes (
  group_id          BIGINT UNSIGNED NOT NULL,
  seq               BIGINT UNSIGNED NOT NULL,
  client_change_id  VARCHAR(64)     NOT NULL,
  kind              VARCHAR(10)     NOT NULL,
  entity_id         VARCHAR(64)     NOT NULL,
  sheet_id          VARCHAR(64)         NULL,
  version           INT UNSIGNED    NOT NULL,
  deleted           TINYINT(1)      NOT NULL DEFAULT 0,
  payload           JSON                NULL,
  device_name       VARCHAR(40)     NOT NULL,
  at                DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (group_id, seq),
  UNIQUE KEY uq_changes_client_change (group_id, client_change_id),
  CONSTRAINT fk_changes_group FOREIGN KEY (group_id) REFERENCES `groups` (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Abgelehnte Aenderungen (z. B. number_taken): eine Wiederholung mit derselben clientChangeId liefert
-- dasselbe Ergebnis, ohne eine seq zu belegen.
CREATE TABLE IF NOT EXISTS rejected (
  group_id             BIGINT UNSIGNED NOT NULL,
  client_change_id     VARCHAR(64)     NOT NULL,
  status               VARCHAR(20)     NOT NULL,
  current_game_number  INT UNSIGNED        NULL,
  at                   DATETIME        NOT NULL,
  PRIMARY KEY (group_id, client_change_id),
  CONSTRAINT fk_rejected_group FOREIGN KEY (group_id) REFERENCES `groups` (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rate_limit (
  ip_hash  CHAR(64)     NOT NULL COMMENT 'SHA-256 der IP, nie die IP selbst',
  minute   INT UNSIGNED NOT NULL COMMENT 'Unix-Zeit / 60',
  hits     INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_hash, minute)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
