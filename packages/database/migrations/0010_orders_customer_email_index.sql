-- migrate:up
-- D-66: My Orders + order ownership also match guest orders by the e-mail an email-OTP session
-- verified (alongside the OTP-verified phone, D-55 d). orders.customer_email is CITEXT, so this
-- index serves the case-insensitive `customer_email = users.email` lookup. Plain CREATE INDEX:
-- ships before go-live while orders is tiny (same reasoning as 0007).
CREATE INDEX IF NOT EXISTS idx_orders_customer_email ON orders (customer_email) WHERE customer_email IS NOT NULL;

-- migrate:down
DROP INDEX IF EXISTS idx_orders_customer_email;
