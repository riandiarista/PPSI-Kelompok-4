ALTER TABLE reward_periods
  ADD COLUMN finalization_mode VARCHAR(10) NOT NULL DEFAULT 'automatic'
    CHECK (finalization_mode IN ('automatic', 'manual')),
  ADD COLUMN finalized_at TIMESTAMPTZ,
  ADD CHECK (finalized_at IS NULL OR NOT is_active);

ALTER TABLE reward_awards
  ADD COLUMN is_period_winner BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN winner_name VARCHAR(150),
  ADD COLUMN winner_points INTEGER,
  ADD COLUMN winner_level VARCHAR(30);

-- Pertahankan skor penghargaan yang sudah ditampilkan sebelum reset pertama.
UPDATE reward_awards ra
   SET winner_name = u.full_name,
       winner_points = COALESCE(ug.point_balance, 0),
       winner_level = COALESCE(ug.discipline_level, 'beginner')
  FROM users u
  LEFT JOIN user_gamifications ug ON ug.user_id = u.user_id
 WHERE u.user_id = ra.user_id;

CREATE UNIQUE INDEX idx_reward_awards_period_winner
  ON reward_awards (period_id) WHERE is_period_winner;

ALTER TABLE point_transactions
  DROP CONSTRAINT point_transactions_transaction_type_check,
  ADD CHECK (transaction_type IN ('on_time_return', 'late_penalty', 'manual_adjustment', 'period_reset'));
