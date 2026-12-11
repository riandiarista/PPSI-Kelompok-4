CREATE TABLE loan_carts (
  cart_id      SERIAL PRIMARY KEY,
  borrower_id  INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cart_id, borrower_id)
);

-- Pengajuan lama tetap dapat diproses dengan ID barang pengajuan yang sama.
ALTER TABLE loan_requests
  ADD COLUMN cart_id INTEGER,
  ADD CONSTRAINT loan_requests_cart_borrower_fk FOREIGN KEY (cart_id, borrower_id)
    REFERENCES loan_carts(cart_id, borrower_id),
  ADD CONSTRAINT loan_requests_cart_item_unique UNIQUE (cart_id, item_id);
