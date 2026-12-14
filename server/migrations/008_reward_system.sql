CREATE TABLE rewards (
  reward_id    SERIAL PRIMARY KEY,
  reward_name  VARCHAR(150) NOT NULL,
  description  TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE reward_periods (
  period_id    SERIAL PRIMARY KEY,
  period_name  VARCHAR(150) NOT NULL,
  started_at   DATE NOT NULL,
  ended_at     DATE NOT NULL,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ended_at >= started_at)
);

CREATE INDEX idx_reward_periods_active ON reward_periods(is_active, started_at DESC);

CREATE TABLE reward_awards (
  award_id     SERIAL PRIMARY KEY,
  period_id    INTEGER NOT NULL REFERENCES reward_periods(period_id),
  reward_id    INTEGER NOT NULL REFERENCES rewards(reward_id),
  user_id      INTEGER NOT NULL REFERENCES users(user_id),
  awarded_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  note         TEXT,
  UNIQUE (period_id, reward_id, user_id)
);

CREATE INDEX idx_reward_awards_user   ON reward_awards(user_id);
CREATE INDEX idx_reward_awards_period ON reward_awards(period_id);

INSERT INTO rewards (reward_name, description) VALUES
  ('Peminjam Paling Disiplin', 'Diberikan kepada peminjam dengan poin tertinggi pada periode tertentu.'),
  ('Peminjam Paling Bertanggung Jawab', 'Diberikan kepada peminjam yang selalu mengembalikan barang tepat waktu dan dalam kondisi baik.'),
  ('Peminjam Teraktif', 'Diberikan kepada peminjam dengan jumlah peminjaman terbanyak dan poin tertinggi pada periode tertentu.');
